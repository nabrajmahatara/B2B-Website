import { audit, diff } from '../audit.js';
import express, { Router } from 'express';
import { z } from 'zod';
import {
  createProductSchema, parseCsv, parseMoney, PRODUCT_CSV_COLUMNS, productInputSchema, stockAdjustmentSchema, toCsv, variantInputSchema,
} from '@platform/shared';
import { requireRole } from '../auth.js';
import { assertWithinLimit } from '../billing.js';
import { transaction, type Product, type Repos, type Variant } from '../db.js';
import { defineJob, enqueue } from '../jobs.js';
import { AppError, notFound, parse } from '../errors.js';
import { assertOwnImages, releaseImages } from './uploads.js';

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

const npr = (p: number) => `Rs ${(p / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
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
  assertOwnImages(req, input.images);
  const r = req.repos!;
  const product = await transaction(async (tx) => {
    await assertWithinLimit(req.store!.id, 'products', tx); // new products start active
    const p = await r.products.insert(input, tx);
    const vs = await r.variants.insertMany(variants.map((v) => ({ ...v, product_id: p.id })), tx);
    await r.movements.insertMany(vs.filter((v) => v.quantity > 0).map((v) => ({
      variant_id: v.id, product_id: p.id, delta: v.quantity, quantity_before: 0, quantity_after: v.quantity, reason: 'initial', user_id: req.user!.id,
    })), tx);
    return p;
  });
  res.status(201).json(await loadProduct(r, product.id));
});

// ---------- CSV export / import ----------
const money = (minor: number) => (minor / 100).toFixed(2);

productsRouter.get('/export', async (req, res) => {
  const r = req.repos!;
  // shortcut: builds the whole file in memory; fine for thousands of products, stream or use a job beyond that.
  const { items } = await r.products.list({}, { page: 1, limit: 10000 });
  const variants = await r.variants.forProducts(items.map((p) => p.id));
  const byProduct = new Map<string, Variant[]>();
  for (const v of variants) byProduct.set(v.product_id, [...(byProduct.get(v.product_id) ?? []), v]);
  const rows = items.flatMap((p) => (byProduct.get(p.id) ?? []).map((v) => [
    p.name, p.category, p.description, v.sku, v.barcode, v.size, v.color, money(v.cost_price), money(v.selling_price),
    v.quantity, v.low_stock_level, p.online ? 'yes' : 'no', p.images[0],
  ]));
  // Staff get the same file without the cost column.
  const keep = PRODUCT_CSV_COLUMNS.map((c) => req.user!.role !== 'staff' || c !== 'cost_price');
  const csv = [[...PRODUCT_CSV_COLUMNS], ...rows].map((row) => row.filter((_, i) => keep[i]));
  res.type('text/csv').attachment(`products-${new Date().toISOString().slice(0, 10)}.csv`).send(toCsv(csv));
});

productsRouter.post('/import', canEdit, express.text({ type: ['text/csv', 'text/plain'], limit: '2mb' }), async (req, res) => {
  if (typeof req.body !== 'string' || !req.body.trim()) throw new AppError(400, 'EMPTY_FILE', 'Send the CSV file as the request body (Content-Type: text/csv)');
  const header = parseCsv(req.body.split(/\r?\n/, 1)[0])[0]?.map((h) => h.trim().toLowerCase()) ?? [];
  const missing = ['name', 'sku', 'selling_price'].filter((c) => !header.includes(c));
  if (missing.length) throw new AppError(400, 'BAD_CSV_HEADER', `Missing column(s): ${missing.join(', ')}`);
  const job = await enqueue(req.repos!, 'product_import', req.user!.id, {}, req.body);
  res.status(202).json({ id: job.id, status: job.status });
});

const yes = (s: string) => !/^(no|n|false|0|hidden)$/i.test(s);
const intOr = (s: string, fallback: number | null) => (s === '' ? fallback : /^\d+$/.test(s) ? Number(s) : NaN);

/**
 * One row per variant, matched by SKU: existing SKUs are updated (a different quantity becomes a recount),
 * new SKUs are added to the product with that name (created if needed). Bad rows are skipped and reported;
 * each row commits on its own, so re-running the same file is safe.
 */
defineJob('product_import', async (job, r) => {
  const [header, ...rows] = parseCsv(job.input ?? '');
  const cols = header.map((h) => h.trim().toLowerCase());
  if (rows.length > 5000) throw new Error('Too many rows (max 5000 per file)');
  const errors: { row: number; message: string }[] = [];
  let created = 0, updated = 0;
  const productIds = new Map<string, string>();

  for (const [i, raw] of rows.entries()) {
    const row = Object.fromEntries(cols.map((c, j) => [c, (raw[j] ?? '').trim()])) as Record<string, string>;
    const rowNo = i + 2; // 1-based, after the header
    try {
      const cost = parseMoney(row.cost_price || '0'), price = parseMoney(row.selling_price ?? '');
      const quantity = intOr(row.quantity ?? '', null), low = intOr(row.low_stock_level ?? '', 5);
      if (price === null) throw new Error('selling_price must be an amount like 250 or 99.50');
      if (cost === null) throw new Error('cost_price must be an amount like 250 or 99.50');
      if (Number.isNaN(quantity) || Number.isNaN(low)) throw new Error('quantity and low_stock_level must be whole numbers');
      const v = variantInputSchema.parse({
        sku: row.sku, barcode: row.barcode || undefined, size: row.size || undefined, color: row.color || undefined,
        cost_price: cost, selling_price: price, low_stock_level: low,
      });
      const p = productInputSchema.parse({
        name: row.name, category: row.category ?? '', description: row.description ?? '', online: yes(row.online ?? ''),
        images: row.image_url ? [row.image_url] : [],
      });
      await transaction(async (tx) => {
        const existing = await r.variants.bySku(v.sku, tx);
        if (existing) {
          await r.variants.update(existing.id, v, tx);
          if (quantity !== null && quantity !== existing.quantity) {
            await r.variants.setQuantity(existing.id, quantity, tx);
            await r.movements.insert({
              variant_id: existing.id, product_id: existing.product_id, delta: quantity - existing.quantity, quantity_before: existing.quantity,
              quantity_after: quantity, reason: 'recount', note: 'CSV import', user_id: job.user_id, ref_type: 'import', ref_id: job.id,
            }, tx);
          }
          updated++;
          return;
        }
        let productId = productIds.get(p.name) ?? (await r.products.byName(p.name, tx))?.id;
        if (!productId) {
          await assertWithinLimit(r.products.storeId, 'products', tx);
          productId = (await r.products.insert(p, tx)).id;
        }
        productIds.set(p.name, productId);
        const nv = await r.variants.insert({ ...v, product_id: productId, quantity: quantity ?? 0 }, tx);
        if (nv.quantity > 0) await r.movements.insert({
          variant_id: nv.id, product_id: productId, delta: nv.quantity, quantity_before: 0, quantity_after: nv.quantity,
          reason: 'initial', note: 'CSV import', user_id: job.user_id, ref_type: 'import', ref_id: job.id,
        }, tx);
        created++;
      });
    } catch (e) {
      const msg = (e as { issues?: { path: PropertyKey[]; message: string }[] }).issues?.map((x) => `${x.path.join('.')}: ${x.message}`).join('; ')
        ?? ((e as { code?: number }).code === 11000 ? 'barcode already used by another variant' : (e as Error).message);
      errors.push({ row: rowNo, message: msg });
    }
  }
  return { summary: { created, updated, failed: errors.length, errors: errors.slice(0, 200) } };
});

productsRouter.get('/:id', async (req, res) => {
  res.json(await loadProduct(req.repos!, String(req.params.id)));
});

productsRouter.patch('/:id', canEdit, async (req, res) => {
  const set = parse(productInputSchema.partial().extend({ status: z.enum(['active', 'archived']).optional() }), req.body);
  assertOwnImages(req, set.images);
  const id = String(req.params.id);
  const before = await transaction(async (tx) => {
    const current = await req.repos!.products.findById(id, tx);
    if (!current) return null;
    if (set.status === 'active' && current.status !== 'active') await assertWithinLimit(req.store!.id, 'products', tx); // un-archiving counts again
    return (await req.repos!.products.update(id, set, tx)) && current;
  });
  if (!before) throw notFound('Product');
  if (set.images) await releaseImages(req, before.images.filter((u) => !set.images!.includes(u)));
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

const withProductName = async (r: Repos, vs: Variant[]) => {
  const names = new Map((await r.products.list({ ids: [...new Set(vs.map((v) => v.product_id))] }, { page: 1, limit: 100 })).items.map((p) => [p.id, p]));
  return vs.filter((v) => names.get(v.product_id)?.status === 'active').map((v) => ({ ...v, product_name: names.get(v.product_id)!.name }));
};

/** POS scanner: exact barcode or SKU. */
variantsRouter.get('/lookup', async (req, res) => {
  const { code } = parse(z.object({ code: z.string().trim().min(1).max(64) }), req.query);
  const v = await req.repos!.variants.byCode(code);
  const [found] = v ? await withProductName(req.repos!, [v]) : [];
  if (!found) throw notFound('Item');
  res.json(found);
});

/** Type-ahead for POS and purchase orders: SKU prefix or product name. */
variantsRouter.get('/search', async (req, res) => {
  const { q } = parse(z.object({ q: z.string().trim().min(1).max(100) }), req.query);
  const r = req.repos!;
  const [bySku, products] = await Promise.all([r.variants.searchBySku(q, 10), r.products.list({ search: q, status: 'active' }, { page: 1, limit: 10 })]);
  const byName = await r.variants.forProducts(products.items.map((p) => p.id));
  const unique = [...new Map([...bySku, ...byName].map((v) => [v.id, v])).values()].slice(0, 20);
  res.json({ items: await withProductName(r, unique) });
});

variantsRouter.patch('/:id', canEdit, async (req, res) => {
  // Quantity is deliberately not editable here: it only changes through adjustments, which leave a movement record.
  const input = parse(variantInputSchema.partial(), req.body);
  const v = await transaction(async (tx) => {
    const before = await req.repos!.variants.findById(String(req.params.id), tx);
    if (!before) throw notFound('Variant');
    const after = (await req.repos!.variants.update(before.id, input, tx))!;
    const changes = diff(before, input, ['selling_price', 'cost_price']);
    if (changes) {
      const parts = Object.entries(changes).map(([k, [a, b]]) => `${k === 'selling_price' ? 'price' : 'cost'} ${npr(a as number)} → ${npr(b as number)}`);
      await audit(req, 'variant.price_changed', `Changed ${before.sku}: ${parts.join(', ')}`, { target_type: 'variant', target_id: before.id, changes }, tx);
    }
    return after;
  });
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
      const m = await r.movements.insert({
        variant_id: variantId, product_id: productId, delta: after - before, quantity_before: before, quantity_after: after,
        reason: input.reason, note: input.note, user_id: req.user!.id, idempotency_key: key,
      }, tx);
      const sku = (await r.variants.findById(variantId, tx))?.sku ?? variantId;
      await audit(req, 'stock.adjusted', `Stock of ${sku} ${before} → ${after} (${input.reason}${input.note ? `: ${input.note}` : ''})`, { target_type: 'variant', target_id: variantId, changes: { quantity: [before, after] } }, tx);
      return m;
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
