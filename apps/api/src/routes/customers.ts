import { Router } from 'express';
import { z } from 'zod';
import { customerInputSchema } from '@platform/shared';
import { requireRole } from '../auth.js';
import { notFound, parse } from '../errors.js';

// Empty phone/email/date are stored as absent, so the unique phone and email indexes ignore them.
const clean = <T extends Record<string, unknown>>(c: T) =>
  Object.fromEntries(Object.entries(c).map(([k, v]) => [k, ['phone', 'email', 'date_of_birth'].includes(k) && v === '' ? undefined : v])) as T;

export const customersRouter = Router();

customersRouter.get('/', async (req, res) => {
  const q = parse(z.object({
    search: z.string().trim().max(100).optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(25),
  }), req.query);
  res.json({ ...(await req.repos!.customers.list(q.search, q)), page: q.page, limit: q.limit });
});

// Any role can add a customer: staff do it at the till.
customersRouter.post('/', async (req, res) => {
  res.status(201).json(await req.repos!.customers.insert(clean(parse(customerInputSchema, req.body))));
});

customersRouter.get('/:id', async (req, res) => {
  const r = req.repos!;
  const id = String(req.params.id);
  const customer = await r.customers.findById(id);
  if (!customer) throw notFound('Customer');
  const page = parse(z.object({ page: z.coerce.number().int().min(1).default(1) }), req.query);
  const [totals, orders] = await Promise.all([r.orders.customerTotals(id), r.orders.list({ customer_id: id }, { page: page.page, limit: 20 })]);
  res.json({ ...customer, totals, orders });
});

customersRouter.patch('/:id', requireRole('owner', 'manager'), async (req, res) => {
  const c = await req.repos!.customers.update(String(req.params.id), clean(parse(customerInputSchema.partial(), req.body)));
  if (!c) throw notFound('Customer');
  res.json(c);
});
