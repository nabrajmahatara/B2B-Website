import { Router } from 'express';
import { z } from 'zod';
import { monthDayIn, resolveLiveTheme, webOrderSchema } from '@platform/shared';
import { limit, themeCacheKey } from '../auth.js';
import { cache } from '../cache.js';
import { config } from '../config.js';
import type { Product, Repos, Store, Variant } from '../db.js';
import { AppError, notFound, parse } from '../errors.js';
import { schedule } from '../jobs.js';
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

storefrontRouter.get('/', async (req, res) => {
  const s = req.store!;
  res.json({
    store: { name: s.name, subdomain: s.subdomain, currency: s.currency, default_locale: s.default_locale, about: s.about, contact: s.contact },
    theme: await liveTheme(s, req.repos!),
  });
});

const listQuery = z.object({
  search: z.string().trim().max(100).optional(),
  category: z.string().trim().max(80).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(48).default(24),
});

storefrontRouter.get('/products', async (req, res) => {
  const q = parse(listQuery, req.query);
  const r = req.repos!;
  const { items, total } = await r.products.list({ search: q.search, category: q.category, online: true, status: 'active' }, q);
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
 * Website checkout. Prices come from the database, never the client. Payment is cash on delivery for now;
 * online payment per store arrives with the payments work. Orders hold stock until the owner cancels them.
 */
storefrontRouter.post('/orders', async (req, res) => {
  if (req.store!.status === 'read_only') throw new AppError(403, 'ORDERS_PAUSED', 'Online orders are paused at this store right now. Please contact the shop.');
  await limit(`checkout:${req.store!.id}:${req.ip}`, 10, 3600); // stops one visitor from holding all the stock
  const input = parse(webOrderSchema, req.body);
  const r = req.repos!;
  const order = await placeOrder(r, {
    channel: 'web', status: 'new', items: input.items, contact: input.customer, notes: input.notes, payment_method: 'cod', onlineOnly: true,
    idempotency_key: parse(z.string().max(100).optional(), req.get('idempotency-key')),
  });
  // A retried checkout returns the same order; the task id makes the second schedule a no-op.
  if (order.status === 'new') await schedule('order_expiry', { store_id: req.store!.id, id: order.id }, config.ORDER_EXPIRY_MINUTES * 60_000);
  const items = await r.orderItems.forOrders([order.id]);
  req.log.info({ store_id: req.store!.id, order_id: order.id, total: order.total }, 'web order');
  res.status(201).json({
    number: order.number, total: order.total, status: order.status,
    items: items.map((i) => ({ name: i.name, quantity: i.quantity, unit_price: i.unit_price, line_total: i.line_total })),
  });
});
