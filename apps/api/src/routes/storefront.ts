import { Router, type Request } from 'express';
import { z } from 'zod';
import { defaultOrderTypes, layoutFor, monthDayIn, resolveLiveTheme, webOrderSchema, type CheckoutMethod } from '@platform/shared';
import { limit, themeCacheKey } from '../auth.js';
import { cache } from '../cache.js';
import { checkoutOptions, confirmPayment, isOnline, scheduleExpiry, startPayment } from '../checkout.js';
import type { Product, Repos, Store, Variant } from '../db.js';
import { AppError, notFound, parse } from '../errors.js';
import { accountRouter, birthdayFor, currentCustomer } from './account.js';
import { placeOrder } from './orders.js';

const THEME_TTL = 60; // automatic theme switches show up within a minute of midnight; saves invalidate at once

export async function liveTheme(store: Store, r: Repos) {
  const hit = await cache.get(themeCacheKey(store.id));
  if (hit) return JSON.parse(hit);
  const theme = resolveLiveTheme(await r.themes.all(), store, monthDayIn(store.timezone));
  await cache.set(themeCacheKey(store.id), JSON.stringify(theme), THEME_TTL);
  return theme;
}

// Visitors never see cost prices, exact stock counts or internal ids beyond what they need.
const publicVariant = (v: Variant) => ({ id: v.id, size: v.size, color: v.color, price: v.selling_price, in_stock: v.quantity > 0 });
function withVariants(products: Product[], variants: Variant[]) {
  return products.map((p) => {
    const vs = variants.filter((v) => v.product_id === p.id);
    const prices = vs.map((v) => v.selling_price);
    return {
      id: p.id, name: p.name, description: p.description, category: p.category, images: p.images,
      price_from: prices.length ? Math.min(...prices) : 0, in_stock: vs.some((v) => v.quantity > 0), variants: vs.map(publicVariant),
    };
  });
}

export const storefrontRouter = Router();

storefrontRouter.use((req, _res, next) => {
  if (['suspended', 'cancelled'].includes(req.store!.status)) {
    throw new AppError(403, 'STORE_UNAVAILABLE', 'This store is temporarily unavailable');
  }
  next();
});

storefrontRouter.use('/account', accountRouter);

storefrontRouter.get('/', async (req, res) => {
  const s = req.store!;
  res.json({
    store: {
      name: s.name, subdomain: s.subdomain, currency: s.currency, default_locale: s.default_locale, about: s.about, contact: s.contact,
      layout: layoutFor(s), order_types: s.order_types ?? defaultOrderTypes(s.business_type), checkout: checkoutOptions(s),
    },
    theme: await liveTheme(s, req.repos!),
  });
});

const listQuery = z.object({
  search: z.string().trim().max(100).optional(),
  category: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(48).default(24),
  ids: z.string().max(2000).optional(), // comma-separated product ids, for the customer's wishlist
});

storefrontRouter.get('/products', async (req, res) => {
  const q = parse(listQuery, req.query);
  const r = req.repos!;
  const { items, total } = await r.products.list({ search: q.search, category: q.category, online: true, status: 'active', ids: q.ids?.split(',').slice(0, 48) }, q);
  const variants = await r.variants.forProducts(items.map((p) => p.id));
  res.json({ items: withVariants(items, variants), total, page: q.page, limit: q.limit });
});

storefrontRouter.get('/categories', async (req, res) => {
  res.json({ items: await req.repos!.products.categories(true) });
});

storefrontRouter.get('/products/:id', async (req, res) => {
  const r = req.repos!;
  const p = await r.products.findById(req.params.id);
  if (!p || !p.online || p.status !== 'active') throw notFound('Product');
  res.json(withVariants([p], await r.variants.forProducts([p.id]))[0]);
});

/**
 * Website checkout. Prices come from the database, never the client. Cash on delivery: the order is placed as 'new'
 * and waits for staff; it never expires (an overnight order must reach them). eSewa/Khalti: the order is
 * 'pending_payment', holding stock, until the gateway confirms payment (see checkout.ts). Bank transfer: pending until
 * staff mark it paid. Unpaid orders expire and give their stock back.
 */
storefrontRouter.post('/orders', async (req, res) => {
  const store = req.store!;
  if (store.status === 'read_only') throw new AppError(403, 'ORDERS_PAUSED', 'Online orders are paused at this store right now. Please contact the shop.');
  await limit(`checkout:${store.id}:${req.ip}`, 10, 3600); // stops one visitor from holding all the stock
  const input = parse(webOrderSchema, req.body);
  if (!(store.order_types ?? defaultOrderTypes(store.business_type)).includes(input.order_type)) {
    throw new AppError(400, 'ORDER_TYPE_UNAVAILABLE', 'This store does not offer that kind of order');
  }
  if (!checkoutOptions(store).methods.includes(input.payment_method)) {
    throw new AppError(400, 'PROVIDER_UNAVAILABLE', 'This payment method is not available at this store right now');
  }
  const options = checkoutOptions(store);
  // Paying by scanning: only eSewa/Khalti with the store's QR. No gateway; staff confirm it, like a bank transfer.
  const qr = input.paid_by_qr && isOnline(input.payment_method);
  if (qr && !options.qr[input.payment_method]) throw new AppError(400, 'PROVIDER_UNAVAILABLE', 'This store has no QR code for that payment method');
  const r = req.repos!;
  const cod = input.payment_method === 'cod';
  const customer = await currentCustomer(req);
  // The birthday code is the only discount: it works for the logged-in customer, on their birthday, once a year.
  let birthday: { code: string; percent: number; year: number } | undefined;
  if (input.discount_code) {
    const b = customer && birthdayFor(store, customer);
    if (!b?.offer || b.offer.code !== input.discount_code) throw new AppError(400, 'DISCOUNT_INVALID', 'This code does not work for this order');
    birthday = { ...b.offer, year: b.year };
  }
  const placed = await placeOrder(r, {
    customer_id: customer?.id, birthday,
    channel: 'web', status: cod ? 'new' : 'pending_payment', items: input.items, contact: input.customer, notes: input.notes,
    payment_method: input.payment_method, order_type: input.order_type, table: input.order_type === 'dine_in' ? input.table : '',
    bank_reference: input.payment_method === 'bank_transfer' || qr ? input.bank_reference : '', qr_payment: qr || undefined, onlineOnly: true,
    idempotency_key: parse(z.string().max(100).optional(), req.get('idempotency-key')),
  });
  // A retried checkout returns the same order; the task id makes a second schedule a no-op.
  if (placed.status === 'pending_payment') await scheduleExpiry(store.id, placed);
  req.log.info({ store_id: store.id, order_id: placed.id, total: placed.total, payment_method: placed.payment_method }, 'web order');
  // A retry of an unpaid online order sends the customer to the gateway again.
  const redirect = placed.status === 'pending_payment' && isOnline(placed.payment_method) && !placed.qr_payment ? await startPayment(store, placed, returnUrl(req, placed.id)) : undefined;
  res.status(201).json({ ...(await publicOrder(r, store, placed.id)), redirect });
});

const returnUrl = (req: Request, orderId: string) => `${req.protocol}://${req.get('host')}/checkout/return/${orderId}`;

/** What the customer sees about their own order: no cost, no internal notes. The order id is the (unguessable) key. */
async function publicOrder(r: Repos, store: Store, id: string) {
  const order = await r.orders.findById(id);
  if (!order || order.channel !== 'web') throw notFound('Order');
  const items = await r.orderItems.forOrders([order.id]);
  return {
    id: order.id, number: order.number, total: order.total, status: order.status, payment_method: order.payment_method,
    order_type: order.order_type ?? 'delivery', table: order.table ?? '', discount: order.discount ?? 0, discount_code: order.discount_code ?? '',
    bank: order.payment_method === 'bank_transfer' && order.status === 'pending_payment' ? checkoutOptions(store).bank : null,
    // Waiting for a manual payment (bank transfer or scanned QR): the QR to pay with, if the store has one.
    qr: order.status === 'pending_payment' && (order.payment_method === 'bank_transfer' || order.qr_payment) ? checkoutOptions(store).qr[order.payment_method as CheckoutMethod] ?? null : null,
    qr_payment: !!order.qr_payment,
    items: items.map((i) => ({ name: i.name, quantity: i.quantity, unit_price: i.unit_price, line_total: i.line_total, note: i.note ?? '' })),
  };
}

storefrontRouter.get('/orders/:id', async (req, res) => {
  res.json(await publicOrder(req.repos!, req.store!, String(req.params.id)));
});

/** Try paying again (the customer cancelled at the gateway, or the page was closed). */
storefrontRouter.post('/orders/:id/pay', async (req, res) => {
  await limit(`checkout-pay:${req.store!.id}:${req.ip}`, 20, 3600);
  const order = await req.repos!.orders.findById(String(req.params.id));
  if (!order || order.channel !== 'web') throw notFound('Order');
  res.json({ redirect: await startPayment(req.store!, order, returnUrl(req, order.id)) });
});

/** The gateway sent the customer back: confirm with the gateway itself, then report where the order stands. */
storefrontRouter.post('/orders/:id/verify', async (req, res) => {
  await limit(`checkout-verify:${req.store!.id}:${req.ip}`, 30, 600);
  const { query } = parse(z.object({ query: z.record(z.string(), z.string()).default({}) }), req.body);
  const r = req.repos!;
  const order = await r.orders.findById(String(req.params.id));
  if (!order || order.channel !== 'web') throw notFound('Order');
  const payment = await confirmPayment(req.store!, order, query);
  res.json({ payment, order: await publicOrder(r, req.store!, order.id) });
});
