import { Router } from 'express';
import { z } from 'zod';
import { createProductSchema, productInputSchema, stockAdjustmentSchema, variantInputSchema } from '@platform/shared';
import { requireRole } from '../auth.js';
import { transaction, type Product, type Repos, type Variant } from '../db.js';
import { AppError, notFound, parse } from '../errors.js';

const canEdit = requireRole('owner', 'manager'); // staff can view stock only

const withVariants = (p: Product, vs: Variant[]) => {
  const own = vs.filter((v) => v.product_id === p.id);
  return {
    ...p, variants: own,
    total_quantity: own.reduce((n, v) => n + v.quantity, 0),
    low_stock: own.some((v) => v.quantity <= v.low_stock_level),
  };
};

async function loadProduct(r: Repos, id: string) {
  const p = await r.products.findById(id);
  if (!p) throw notFound('Product');
  return withVariants(p, await r.variants.forProducts([p.id]));
}

export const productsRouter = Router();

const listQuery = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum(['active', 'archived']).default('active'),
  low_stock: z.enum(['1']).optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

productsRouter.get('/', async (req, res) => {
  const q = parse(listQuery, req.query);
  const r = req.repos!;
  const ids = q.low_stock ? await r.variants.lowStockProductIds() : undefined;
  const { items, total } = await r.products.list({ search: q.search, status: q.status, ids }, q);
  const variants = await r.variants.forProducts(items.map((p) => p.id));
  res.json({ items: items.map((p) => withVariants(p, variants)), total, page: q.page, limit: q.limit });
});

productsRouter.post('/', canEdit, async (req, res) => {
  const { variants, ...input } = parse(createProductSchema, req.body);
  const r = req.repos!;
  const product = await transaction(async (tx) => {
    const p = await r.products.insert(input, tx);
    const vs = await r.variants.insertMany(variants.map((v) => ({ ...v, product_id: p.id })), tx);
    await r.movements.insertMany(vs.filter((v) => v.quantity > 0).map((v) => ({
      variant_id: v.id, product_id: p.id, delta: v.quantity, quantity_before: 0, quantity_after: v.quantity, reason: 'initial', user_id: req.user!.id,
    })), tx);
    return p;
  });
  res.status(201).json(await loadProduct(r, product.id));
});

productsRouter.get('/:id', async (req, res) => {
  res.json(await loadProduct(req.repos!, String(req.params.id)));
});

productsRouter.patch('/:id', canEdit, async (req, res) => {
  const set = parse(productInputSchema.partial().extend({ status: z.enum(['active', 'archived']).optional() }), req.body);
  if (!(await req.repos!.products.update(String(req.params.id), set))) throw notFound('Product');
  res.json(await loadProduct(req.repos!, String(req.params.id)));
});

productsRouter.post('/:id/variants', canEdit, async (req, res) => {
  const r = req.repos!;
  const input = parse(variantInputSchema.extend({ quantity: z.number().int().min(0).max(1e7).default(0) }), req.body);
  if (!(await r.products.findById(String(req.params.id)))) throw notFound('Product');
  await transaction(async (tx) => {
    const v = await r.variants.insert({ ...input, product_id: String(req.params.id) }, tx);
    if (v.quantity > 0) await r.movements.insert({
      variant_id: v.id, product_id: v.product_id, delta: v.quantity, quantity_before: 0, quantity_after: v.quantity, reason: 'initial', user_id: req.user!.id,
    }, tx);
  });
  res.status(201).json(await loadProduct(r, String(req.params.id)));
});

export const variantsRouter = Router();

variantsRouter.patch('/:id', canEdit, async (req, res) => {
  // Quantity is deliberately not editable here: it only changes through adjustments, which leave a movement record.
  const v = await req.repos!.variants.update(String(req.params.id), parse(variantInputSchema.partial(), req.body));
  if (!v) throw notFound('Variant');
  res.json(v);
});

/**
 * Stock adjustment. The quantity change and its movement record commit together. A delta that would go below
 * zero is refused atomically (no read-then-write). An Idempotency-Key header makes retries safe.
 */
variantsRouter.post('/:id/adjustments', canEdit, async (req, res) => {
  const input = parse(stockAdjustmentSchema, req.body);
  const key = parse(z.string().max(100).optional(), req.get('idempotency-key'));
  const r = req.repos!;
  const variantId = String(req.params.id);
  if (key) {
    const prior = await r.movements.byIdempotencyKey(key);
    if (prior) return void res.json(prior);
  }
  try {
    const movement = await transaction(async (tx) => {
      let before: number, after: number, productId: string;
      if (input.type === 'delta') {
        const v = await r.variants.increment(variantId, input.amount, tx);
        if (!v) {
          if (!(await r.variants.findById(variantId, tx))) throw notFound('Variant');
          throw new AppError(409, 'INSUFFICIENT_STOCK', 'Not enough stock for this adjustment');
        }
        [after, before, productId] = [v.quantity, v.quantity - input.amount, v.product_id];
      } else {
        const prev = await r.variants.setQuantity(variantId, input.amount, tx);
        if (!prev) throw notFound('Variant');
        [before, after, productId] = [prev.quantity, input.amount, prev.product_id];
      }
      return r.movements.insert({
        variant_id: variantId, product_id: productId, delta: after - before, quantity_before: before, quantity_after: after,
        reason: input.reason, note: input.note, user_id: req.user!.id, idempotency_key: key,
      }, tx);
    });
    req.log.info({ store_id: req.store!.id, variant_id: variantId, delta: movement.delta, reason: movement.reason }, 'stock adjusted');
    res.status(201).json(movement);
  } catch (e) {
    // Two retries with the same key raced: the loser returns the winner's result.
    const prior = key && (e as { code?: number }).code === 11000 ? await r.movements.byIdempotencyKey(key) : null;
    if (!prior) throw e;
    res.json(prior);
  }
});

variantsRouter.get('/:id/movements', async (req, res) => {
  const page = parse(z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(20) }), req.query);
  res.json({ ...(await req.repos!.movements.forVariant(String(req.params.id), page)), ...page });
});
