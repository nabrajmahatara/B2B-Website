import { Router } from 'express';
import { z } from 'zod';
import { ORDER_STATUSES, ORDER_TRANSITIONS, posOrderSchema, type OrderStatus, type OrderType } from '@platform/shared';
import { requireRole } from '../auth.js';
import { repos, transaction, type Order, type Repos } from '../db.js';
import { AppError, notFound, parse } from '../errors.js';

type PlaceOrder = {
  channel: 'web' | 'pos';
  status: OrderStatus;
  items: { variant_id: string; quantity: number; note?: string }[];
  payment_method: string;
  notes: string;
  order_type?: OrderType;
  table?: string;
  bank_reference?: string;
  qr_payment?: boolean;
  customer_id?: string;
  birthday?: { code: string; percent: number; year: number }; // birthday code, already checked against the customer
  contact?: { name: string; phone: string; email: string; address: string };
  user_id?: string;
  idempotency_key?: string;
  onlineOnly: boolean; // website orders may only contain products shown online
};

/**
 * Creates an order and takes its stock in one transaction. Each line is an atomic "decrement if enough left",
 * so two buyers of the last unit can't both succeed: the loser gets OUT_OF_STOCK and nothing is written.
 */
export async function placeOrder(r: Repos, o: PlaceOrder): Promise<Order> {
  if (o.idempotency_key) {
    const prior = await r.orders.byIdempotencyKey(o.idempotency_key);
    if (prior) return prior;
  }
  const qty = new Map<string, number>();
  const notes = new Map<string, string>(); // one line per variant: notes of repeated lines are joined
  for (const l of o.items) {
    qty.set(l.variant_id, (qty.get(l.variant_id) ?? 0) + l.quantity);
    if (l.note) notes.set(l.variant_id, [notes.get(l.variant_id), l.note].filter(Boolean).join('; ').slice(0, 300));
  }

  // Quick refusal when stock is already short, without opening a transaction that would compete with real sales.
  // Not the real check: the decrement inside the transaction is, so this can only refuse early, never oversell.
  for (const v of await r.variants.byIds([...qty.keys()])) {
    if (v.quantity < qty.get(v.id)!) {
      const name = (await r.products.findById(v.product_id))?.name ?? 'this item';
      throw new AppError(409, 'OUT_OF_STOCK', `Only ${v.quantity} left of ${name}`, { variant_id: v.id, available: v.quantity });
    }
  }

  // The order number is taken before the transaction, as a single atomic increment: inside it, every sale in the store
  // would write the same counter document and abort each other under load. A sale that then fails leaves a gap in
  // the numbering, which is fine for order numbers (tax invoice numbers are gap-free; they are not made here).
  const number = await r.counters.next('order');
  try {
    return await transaction(async (tx) => {
      const variants = await r.variants.byIds([...qty.keys()], tx);
      if (variants.length !== qty.size) throw new AppError(400, 'UNKNOWN_ITEM', 'One or more items are no longer available');
      const products = new Map((await r.products.list({ ids: [...new Set(variants.map((v) => v.product_id))] }, { page: 1, limit: 100 })).items.map((p) => [p.id, p]));
      for (const v of variants) {
        const p = products.get(v.product_id);
        if (!p || p.status !== 'active' || (o.onlineOnly && !p.online)) throw new AppError(400, 'UNKNOWN_ITEM', 'One or more items are no longer available');
      }

      const lines = [];
      for (const v of variants) {
        const n = qty.get(v.id)!;
        const after = await r.variants.increment(v.id, -n, tx);
        if (!after) {
          const current = await r.variants.findById(v.id, tx);
          throw new AppError(409, 'OUT_OF_STOCK', `Only ${current?.quantity ?? 0} left of ${products.get(v.product_id)!.name}`, { variant_id: v.id, available: current?.quantity ?? 0 });
        }
        const label = [v.size, v.color].filter(Boolean).join(' / ');
        lines.push({ v, after, n, name: `${products.get(v.product_id)!.name}${label ? ` (${label})` : ''}` });
      }

      let customerId = o.customer_id;
      if (customerId && !(await r.customers.findById(customerId, tx))) throw notFound('Customer');
      if (!customerId && o.contact) {
        // Website checkout: match the customer by phone, or create them.
        const existing = await r.customers.byPhone(o.contact.phone, tx);
        customerId = existing?.id ?? (await r.customers.insert({ name: o.contact.name, phone: o.contact.phone, email: o.contact.email || undefined }, tx)).id;
      }

      // The discount is spread over the lines, so reports (which add up line totals) count what was really charged.
      const subtotal = lines.reduce((s, l) => s + l.n * l.v.selling_price, 0);
      const discount = o.birthday ? Math.round(subtotal * o.birthday.percent / 100) : 0;
      const totals = splitDiscount(lines.map((l) => l.n * l.v.selling_price), discount);
      if (o.birthday && !(await r.customers.claimBirthday(customerId!, o.birthday.year, tx))) {
        throw new AppError(409, 'DISCOUNT_USED', 'Your birthday code has already been used this year');
      }

      const order = await r.orders.insert({
        number, channel: o.channel, status: o.status, customer_id: customerId, contact: o.contact, payment_method: o.payment_method,
        order_type: o.order_type, table: o.table || undefined, bank_reference: o.bank_reference || undefined, qr_payment: o.qr_payment || undefined,
        total: subtotal - discount, discount, discount_code: o.birthday?.code, notes: o.notes, created_by: o.user_id,
        idempotency_key: o.idempotency_key, history: [{ status: o.status, at: new Date(), user_id: o.user_id }],
      }, tx);
      await r.orderItems.insertMany(lines.map((l, i) => ({
        order_id: order.id, variant_id: l.v.id, product_id: l.v.product_id, name: l.name, sku: l.v.sku,
        quantity: l.n, unit_price: l.v.selling_price, unit_cost: l.v.cost_price, line_total: totals[i],
        note: notes.get(l.v.id), voided: o.status === 'pending_payment', // unpaid: not a sale until the payment is confirmed
      })), tx);
      await r.movements.insertMany(lines.map((l) => ({
        variant_id: l.v.id, product_id: l.v.product_id, delta: -l.n, quantity_before: l.after.quantity + l.n, quantity_after: l.after.quantity,
        reason: 'sold', note: `Order #${number}`, user_id: o.user_id ?? 'website', ref_type: 'order', ref_id: order.id,
      })), tx);
      return order;
    });
  } catch (e) {
    // Two submissions with the same key raced: return the one that won.
    const prior = o.idempotency_key && (e as { code?: number }).code === 11000 ? await r.orders.byIdempotencyKey(o.idempotency_key) : null;
    if (!prior) throw e;
    return prior;
  }
}

/** Line totals after taking `discount` off in proportion; the rounding remainder goes on the largest line. */
export function splitDiscount(lineTotals: number[], discount: number): number[] {
  const subtotal = lineTotals.reduce((a, b) => a + b, 0);
  if (!discount || !subtotal) return lineTotals;
  const cuts = lineTotals.map((t) => Math.round(t * discount / subtotal));
  const largest = lineTotals.indexOf(Math.max(...lineTotals));
  cuts[largest] += discount - cuts.reduce((a, b) => a + b, 0);
  return lineTotals.map((t, i) => t - cuts[i]);
}

export async function loadOrder(r: Repos, id: string) {
  const order = await r.orders.findById(id);
  if (!order) throw notFound('Order');
  const [items, customer] = await Promise.all([r.orderItems.forOrders([id]), order.customer_id ? r.customers.findById(order.customer_id) : null]);
  return { ...order, items, customer };
}

export const ordersRouter = Router();
const canManage = requireRole('owner', 'manager');

ordersRouter.get('/', async (req, res) => {
  const q = parse(z.object({
    status: z.enum(ORDER_STATUSES).optional(),
    channel: z.enum(['web', 'pos']).optional(),
    customer_id: z.string().optional(),
    search: z.coerce.number().int().min(1).optional(), // order number
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  }), req.query);
  const { items, total } = await req.repos!.orders.list({ status: q.status, channel: q.channel, customer_id: q.customer_id, search: q.search }, q);
  res.json({ items, total, page: q.page, limit: q.limit });
});

/** In-store sale (POS). Staff can sell. The sale is complete at the counter, so it starts as delivered. */
ordersRouter.post('/', async (req, res) => {
  const input = parse(posOrderSchema, req.body);
  const r = req.repos!;
  const order = await placeOrder(r, {
    ...input, channel: 'pos', status: 'delivered', user_id: req.user!.id, onlineOnly: false,
    idempotency_key: parse(z.string().max(100).optional(), req.get('idempotency-key')),
  });
  req.log.info({ store_id: req.store!.id, order_id: order.id, total: order.total }, 'pos sale');
  res.status(201).json(await loadOrder(r, order.id));
});

ordersRouter.get('/:id', async (req, res) => {
  res.json(await loadOrder(req.repos!, String(req.params.id)));
});

/**
 * Moves an order to a new status, only from a status allowed to reach it. Cancelled or refunded puts every
 * item back in stock, exactly once: the conditional status update lets only one caller through.
 */
export async function setOrderStatus(r: Repos, id: string, status: OrderStatus, userId: string) {
  const from = (Object.keys(ORDER_TRANSITIONS) as OrderStatus[]).filter((s) => ORDER_TRANSITIONS[s].includes(status));
  await transaction(async (tx) => {
    const order = await r.orders.transition(id, from, status, userId, tx);
    if (!order) {
      const current = await r.orders.findById(id, tx);
      if (!current) throw notFound('Order');
      throw new AppError(409, 'INVALID_TRANSITION', `A ${current.status} order cannot be marked ${status}`);
    }
    if (status === 'paid') await r.orderItems.unvoidForOrder(id, tx); // a pending_payment order's items now count as sales
    if (status !== 'cancelled' && status !== 'refunded') return;
    // A birthday order that never went through (e.g. unpaid eSewa) gives the code back for another try.
    if (status === 'cancelled' && order.discount_code && order.customer_id) {
      await r.customers.releaseBirthday(order.customer_id, tx);
    }
    const items = await r.orderItems.forOrders([id], tx);
    for (const item of items) {
      const v = await r.variants.increment(item.variant_id, item.quantity, tx);
      if (!v) continue; // variant gone: nothing to restock
      await r.movements.insert({
        variant_id: v.id, product_id: v.product_id, delta: item.quantity, quantity_before: v.quantity - item.quantity, quantity_after: v.quantity,
        reason: 'returned', note: `Order #${order.number} ${status}`, user_id: userId, ref_type: 'order', ref_id: id,
      }, tx);
    }
    await r.orderItems.voidForOrder(id, tx);
  });
}

ordersRouter.post('/:id/status', canManage, async (req, res) => {
  const { status } = parse(z.object({ status: z.enum(ORDER_STATUSES) }), req.body);
  const r = req.repos!;
  const id = String(req.params.id);
  await setOrderStatus(r, id, status, req.user!.id);
  req.log.info({ store_id: req.store!.id, order_id: id, status }, 'order status changed');
  res.json(await loadOrder(r, id));
});
