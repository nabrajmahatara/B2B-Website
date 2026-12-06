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
  adminSessions, auditLogs, invoices, payments, plans, platformAdmins, repos, STORE_STATUSES, stores, subscriptions, supportRequests,
  themeTemplates, transaction, type PlatformAdmin,
} from '../db.js';
import { AppError, notFound, parse } from '../errors.js';
import { audit, diff } from '../audit.js';
import { checkSecondFactor, decryptSecret, encryptSecret, newSecret, recoveryCodes, verifyTotp } from '../totp.js';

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
const publicAdmin = (a: PlatformAdmin) => ({ id: a.id, name: a.name, email: a.email, two_factor: !!a.totp_enabled_at });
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
  const { email, password, code } = parse(z.object({ email: z.string().trim().toLowerCase().max(200), password: z.string().max(200), code: z.string().max(20).optional() }), req.body);
  await limit(`admin-login:ip:${req.ip}`, 10, 900);
  await limit(`admin-login:acct:${email}`, 5, 900);
  const admin = await platformAdmins.byEmail(email);
  const ok = await verify(admin?.password_hash ?? (await dummyHash), password);
  if (!admin || !ok || admin.status !== 'active') {
    req.log.warn({ outcome: 'admin_login_failed' }, 'admin auth');
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
  }
  if (admin.totp_enabled_at) {
    const second = await checkSecondFactor(admin, code, (s) => platformAdmins.claimTotpStep(admin.id, s), (h) => platformAdmins.useRecoveryCode(admin.id, h));
    if (second === 'required') throw new AppError(401, 'TWO_FACTOR_REQUIRED', 'Enter the 6-digit code from your authenticator app');
    if (second === 'invalid') {
      req.log.warn({ admin_id: admin.id, outcome: 'admin_login_2fa_failed' }, 'admin auth');
      throw new AppError(401, 'TWO_FACTOR_INVALID', 'That code is not right. Check the time on your phone and try a new code.');
    }
    req.admin = admin;
    if (second === 'recovery') await audit(req, 'admin.recovery_code_used', `${admin.name} logged in with a recovery code`);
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

// ---------- Two-factor login for admins ----------
adminRouter.post('/auth/2fa/setup', async (req, res) => {
  const a = req.admin!;
  if (a.totp_enabled_at) throw new AppError(409, 'TWO_FACTOR_ON', 'Two-factor login is already on');
  const s = await newSecret(a.email, `${config.PLATFORM_NAME} admin`);
  await platformAdmins.update(a.id, { totp_secret_enc: encryptSecret(s.secret) });
  res.json(s);
});
adminRouter.post('/auth/2fa/enable', async (req, res) => {
  const { code } = parse(z.object({ code: z.string().trim().max(10) }), req.body);
  const a = req.admin!;
  if (a.totp_enabled_at) throw new AppError(409, 'TWO_FACTOR_ON', 'Two-factor login is already on');
  if (!a.totp_secret_enc) throw new AppError(400, 'TWO_FACTOR_NOT_SET_UP', 'Start the setup first');
  await limit(`admin-2fa:${a.id}`, 10, 900);
  const s = verifyTotp(decryptSecret(a.totp_secret_enc), code);
  if (s === null) throw new AppError(400, 'TWO_FACTOR_INVALID', 'That code is not right. Check the time on your phone and try a new code.');
  const rc = recoveryCodes();
  await platformAdmins.update(a.id, { totp_enabled_at: new Date(), totp_last_step: s, recovery_code_hashes: rc.hashes });
  await audit(req, 'admin.two_factor_enabled', `${a.name} turned on two-factor login`);
  res.json({ recovery_codes: rc.codes });
});
adminRouter.post('/auth/2fa/disable', async (req, res) => {
  const { password, code } = parse(z.object({ password: z.string().max(200), code: z.string().trim().max(20) }), req.body);
  const a = req.admin!;
  if (!a.totp_enabled_at) throw new AppError(409, 'TWO_FACTOR_OFF', 'Two-factor login is already off');
  await limit(`admin-2fa:${a.id}`, 10, 900);
  if (!(await verify(a.password_hash, password))) throw new AppError(400, 'INVALID_CREDENTIALS', 'Password is incorrect');
  const second = await checkSecondFactor(a, code, (s) => platformAdmins.claimTotpStep(a.id, s), (h) => platformAdmins.useRecoveryCode(a.id, h));
  if (second === 'invalid' || second === 'required') throw new AppError(400, 'TWO_FACTOR_INVALID', 'That code is not right');
  await platformAdmins.update(a.id, { totp_secret_enc: undefined, totp_enabled_at: undefined, recovery_code_hashes: undefined, totp_last_step: undefined });
  await audit(req, 'admin.two_factor_disabled', `${a.name} turned off two-factor login`);
  res.status(204).end();
});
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
    owner: owner ? { name: owner.name, email: owner.email, two_factor: !!owner.totp_enabled_at } : null,
    subscription: { plan: { id: plan.id, name: plan.name }, interval: sub.interval, current_period_end: sub.current_period_end, past_due_since: sub.past_due_since ?? null, cancel_at_period_end: sub.cancel_at_period_end },
    usage: used, limits: plan.limits, invoices: invs, payments: pays,
  };
}
adminRouter.get('/stores/:id', async (req, res) => { res.json(await storeDetail(String(req.params.id))); });


adminRouter.post('/stores/:id/suspend', async (req, res) => {
  const { reason } = parse(z.object({ reason: z.string().trim().min(3).max(300) }), req.body);
  const id = String(req.params.id);
  const s = await stores.setStatus(id, STORE_STATUSES, { status: 'suspended', suspended_by_admin: true, status_reason: reason });
  if (!s) throw notFound('Store');
  await invalidateStore(s);
  await audit(req, 'admin.store_suspended', `Platform admin ${req.admin!.name} suspended the store: ${reason}`, { store_id: id, target_type: 'store', target_id: id });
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
  await audit(req, 'admin.store_reactivated', `Platform admin ${req.admin!.name} reactivated the store (now ${s!.status.replace('_', ' ')})`, { store_id: id, target_type: 'store', target_id: id });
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
  await audit(req, 'admin.store_deleted', `Platform admin ${req.admin!.name} closed the store; data is deleted after ${s!.delete_after!.toISOString().slice(0, 10)}`, { store_id: id, target_type: 'store', target_id: id });
  res.json(await storeDetail(id));
});

// ---------- Plans ----------
adminRouter.get('/plans', async (_req, res) => {
  const all = await plans.all();
  res.json({ items: await Promise.all(all.map(async (p) => ({ ...p, stores: await subscriptions.countByPlan(p.id) }))) });
});
adminRouter.post('/plans', async (req, res) => {
  const p = await plans.insert(parse(planInputSchema, req.body));
  await audit(req, 'admin.plan_created', `Created plan ${p.name}`, { target_type: 'plan', target_id: p.id });
  res.status(201).json(p);
});
adminRouter.patch('/plans/:id', async (req, res) => {
  const input = parse(planInputSchema.partial(), req.body);
  const before = await plans.byId(String(req.params.id));
  if (!before) throw notFound('Plan');
  const p = (await plans.update(before.id, input))!;
  await audit(req, 'admin.plan_updated', `Changed plan ${p.name}`, { target_type: 'plan', target_id: p.id, changes: diff(before, input, Object.keys(input) as (keyof typeof input)[]) });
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
  const t = await themeTemplates.insert({ ...parse(themeInputSchema, req.body), sort: 1000 });
  await audit(req, 'admin.template_created', `Added starter theme ${t.name}`, { target_type: 'theme_template', target_id: t.id });
  res.status(201).json(t);
});
adminRouter.patch('/theme-templates/:id', async (req, res) => {
  const t = await themeTemplates.update(String(req.params.id), parse(themeInputSchema.partial(), req.body));
  if (!t) throw notFound('Template');
  await audit(req, 'admin.template_updated', `Changed starter theme ${t.name}`, { target_type: 'theme_template', target_id: t.id });
  res.json(t);
});
adminRouter.delete('/theme-templates/:id', async (req, res) => {
  if ((await templates()).length <= 1) throw new AppError(409, 'LAST_TEMPLATE', 'Keep at least one starter theme');
  if (!(await themeTemplates.delete(String(req.params.id)))) throw notFound('Template');
  await audit(req, 'admin.template_deleted', 'Deleted a starter theme', { target_type: 'theme_template', target_id: String(req.params.id) });
  res.status(204).end();
});

// ---------- Audit trail ----------
adminRouter.get('/audit', async (req, res) => {
  const q = parse(z.object({ store_id: z.string().max(64).optional(), ...page }), req.query);
  const { items, total } = q.store_id ? await auditLogs.forStore(q.store_id, q) : await auditLogs.byAdmins(q);
  res.json({ items, total, page: q.page, limit: q.limit });
});

/** For an owner who lost both their phone and their recovery codes; the platform confirms who they are first. */
adminRouter.post('/stores/:id/reset-owner-2fa', async (req, res) => {
  const id = String(req.params.id);
  const r = repos(id);
  const owner = (await r.users.all()).find((u) => u.role === 'owner');
  if (!owner) throw notFound('Store owner');
  await r.users.update(owner.id, { totp_secret_enc: undefined, totp_enabled_at: undefined, recovery_code_hashes: undefined, totp_last_step: undefined });
  await r.sessions.revokeAllForUser(owner.id);
  await audit(req, 'admin.owner_two_factor_reset', `Platform admin ${req.admin!.name} turned off two-factor login for ${owner.name}`, { store_id: id, target_type: 'user', target_id: owner.id });
  res.json(await storeDetail(id));
});
