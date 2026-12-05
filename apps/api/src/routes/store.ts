import { Router } from 'express';
import { z } from 'zod';
import { invalidateStore, requireRole } from '../auth.js';
import { stores } from '../db.js';
import { parse } from '../errors.js';
import { ownStore } from './auth.js';

export const storeRouter = Router();

storeRouter.get('/', async (req, res) => {
  res.json(ownStore((await stores.byId(req.store!.id))!));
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
  const store = await stores.update(req.store!.id, parse(settingsSchema, req.body));
  await invalidateStore(req.store!);
  res.json(ownStore(store));
});
