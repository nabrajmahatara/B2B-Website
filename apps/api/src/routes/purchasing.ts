import { Router } from 'express';
import { z } from 'zod';
import { purchaseOrderInputSchema, receiveSchema, supplierInputSchema } from '@platform/shared';
import { requireRole } from '../auth.js';
import { requireFeature } from '../billing.js';
import { transaction, type Repos } from '../db.js';
import { AppError, notFound, parse } from '../errors.js';

// ---------- Suppliers ----------
export const suppliersRouter = Router();
suppliersRouter.use(requireRole('owner', 'manager'), requireFeature('purchasing'));

suppliersRouter.get('/', async (req, res) => {
  res.json({ items: await req.repos!.suppliers.all() });
});
suppliersRouter.post('/', async (req, res) => {
  res.status(201).json(await req.repos!.suppliers.insert(parse(supplierInputSchema, req.body)));
});
suppliersRouter.patch('/:id', async (req, res) => {
  const s = await req.repos!.suppliers.update(String(req.params.id), parse(supplierInputSchema.partial(), req.body));
  if (!s) throw notFound('Supplier');
  res.json(s);
});

// ---------- Purchase orders ----------
export const purchaseOrdersRouter = Router();
purchaseOrdersRouter.use(requireRole('owner', 'manager'), requireFeature('purchasing'));

async function loadPo(r: Repos, id: string) {
  const po = await r.purchaseOrders.findById(id);
  if (!po) throw notFound('Purchase order');
  const [items, supplier] = await Promise.all([r.purchaseOrderItems.forOrder(id), r.suppliers.findById(po.supplier_id)]);
  return { ...po, supplier, items };
}

purchaseOrdersRouter.get('/', async (req, res) => {
  const q = parse(z.object({
    status: z.enum(['draft', 'ordered', 'partially_received', 'received', 'cancelled']).optional(),
    supplier_id: z.string().optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  }), req.query);
  const r = req.repos!;
  const { items, total } = await r.purchaseOrders.list({ status: q.status, supplier_id: q.supplier_id }, q);
  const suppliers = new Map((await r.suppliers.all()).map((s) => [s.id, s.name]));
  res.json({ items: items.map((po) => ({ ...po, supplier_name: suppliers.get(po.supplier_id) ?? '—' })), total, page: q.page, limit: q.limit });
});

purchaseOrdersRouter.post('/', async (req, res) => {
  const input = parse(purchaseOrderInputSchema, req.body);
  const r = req.repos!;
  if (!(await r.suppliers.findById(input.supplier_id))) throw notFound('Supplier');
  const variantIds = [...new Set(input.items.map((i) => i.variant_id))];
  if (variantIds.length !== input.items.length) throw new AppError(400, 'DUPLICATE_ITEM', 'Each variant can appear only once per purchase order');
  const variants = await r.variants.byIds(variantIds);
  if (variants.length !== variantIds.length) throw new AppError(400, 'UNKNOWN_ITEM', 'One or more items no longer exist');
  const products = new Map((await r.products.list({ ids: [...new Set(variants.map((v) => v.product_id))] }, { page: 1, limit: 200 })).items.map((p) => [p.id, p]));
  const byId = new Map(variants.map((v) => [v.id, v]));

  const po = await transaction(async (tx) => {
    const number = await r.counters.next('purchase_order', tx);
    const created = await r.purchaseOrders.insert({
      number, supplier_id: input.supplier_id, notes: input.notes, created_by: req.user!.id,
      total_cost: input.items.reduce((n, i) => n + i.quantity * i.unit_cost, 0),
    }, tx);
    await r.purchaseOrderItems.insertMany(input.items.map((i) => {
      const v = byId.get(i.variant_id)!;
      const label = [v.size, v.color].filter(Boolean).join(' / ');
      return {
        purchase_order_id: created.id, variant_id: v.id, product_id: v.product_id, sku: v.sku,
        name: `${products.get(v.product_id)?.name ?? 'Item'}${label ? ` (${label})` : ''}`,
        quantity_ordered: i.quantity, unit_cost: i.unit_cost,
      };
    }), tx);
    return created;
  });
  res.status(201).json(await loadPo(r, po.id));
});

purchaseOrdersRouter.get('/:id', async (req, res) => {
  res.json(await loadPo(req.repos!, String(req.params.id)));
});

const transitions = { order: { from: ['draft'], to: 'ordered' }, cancel: { from: ['draft', 'ordered'], to: 'cancelled' } } as const;
for (const [action, t] of Object.entries(transitions)) {
  purchaseOrdersRouter.post(`/:id/${action}`, async (req, res) => {
    const r = req.repos!;
    const id = String(req.params.id);
    if (!(await r.purchaseOrders.setStatus(id, [...t.from], t.to))) {
      if (!(await r.purchaseOrders.findById(id))) throw notFound('Purchase order');
      throw new AppError(409, 'INVALID_STATUS', action === 'cancel' ? 'Only draft or ordered purchase orders can be cancelled' : 'Only drafts can be marked as ordered');
    }
    res.json(await loadPo(r, id));
  });
}

/**
 * Receive stock against a PO. Each line raises the variant's quantity, sets its cost price to the line's unit
 * cost and leaves a movement, all in one transaction. A line can never push received past ordered. With an Idempotency-Key, a retry is a no-op.
 */
purchaseOrdersRouter.post('/:id/receive', async (req, res) => {
  const { lines } = parse(receiveSchema, req.body);
  const key = parse(z.string().max(100).optional(), req.get('idempotency-key'));
  const r = req.repos!;
  const id = String(req.params.id);
  if (new Set(lines.map((l) => l.item_id)).size !== lines.length) throw new AppError(400, 'DUPLICATE_ITEM', 'Each item can appear only once');
  const lineKey = (itemId: string) => (key ? `${key}:${itemId}` : undefined);
  if (key && (await r.movements.byIdempotencyKey(lineKey(lines[0].item_id)!))) return void res.json(await loadPo(r, id));

  try {
    await transaction(async (tx) => {
      const po = await r.purchaseOrders.lockForReceiving(id, tx);
      if (!po) {
        if (!(await r.purchaseOrders.findById(id, tx))) throw notFound('Purchase order');
        throw new AppError(409, 'INVALID_STATUS', 'Mark the purchase order as ordered before receiving, and it must not be cancelled or complete');
      }
      for (const line of lines) {
        const item = await r.purchaseOrderItems.receive(line.item_id, id, line.quantity, tx);
        if (!item) throw new AppError(409, 'OVER_RECEIVE', 'Received quantity would exceed what was ordered', { item_id: line.item_id });
        const v = await r.variants.increment(item.variant_id, line.quantity, tx);
        if (!v) throw notFound('Variant');
        // Later sales snapshot this cost, so profit reports follow the latest buying price.
        if (v.cost_price !== item.unit_cost) await r.variants.update(v.id, { cost_price: item.unit_cost }, tx);
        await r.movements.insert({
          variant_id: v.id, product_id: v.product_id, delta: line.quantity, quantity_before: v.quantity - line.quantity, quantity_after: v.quantity,
          reason: 'received', note: `PO #${po.number}`, user_id: req.user!.id, ref_type: 'purchase_order', ref_id: id, idempotency_key: lineKey(line.item_id),
        }, tx);
      }
      const items = await r.purchaseOrderItems.forOrder(id, tx);
      const done = items.every((i) => i.quantity_received >= i.quantity_ordered);
      await r.purchaseOrders.setStatus(id, ['ordered', 'partially_received'], done ? 'received' : 'partially_received', tx);
    });
  } catch (e) {
    // A concurrent retry with the same key won the race: return its result.
    if (!(key && (e as { code?: number }).code === 11000)) throw e;
  }
  req.log.info({ store_id: req.store!.id, purchase_order_id: id, lines: lines.length }, 'stock received');
  res.json(await loadPo(r, id));
});
