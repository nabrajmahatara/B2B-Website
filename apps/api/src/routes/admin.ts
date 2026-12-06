// Platform admin API, at admin.<ROOT_DOMAIN>/api/admin/v1. A separate auth realm from the stores: its own
// secret, issuer, audience, session collection and cookie, so no store credential can ever authorize here.
import { randomBytes } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { Router, type RequestHandler, type Response } from 'express';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { planInputSchema, starterThemes, themeInputSchema } from '@platform/shared';
import { hashToken, invalidateStore, limit } from '../auth.js';
import { ensureInvoice, planFor, usage } from '../billing.js';
import { config, isProd } from '../config.js';
import {
  adminSessions, invoices, payments, plans, platformAdmins, repos, STORE_STATUSES, stores, subscriptions, supportRequests,
  themeTemplates, transaction, type PlatformAdmin,
} from '../db.js';
import { AppError, notFound, parse } from '../errors.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express { interface Request { admin?: PlatformAdmin } }
}

const ISSUER = 'platform-admin';
const AUDIENCE = 'platform';
const COOKIE = 'art';
const COOKIE_PATH = '/api/admin/v1/auth';
const SESSION_TTL_MS = 12 * 3600 * 1000; // shorter than stores: this realm can touch every store
const DAY = 864e5;

const signAdmin = (a: PlatformAdmin) => jwt.sign({}, config.PLATFORM_JWT_SECRET, { subject: a.id, audience: AUDIENCE, issuer: ISSUER, expiresIn: '15m', algorithm: 'HS256' });
const publicAdmin = (a: PlatformAdmin) => ({ id: a.id, name: a.name, email: a.email });
const dummyHash = hash('not-a-real-password-' + Math.random());

async function startAdminSession(res: Response, adminId: string, expiresAt = new Date(Date.now() + SESSION_TTL_MS)) {
  const token = randomBytes(32).toString('base64url');
  await adminSessions.insert({ admin_id: adminId, token_hash: hashToken(token), expires_at: expiresAt });
  res.cookie(COOKIE, token, { httpOnly: true, secure: isProd, sameSite: 'strict', path: COOKIE_PATH, expires: expiresAt });
}
const clearCookie = (res: Response) => res.clearCookie(COOKIE, { path: COOKIE_PATH });

/** Only served on the admin host. "admin" is a reserved subdomain, so no store can ever own it. */
const adminHostOnly: RequestHandler = (req, _res, next) => {
  if (req.hostname !== `admin.${config.ROOT_DOMAIN}`) throw new AppError(404, 'ROUTE_NOT_FOUND', 'No such endpoint');
  next();
};

const requireAdmin: RequestHandler = async (req, _res, next) => {
  const token = /^Bearer (.+)$/.exec(req.get('authorization') ?? '')?.[1];
  if (!token) throw new AppError(401, 'UNAUTHENTICATED', 'Please log in');
  let sub: string;
  try {
    sub = (jwt.verify(token, config.PLATFORM_JWT_SECRET, { algorithms: ['HS256'], issuer: ISSUER, audience: AUDIENCE }) as jwt.JwtPayload).sub!;
  } catch {
    throw new AppError(401, 'UNAUTHENTICATED', 'Your session has expired. Please log in again.');
  }
  const admin = await platformAdmins.byId(sub);
  if (!admin || admin.status !== 'active') throw new AppError(401, 'UNAUTHENTICATED', 'Please log in');
  req.admin = admin;
  next();
};

export const adminRouter = Router();
adminRouter.use(adminHostOnly);

// ---------- Auth ----------
adminRouter.post('/auth/login', async (req, res) => {
  const { email, password } = parse(z.object({ email: z.string().trim().toLowerCase().max(200), password: z.string().max(200) }), req.body);
  await limit(`admin-login:ip:${req.ip}`, 10, 900);
  await limit(`admin-login:acct:${email}`, 5, 900);
  const admin = await platformAdmins.byEmail(email);
  const ok = await verify(admin?.password_hash ?? (await dummyHash), password);
  if (!admin || !ok || admin.status !== 'active') {
    req.log.warn({ outcome: 'admin_login_failed' }, 'admin auth');
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
  }
  await startAdminSession(res, admin.id);
  req.log.info({ admin_id: admin.id, outcome: 'admin_login_ok' }, 'admin auth');
  res.json({ access_token: signAdmin(admin), admin: publicAdmin(admin) });
});

adminRouter.post('/auth/refresh', async (req, res) => {
  const token = req.cookies?.[COOKIE];
  if (!token) throw new AppError(401, 'UNAUTHENTICATED', 'Please log in');
  const session = await adminSessions.consume(hashToken(token));
  if (!session) {
    const reused = await adminSessions.byHash(hashToken(token));
    if (reused?.revoked_at) {
      await adminSessions.revokeAll(reused.admin_id); // a used token came back: it was copied
      req.log.warn({ admin_id: reused.admin_id, outcome: 'admin_refresh_reuse' }, 'admin auth');
    }
    clearCookie(res);
    throw new AppError(401, 'UNAUTHENTICATED', 'Please log in');
  }
  const admin = await platformAdmins.byId(session.admin_id);
  if (!admin || admin.status !== 'active') { clearCookie(res); throw new AppError(401, 'UNAUTHENTICATED', 'Please log in'); }
  await startAdminSession(res, admin.id, session.expires_at);
  res.json({ access_token: signAdmin(admin), admin: publicAdmin(admin) });
});

adminRouter.post('/auth/logout', async (req, res) => {
  const token = req.cookies?.[COOKIE];
  if (token) await adminSessions.consume(hashToken(token));
  clearCookie(res);
  res.status(204).end();
});

adminRouter.use(requireAdmin);
adminRouter.get('/auth/me', (req, res) => void res.json({ admin: publicAdmin(req.admin!) }));

// ---------- Stores ----------
const page = { page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(25) };

adminRouter.get('/stores', async (req, res) => {
  const q = parse(z.object({ status: z.enum(STORE_STATUSES).optional(), search: z.string().trim().max(80).optional(), ...page }), req.query);
  const { items, total } = await stores.list({ status: q.status, search: q.search || undefined }, q);
  const allPlans = new Map((await plans.all()).map((p) => [p.id, p.name]));
  const rows = await Promise.all(items.map(async (s) => {
    const sub = await subscriptions.forStore(s.id);
    return {
      id: s.id, name: s.name, subdomain: s.subdomain, status: s.status, suspended_by_admin: s.suspended_by_admin,
      plan: sub ? allPlans.get(sub.plan_id) ?? '—' : '—', interval: sub?.interval, paid_until: sub?.current_period_end ?? null,
      created_at: s.created_at, last_active_at: s.last_active_at ?? null, delete_after: s.delete_after ?? null,
    };
  }));
  res.json({ items: rows, total, page: q.page, limit: q.limit });
});

async function storeDetail(id: string) {
  const store = await stores.byId(id);
  if (!store) throw notFound('Store');
  const [{ sub, plan }, used, invs, pays, owner] = await Promise.all([
    planFor(id), usage(id), invoices.forStore(id, 24), payments.forStore(id, 24),
    repos(id).users.all().then((u) => u.find((x) => x.role === 'owner')),
  ]);
  return {
    store: {
      id: store.id, name: store.name, subdomain: store.subdomain, business_type: store.business_type, status: store.status,
      status_reason: store.status_reason, suspended_by_admin: store.suspended_by_admin, created_at: store.created_at,
      last_active_at: store.last_active_at ?? null, trial_ends_at: store.trial_ends_at, delete_after: store.delete_after ?? null, contact: store.contact,
    },
    owner: owner ? { name: owner.name, email: owner.email } : null,
    subscription: { plan: { id: plan.id, name: plan.name }, interval: sub.interval, current_period_end: sub.current_period_end, past_due_since: sub.past_due_since ?? null, cancel_at_period_end: sub.cancel_at_period_end },
    usage: used, limits: plan.limits, invoices: invs, payments: pays,
  };
}
adminRouter.get('/stores/:id', async (req, res) => { res.json(await storeDetail(String(req.params.id))); });

const audit = (req: Parameters<RequestHandler>[0], action: string, extra: object) => req.log.info({ admin_id: req.admin!.id, action, ...extra }, 'admin action');

adminRouter.post('/stores/:id/suspend', async (req, res) => {
  const { reason } = parse(z.object({ reason: z.string().trim().min(3).max(300) }), req.body);
  const id = String(req.params.id);
  const s = await stores.setStatus(id, STORE_STATUSES, { status: 'suspended', suspended_by_admin: true, status_reason: reason });
  if (!s) throw notFound('Store');
  await invalidateStore(s);
  audit(req, 'store_suspend', { store_id: id, reason });
  res.json(await storeDetail(id));
});

/**
 * Lifts a suspension or a scheduled deletion. If the paid (or trial) period is still running the store reopens as it
 * was; otherwise it is past due from today, so the owner gets the usual grace days to pay.
 */
adminRouter.post('/stores/:id/reactivate', async (req, res) => {
  const id = String(req.params.id);
  const store = await stores.byId(id);
  if (!store) throw notFound('Store');
  const { sub } = await planFor(id);
  const now = new Date();
  const running = sub.current_period_end > now;
  const paidBefore = (await invoices.forStore(id, 100)).some((i) => i.status === 'paid');
  const s = await transaction(async (tx) => {
    await subscriptions.update(id, { past_due_since: running ? undefined : now, cancel_at_period_end: false }, tx);
    return stores.setStatus(id, STORE_STATUSES, {
      status: running ? (paidBefore ? 'active' : 'trialing') : 'past_due', suspended_by_admin: false, status_reason: running ? '' : 'payment_overdue', delete_after: undefined,
    }, tx);
  });
  if (!running) await ensureInvoice(id);
  await invalidateStore(s!);
  audit(req, 'store_reactivate', { store_id: id, status: s!.status });
  res.json(await storeDetail(id));
});

/** Closes the store now and deletes its data after the retention period. Reactivate undoes it until then. */
adminRouter.post('/stores/:id/delete', async (req, res) => {
  const id = String(req.params.id);
  const store = await stores.byId(id);
  if (!store) throw notFound('Store');
  const { confirm } = parse(z.object({ confirm: z.string() }), req.body);
  if (confirm !== store.subdomain) throw new AppError(400, 'CONFIRMATION_MISMATCH', `Type the store's subdomain (${store.subdomain}) to confirm`);
  const s = await stores.setStatus(id, STORE_STATUSES, {
    status: 'cancelled', status_reason: 'deleted_by_admin', delete_after: new Date(Date.now() + config.DATA_RETENTION_DAYS * DAY),
  });
  await invoices.voidOpen(id);
  await invalidateStore(s!);
  audit(req, 'store_delete_scheduled', { store_id: id, delete_after: s!.delete_after });
  res.json(await storeDetail(id));
});

// ---------- Plans ----------
adminRouter.get('/plans', async (_req, res) => {
  const all = await plans.all();
  res.json({ items: await Promise.all(all.map(async (p) => ({ ...p, stores: await subscriptions.countByPlan(p.id) }))) });
});
adminRouter.post('/plans', async (req, res) => {
  const p = await plans.insert(parse(planInputSchema, req.body));
  audit(req, 'plan_create', { plan_id: p.id });
  res.status(201).json(p);
});
adminRouter.patch('/plans/:id', async (req, res) => {
  const p = await plans.update(String(req.params.id), parse(planInputSchema.partial(), req.body));
  if (!p) throw notFound('Plan');
  audit(req, 'plan_update', { plan_id: p.id });
  res.json(p); // price changes apply from each store's next invoice
});

// ---------- Revenue ----------
adminRouter.get('/revenue', async (_req, res) => {
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const [mrr, byStatus, newStores, cancelled, paid, failed, openSupport] = await Promise.all([
    subscriptions.mrr(), stores.countByStatus(), stores.createdBetween(monthStart, now), stores.cancelledSince(monthStart),
    invoices.paidSince(monthStart), payments.recentFailed(new Date(now.getTime() - 30 * DAY), 50), supportRequests.countOpen(),
  ]);
  const names = new Map((await stores.byIds([...new Set(failed.map((p) => p.store_id))])).map((s) => [s.id, s]));
  const overdue = await stores.list({ status: 'past_due' }, { page: 1, limit: 50 });
  const readOnly = await stores.list({ status: 'read_only' }, { page: 1, limit: 50 });
  res.json({
    mrr, by_status: byStatus, new_stores_this_month: newStores, cancelled_this_month: cancelled,
    collected_this_month: paid.total, payments_this_month: paid.count, open_support_requests: openSupport,
    failed_payments: failed.map((p) => ({ id: p.id, store: names.get(p.store_id) ?? null, provider: p.provider, amount: p.amount, reason: p.failure_reason, created_at: p.created_at })),
    overdue_stores: [...overdue.items, ...readOnly.items].map((s) => ({ id: s.id, name: s.name, subdomain: s.subdomain, status: s.status })),
  });
});

// ---------- Support ----------
adminRouter.get('/support', async (req, res) => {
  const q = parse(z.object({ status: z.enum(['open', 'closed']).optional(), ...page }), req.query);
  const { items, total } = await supportRequests.list(q.status, q);
  const names = new Map((await stores.byIds([...new Set(items.map((i) => i.store_id))])).map((s) => [s.id, s]));
  res.json({ items: items.map((i) => ({ ...i, store: names.get(i.store_id) ?? null })), total, page: q.page, limit: q.limit });
});
adminRouter.patch('/support/:id', async (req, res) => {
  const { status } = parse(z.object({ status: z.enum(['open', 'closed']) }), req.body);
  const r = await supportRequests.setStatus(String(req.params.id), status);
  if (!r) throw notFound('Support request');
  res.json(r);
});

// ---------- Starter theme templates ----------
/** Built-ins are copied in on first use, so the admin edits real rows. "{store}" stands for the store's name. */
async function templates() {
  if ((await themeTemplates.count()) === 0) {
    await themeTemplates.insertMany(starterThemes('{store}').map((t, sort) => ({ ...t, sort }))).catch((e) => { if (e?.code !== 11000) throw e; });
  }
  return themeTemplates.all();
}
adminRouter.get('/theme-templates', async (_req, res) => { res.json({ items: await templates() }); });
adminRouter.post('/theme-templates', async (req, res) => {
  await templates();
  res.status(201).json(await themeTemplates.insert({ ...parse(themeInputSchema, req.body), sort: 1000 }));
});
adminRouter.patch('/theme-templates/:id', async (req, res) => {
  const t = await themeTemplates.update(String(req.params.id), parse(themeInputSchema.partial(), req.body));
  if (!t) throw notFound('Template');
  res.json(t);
});
adminRouter.delete('/theme-templates/:id', async (req, res) => {
  if ((await templates()).length <= 1) throw new AppError(409, 'LAST_TEMPLATE', 'Keep at least one starter theme');
  if (!(await themeTemplates.delete(String(req.params.id)))) throw notFound('Template');
  res.status(204).end();
});
