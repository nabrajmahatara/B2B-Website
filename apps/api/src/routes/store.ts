import { audit, diff } from '../audit.js';
import { Router } from 'express';
import { z } from 'zod';
import { invalidateStore, requireRole } from '../auth.js';
import { planFor, usage } from '../billing.js';
import { auditLogs, stores } from '../db.js';
import { parse } from '../errors.js';
import { ownStore } from './auth.js';

export const storeRouter = Router();

storeRouter.get('/', async (req, res) => {
  res.json(ownStore((await stores.byId(req.store!.id))!));
});

/** Plan name, features and limits with current usage: every role sees this, so the dashboard can show upgrade prompts. */
storeRouter.get('/plan', async (req, res) => {
  const [{ plan, sub }, used] = await Promise.all([planFor(req.store!.id), usage(req.store!.id)]);
  res.json({ plan: { code: plan.code, name: plan.name, features: plan.features, limits: plan.limits }, usage: used, current_period_end: sub.current_period_end });
});

storeRouter.get('/overview', async (req, res) => {
  const r = req.repos!;
  const [stock, products] = await Promise.all([r.variants.summary(), r.products.list({ status: 'active' }, { page: 1, limit: 1 })]);
  res.json({ products: products.total, ...stock });
});

const str = (max: number) => z.string().trim().max(max);
const settingsSchema = z.object({
  name: str(80).min(2),
  about: str(3000),
  default_locale: z.enum(['en', 'ne']),
  contact: z.object({ email: z.union([z.literal(''), z.string().trim().email()]), phone: str(40), address: str(300) }),
}).partial();

storeRouter.patch('/', requireRole('owner'), async (req, res) => {
  const input = parse(settingsSchema, req.body);
  const store = await stores.update(req.store!.id, input);
  const changes = diff(req.store!, input, Object.keys(input) as (keyof typeof input)[]);
  if (changes) await audit(req, 'store.settings_changed', `Changed store settings (${Object.keys(changes).join(', ')})`, { target_type: 'store', target_id: store.id, changes });
  await invalidateStore(req.store!);
  res.json(ownStore(store));
});

/** The store's activity: price and stock changes, staff, themes, settings, security, and anything the platform did. */
storeRouter.get('/audit', requireRole('owner'), async (req, res) => {
  const q = parse(z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(50) }), req.query);
  const { items, total } = await auditLogs.forStore(req.store!.id, q);
  res.json({ items: items.map(({ ip: _ip, ...e }) => e), total, page: q.page, limit: q.limit });
});
