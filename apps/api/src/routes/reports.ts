import { Router } from 'express';
import { z } from 'zod';
import { monthDayIn, startOfDayIn, toCsv } from '@platform/shared';
import { requireRole } from '../auth.js';
import { requireFeature } from '../billing.js';
import { stores, type Repos, type Store } from '../db.js';
import { AppError, notFound, parse } from '../errors.js';
import { defineJob, enqueue } from '../jobs.js';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const rangeSchema = z.object({
  from: day.optional(),
  to: day.optional(), // inclusive
  period: z.enum(['day', 'week', 'month']).default('day'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
type Range = z.infer<typeof rangeSchema>;

/** Calendar dates in the store's time zone -> [from, to) instants. Default: the last 30 days including today. */
function toInstants(q: Range, tz: string) {
  const year = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric' }).format(new Date());
  const today = `${year}-${monthDayIn(tz)}`;
  const to = q.to ?? today;
  const from = q.from ?? new Date(Date.parse(`${to}T00:00:00Z`) - 29 * 864e5).toISOString().slice(0, 10);
  if (from > to) throw new AppError(400, 'VALIDATION_ERROR', '"from" must be on or before "to"');
  const end = new Date(Date.parse(`${to}T00:00:00Z`) + 864e5).toISOString().slice(0, 10);
  return { from: startOfDayIn(from, tz), to: startOfDayIn(end, tz), fromDay: from, toDay: to };
}

const REPORTS = {
  async sales(r: Repos, s: Store, q: Range) {
    const { from, to } = toInstants(q, s.timezone);
    return r.orderItems.salesByPeriod(from, to, q.period, s.timezone);
  },
  async best_sellers(r: Repos, s: Store, q: Range) {
    const { from, to } = toInstants(q, s.timezone);
    return r.orderItems.bestSellers(from, to, q.limit);
  },
  async low_stock(r: Repos) {
    const vs = await r.variants.lowStock(500);
    const names = new Map((await r.products.list({ ids: [...new Set(vs.map((v) => v.product_id))] }, { page: 1, limit: 500 })).items.map((p) => [p.id, p]));
    return vs.filter((v) => names.get(v.product_id)?.status === 'active').map((v) => ({
      variant_id: v.id, product_id: v.product_id, name: names.get(v.product_id)!.name, sku: v.sku,
      option: [v.size, v.color].filter(Boolean).join(' / '), quantity: v.quantity, low_stock_level: v.low_stock_level,
    }));
  },
};
type ReportName = keyof typeof REPORTS;

const money = (minor: number) => (minor / 100).toFixed(2);
const dateIn = (d: Date, tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(d);
function reportCsv(name: ReportName, rows: Awaited<ReturnType<(typeof REPORTS)[ReportName]>>, tz: string) {
  if (name === 'sales') {
    const data = rows as Awaited<ReturnType<typeof REPORTS.sales>>;
    return toCsv([['period_start', 'orders', 'units', 'revenue', 'cost', 'profit'], ...data.map((x) => [dateIn(x.period_start, tz), x.orders, x.units, money(x.revenue), money(x.cost), money(x.profit)])]);
  }
  if (name === 'best_sellers') {
    const data = rows as Awaited<ReturnType<typeof REPORTS.best_sellers>>;
    return toCsv([['name', 'sku', 'units', 'revenue', 'profit'], ...data.map((x) => [x.name, x.sku, x.units, money(x.revenue), money(x.profit)])]);
  }
  const data = rows as Awaited<ReturnType<typeof REPORTS.low_stock>>;
  return toCsv([['name', 'option', 'sku', 'quantity', 'low_stock_level'], ...data.map((x) => [x.name, x.option, x.sku, x.quantity, x.low_stock_level])]);
}

// Exports run in the background queue: a long date range or a big catalogue never blocks a request.
defineJob('report_export', async (job, r) => {
  const { report, ...q } = job.params as { report: ReportName } & Range;
  const store = (await stores.byId(r.jobs.storeId))!;
  const range = rangeSchema.parse(q);
  const rows = await REPORTS[report](r, store, range);
  return { output: reportCsv(report, rows, store.timezone), summary: { rows: rows.length } };
});

export const reportsRouter = Router();
reportsRouter.use(requireRole('owner', 'manager'), requireFeature('reports')); // profit and cost figures are not for staff

reportsRouter.get('/summary', async (req, res) => {
  const r = req.repos!;
  const q = parse(rangeSchema, req.query);
  const range = toInstants(q, req.store!.timezone);
  const [sales, stock] = await Promise.all([r.orderItems.salesByPeriod(range.from, range.to, 'month', req.store!.timezone), r.variants.summary()]);
  const sum = (k: 'revenue' | 'cost' | 'profit' | 'orders' | 'units') => sales.reduce((n, x) => n + x[k], 0);
  res.json({ from: range.fromDay, to: range.toDay, revenue: sum('revenue'), cost: sum('cost'), profit: sum('profit'), orders: sum('orders'), units: sum('units'), stock });
});

for (const name of Object.keys(REPORTS) as ReportName[]) {
  reportsRouter.get(`/${name.replace('_', '-')}`, async (req, res) => {
    const q = parse(rangeSchema, req.query);
    res.json({ items: await REPORTS[name](req.repos!, req.store!, q), ...(name !== 'low_stock' && { range: toInstants(q, req.store!.timezone) }) });
  });
}

reportsRouter.post('/exports', async (req, res) => {
  const input = parse(rangeSchema.extend({ report: z.enum(['sales', 'best_sellers', 'low_stock']) }), req.body);
  toInstants(input, req.store!.timezone); // validate the range now, not in the worker
  const job = await enqueue(req.repos!, 'report_export', req.user!.id, input);
  res.status(202).json({ id: job.id, status: job.status });
});

// ---------- Job status and downloads ----------
export const jobsRouter = Router();
jobsRouter.use(requireRole('owner', 'manager'));

jobsRouter.get('/', async (req, res) => {
  res.json({ items: await req.repos!.jobs.recent(20) });
});
jobsRouter.get('/:id', async (req, res) => {
  const job = await req.repos!.jobs.findById(String(req.params.id));
  if (!job) throw notFound('Job');
  const { input: _i, output, ...rest } = job;
  res.json({ ...rest, has_output: !!output });
});
jobsRouter.get('/:id/download', async (req, res) => {
  const job = await req.repos!.jobs.findById(String(req.params.id));
  if (!job?.output) throw notFound('Export');
  res.type('text/csv').attachment(`${String(job.params.report ?? job.type).replace('_', '-')}-${job.created_at.toISOString().slice(0, 10)}.csv`).send(job.output);
});

