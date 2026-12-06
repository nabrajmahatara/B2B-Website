// Membership billing: plans, limits, invoices, payments and the store lifecycle
// (trialing -> active -> past_due -> read_only -> suspended, or cancelled), driven by a periodic sweep.
import type { RequestHandler } from 'express';
import { addInterval, planPrice, type BillingInterval, type Feature, type LimitKey, type PlanInput } from '@platform/shared';
import { invalidateStore } from './auth.js';
import { config } from './config.js';
import {
  invoices, payments, plans, purgeStore, repos, stores, subscriptions, transaction,
  type Invoice, type Payment, type PlanRow, type Store, type StoreStatus, type Tx,
} from './db.js';
import { sendEmail } from './email.js';
import { AppError } from './errors.js';
import { defineTask, schedule } from './jobs.js';
import { log } from './log.js';
import { provider, type CheckResult } from './payments.js';

const DAY = 864e5;

// ---------- Plans ----------
/** Created on first start if there are no plans. The platform admin edits them afterwards. */
export const DEFAULT_PLANS: PlanInput[] = [
  { code: 'starter', name: 'Starter', description: 'For a single small shop.', monthly_price: 99900, annual_price: 999000, sort: 1, status: 'active',
    limits: { products: 100, staff: 2, themes: 15, storage_mb: 500 }, features: ['reports'] },
  { code: 'growth', name: 'Growth', description: 'Purchasing and more staff for a busy shop.', monthly_price: 249900, annual_price: 2499000, sort: 2, status: 'active',
    limits: { products: 2000, staff: 10, themes: 40, storage_mb: 5000 }, features: ['reports', 'purchasing'] },
  { code: 'pro', name: 'Pro', description: 'No limits, plus your own domain.', monthly_price: 499900, annual_price: 4999000, sort: 3, status: 'active',
    limits: { products: null, staff: null, themes: null, storage_mb: 20000 }, features: ['reports', 'purchasing', 'custom_domain'] },
];
export async function ensurePlans() {
  if ((await plans.count()) > 0) return;
  for (const p of DEFAULT_PLANS) await plans.insert(p).catch((e) => { if (e?.code !== 11000) throw e; }); // two instances starting at once
}

/** Stores created before billing existed get a subscription on the cheapest plan, with their trial end as the period end. */
export async function backfillSubscriptions() {
  const cheapest = (await plans.all(true))[0];
  for (const id of await stores.withoutSubscription()) {
    const store = (await stores.byId(id))!;
    await subscriptions.insert({ store_id: id, plan_id: cheapest.id, interval: 'monthly', current_period_end: store.trial_ends_at })
      .catch((e) => { if (e?.code !== 11000) throw e; });
    log.info({ store_id: id }, 'subscription backfilled');
  }
}

/** The store's subscription and its plan. Every store has both from signup on. */
export async function planFor(storeId: string, tx?: Tx) {
  const sub = await subscriptions.forStore(storeId, tx);
  if (!sub) throw new AppError(500, 'NO_SUBSCRIPTION', 'This store has no subscription');
  const plan = await plans.byId(sub.plan_id, tx);
  if (!plan) throw new AppError(500, 'NO_PLAN', 'This store has no plan');
  return { sub, plan };
}

// ---------- Limits and features ----------
const LIMIT_LABELS: Record<LimitKey, string> = { products: 'active products', staff: 'staff accounts', themes: 'themes', storage_mb: 'MB of storage' };

export async function usage(storeId: string, tx?: Tx): Promise<Record<Exclude<LimitKey, 'storage_mb'>, number> & { storage_mb: number }> {
  const r = repos(storeId);
  const [products, staff, themes, store] = await Promise.all([r.products.countActive(tx), r.users.countStaff(tx), r.themes.countAll(tx), stores.byId(storeId)]);
  return { products, staff, themes, storage_mb: Math.round((store?.storage_bytes ?? 0) / 1024 / 1024 * 10) / 10 };
}

export const limitError = (plan: PlanRow, key: LimitKey, used: number, limit: number) => new AppError(402, 'PLAN_LIMIT',
  `Your ${plan.name} plan allows ${limit} ${LIMIT_LABELS[key]}. Upgrade your plan to add more.`, { limit: key, max: limit, used, plan: plan.code });

/**
 * Throws PLAN_LIMIT if adding `adding` more of `key` would pass the plan's limit. Call inside the transaction
 * that creates the rows: it writes the store row first, so concurrent creates serialize and cannot both slip under.
 */
export async function assertWithinLimit(storeId: string, key: Exclude<LimitKey, 'storage_mb'>, tx: Tx, adding = 1) {
  await stores.lockForLimit(storeId, tx);
  const { plan } = await planFor(storeId, tx);
  const max = plan.limits[key];
  if (max === null || max === undefined) return;
  const used = (await usage(storeId, tx))[key];
  if (used + adding > max) throw limitError(plan, key, used, max);
}

export const requireFeature = (feature: Feature): RequestHandler => async (req, _res, next) => {
  const { plan } = await planFor(req.store!.id);
  if (!plan.features.includes(feature)) {
    throw new AppError(402, 'FEATURE_NOT_IN_PLAN', `${feature === 'purchasing' ? 'Purchasing' : feature === 'reports' ? 'Reports' : 'This feature'} is not included in your ${plan.name} plan. Upgrade to use it.`, { feature, plan: plan.code });
  }
  next();
};

/** Which plans the store's current usage fits into (a downgrade below current usage is refused). */
export async function assertFits(storeId: string, plan: PlanRow) {
  const used = await usage(storeId);
  for (const key of ['products', 'staff', 'themes'] as const) {
    const max = plan.limits[key];
    if (max !== null && max !== undefined && used[key] > max) {
      throw new AppError(409, 'PLAN_TOO_SMALL', `You have ${used[key]} ${LIMIT_LABELS[key]}, but the ${plan.name} plan allows ${max}. Remove some first, or choose a bigger plan.`, { limit: key, max, used: used[key] });
    }
  }
}

// ---------- What a store may do in each state ----------
const ALWAYS_ALLOWED = ['/billing', '/auth', '/support'];
const allowedPath = (path: string) => ALWAYS_ALLOWED.some((p) => path === p || path.startsWith(`${p}/`));
/**
 * Read-only: anyone can look, nobody can change anything except paying.
 * Suspended or cancelled: only the owner, and only to pay, get support or see the store.
 */
export const enforceStoreStatus: RequestHandler = (req, _res, next) => {
  const status = req.store!.status;
  if (status === 'read_only' && req.method !== 'GET' && !allowedPath(req.path)) {
    throw new AppError(403, 'STORE_READ_ONLY', 'Your store is read-only because a payment is overdue. Pay the open invoice in Billing to unlock it.');
  }
  if (status === 'suspended' || status === 'cancelled') {
    const ok = req.user!.role === 'owner' && (allowedPath(req.path) || (req.method === 'GET' && req.path === '/store'));
    if (!ok) throw new AppError(403, 'STORE_SUSPENDED', req.store!.suspended_by_admin
      ? 'This store has been suspended. Please contact support.'
      : 'This store is suspended. The owner can reactivate it by paying the open invoice in Billing.');
  }
  next();
};

// ---------- Emails ----------
type Notice = 'trial_ending' | 'renewal_reminder' | 'payment_overdue' | 'read_only' | 'suspended' | 'cancelled' | 'payment_received';
/** Queues one notice per (kind, key): the task id makes a repeat a no-op. */
const notify = (storeId: string, kind: Notice, key: string) => schedule('billing_email', { id: `${kind}.${key}`, store_id: storeId, kind }, 0);

function noticeText(kind: Notice, s: Store, ctx: { amount?: string; date?: string }) {
  const where = `your store dashboard (${s.subdomain}.${config.ROOT_DOMAIN}/admin, Billing)`;
  switch (kind) {
    case 'trial_ending': return [`Your free trial ends on ${ctx.date}`, `Your free trial of ${config.PLATFORM_NAME} for ${s.name} ends on ${ctx.date}. To keep your store open, pay ${ctx.amount} in ${where}.`];
    case 'renewal_reminder': return [`Your plan renews on ${ctx.date}`, `Your membership for ${s.name} renews on ${ctx.date}. The amount due is ${ctx.amount}. Pay it in ${where}.`];
    case 'payment_overdue': return ['Payment overdue', `We have not received the ${ctx.amount} payment for ${s.name}. Pay it in ${where} within ${config.BILLING_READ_ONLY_DAYS} days to avoid your store becoming read-only.`];
    case 'read_only': return ['Your store is now read-only', `${s.name} is read-only because the payment of ${ctx.amount} is overdue. Your website stays visible, but you cannot make changes or take online orders. Pay in ${where} to unlock it. The store will be suspended after ${config.BILLING_SUSPEND_DAYS} days overdue.`];
    case 'suspended': return ['Your store is suspended', `${s.name} is suspended because the payment is overdue. Your data is kept for ${config.DATA_RETENTION_DAYS} days. Pay in ${where} to reactivate it.`];
    case 'cancelled': return ['Your membership has ended', `The membership for ${s.name} has ended. Your data is kept for ${config.DATA_RETENTION_DAYS} days. Pay in ${where} at any time before then to reopen your store.`];
    case 'payment_received': return ['Payment received, thank you', `We received your payment of ${ctx.amount} for ${s.name}. Your plan is paid until ${ctx.date}.`];
  }
}

const money = (paisa: number) => `Rs ${(paisa / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;
const day = (d: Date, tz: string) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: tz });

defineTask('billing_email', async (d) => {
  const store = await stores.byId(d.store_id!);
  if (!store) return;
  const owner = (await repos(store.id).users.all()).find((u) => u.role === 'owner');
  if (!owner) return;
  const sub = await subscriptions.forStore(store.id);
  const open = (await invoices.openForStore(store.id))[0];
  const [subject, text] = noticeText(d.kind as Notice, store, {
    amount: open ? money(open.amount) : undefined,
    date: sub ? day(sub.current_period_end, store.timezone) : undefined,
  });
  await sendEmail({ to: owner.email, subject, text });
});

// ---------- Invoices ----------
/**
 * Seller, buyer and VAT as they are now, copied onto each invoice. Prices include VAT, so the VAT is taken out of the
 * total: taxable = total x 100 / (100 + rate), rounded to the paisa, and VAT is the rest (the two always add up).
 */
export function taxDetails(store: Pick<Store, 'name' | 'contact' | 'billing'>, amount: number) {
  const rate = config.PLATFORM_VAT_REGISTERED ? config.VAT_RATE : 0;
  const taxable = Math.round((amount * 100) / (100 + rate));
  const b = store.billing;
  return {
    seller: { legal_name: config.PLATFORM_LEGAL_NAME || config.PLATFORM_NAME, address: config.PLATFORM_ADDRESS, pan: config.PLATFORM_PAN ?? '', vat_registered: config.PLATFORM_VAT_REGISTERED },
    buyer: { legal_name: b?.legal_name || store.name, address: b?.address || store.contact.address, pan: b?.pan ?? '' },
    vat_rate: rate, taxable_amount: taxable, vat_amount: amount - taxable,
  };
}

/** The open invoice for the store's next period, created if missing. Safe to call concurrently. */
export async function ensureInvoice(storeId: string): Promise<{ invoice: Invoice; created: boolean } | null> {
  const { sub, plan } = await planFor(storeId);
  if (sub.cancel_at_period_end) return null;
  const existing = (await invoices.openForStore(storeId))[0];
  if (existing) return { invoice: existing, created: false };
  const store = (await stores.byId(storeId))!;
  const amount = planPrice(plan, sub.interval);
  try {
    const invoice = await transaction(async (tx) => invoices.insert({
      store_id: storeId, number: await repos(storeId).counters.next('invoice', tx), plan_id: plan.id, plan_name: plan.name,
      interval: sub.interval, amount, period_start: sub.current_period_end,
      period_end: addInterval(sub.current_period_end, sub.interval), ...taxDetails(store, amount),
    }, tx));
    return { invoice, created: true };
  } catch (e) {
    if ((e as { code?: number }).code !== 11000) throw e;
    return { invoice: (await invoices.openForStore(storeId))[0], created: false }; // a concurrent call made it
  }
}

// ---------- Payments ----------
/**
 * Records the provider's verdict on a payment. Paid: invoice paid, period extended, store reopened. Each step is a
 * conditional update inside one transaction, so a duplicate callback or a concurrent reconcile applies it once.
 */
export async function applyCheck(p: Payment, result: CheckResult) {
  if (result.status === 'pending') return false;
  if (result.status === 'paid' && result.amount !== p.amount) {
    log.error({ store_id: p.store_id, payment_id: p.id, expected: p.amount, got: result.amount }, 'payment amount mismatch');
    result = { ...result, status: 'failed', reason: 'AMOUNT_MISMATCH' };
  }
  if (result.status === 'failed') {
    const settled = await payments.settle(p.id, 'failed', { raw: result.raw, failure_reason: result.reason });
    if (settled) log.warn({ store_id: p.store_id, payment_id: p.id, reason: result.reason }, 'membership payment failed');
    return false;
  }
  const now = new Date();
  const store = await transaction(async (tx) => {
    if (!(await payments.settle(p.id, 'paid', { raw: result.raw }, tx))) return null; // already applied
    const inv = await invoices.byId(p.store_id, p.invoice_id, tx);
    if (!inv) throw new Error(`invoice ${p.invoice_id} missing`);
    if (inv.status === 'open') await invoices.markPaid(p.store_id, inv.id, p.id, tx);
    // A late payment starts the paid period today, so an overdue store does not lose the days it was locked.
    const sub = (await subscriptions.forStore(p.store_id, tx))!;
    const start = new Date(Math.max(inv.period_start.getTime(), now.getTime()));
    const end = addInterval(start, inv.interval);
    await subscriptions.update(p.store_id, {
      current_period_end: end > sub.current_period_end ? end : sub.current_period_end, past_due_since: undefined, cancel_at_period_end: false,
    }, tx);
    const current = (await stores.byId(p.store_id))!;
    if (current.suspended_by_admin) return current;
    return stores.setStatus(p.store_id, ['trialing', 'active', 'past_due', 'read_only', 'suspended', 'cancelled'],
      { status: 'active', status_reason: '', delete_after: undefined }, tx);
  });
  if (!store) return false;
  await invalidateStore(store);
  await notify(p.store_id, 'payment_received', p.id);
  log.info({ store_id: p.store_id, payment_id: p.id, amount: p.amount }, 'membership payment received');
  return true;
}

/** Asks the provider about a payment and applies the answer. */
export async function reconcile(p: Payment) {
  return applyCheck(p, await provider(p.provider).check(p));
}

// ---------- Plan changes ----------
/**
 * Changes plan or interval at once. The new price applies from the next invoice: any open invoice is replaced.
 * shortcut: no proration for a mid-period upgrade; add it if stores upgrade often mid-period.
 */
export async function changePlan(storeId: string, planId: string, interval: BillingInterval) {
  const plan = await plans.byId(planId);
  if (!plan || plan.status !== 'active') throw new AppError(404, 'NOT_FOUND', 'Plan not found');
  await assertFits(storeId, plan);
  await transaction(async (tx) => {
    await subscriptions.update(storeId, { plan_id: plan.id, interval }, tx);
    await invoices.voidOpen(storeId, tx);
  });
  let store = (await stores.byId(storeId))!;
  if (store.custom_domain && !plan.features.includes('custom_domain')) {
    // The new plan has no own-domain feature: the store goes back to its platform address only.
    await stores.setDomain(storeId, { custom_domain: undefined, custom_domain_token: undefined, custom_domain_verified_at: undefined });
    await invalidateStore(store);
    store = (await stores.byId(storeId))!;
  }
  const { sub } = await planFor(storeId);
  const dueSoon = sub.current_period_end.getTime() - Date.now() < config.BILLING_REMINDER_DAYS * DAY;
  if (dueSoon || ['past_due', 'read_only', 'suspended'].includes(store.status)) await ensureInvoice(storeId);
}

// ---------- The sweep ----------
async function moveStatus(store: Pick<Store, 'id' | 'subdomain'>, from: StoreStatus[], set: Partial<Store> & { status: StoreStatus }) {
  const updated = await stores.setStatus(store.id, from, set);
  if (updated) await invalidateStore(updated);
  return updated;
}

/**
 * One pass over every store's billing. Idempotent and safe to run concurrently: every change is a conditional
 * update from the expected state, and notices are keyed so they go out once.
 * shortcut: each step handles up to 500 stores per run; the sweep runs every 15 minutes, so a backlog clears over runs.
 */
export async function runBillingSweep(now = new Date()) {
  const BATCH = 500;
  const counts = { invoices: 0, past_due: 0, cancelled: 0, read_only: 0, suspended: 0, purged: 0, reconciled: 0 };

  // 1. Invoice the next period a few days ahead, with a reminder.
  for (const sub of await subscriptions.endingBetween(now, new Date(now.getTime() + config.BILLING_REMINDER_DAYS * DAY), BATCH)) {
    const store = await stores.byId(sub.store_id);
    if (!store || sub.cancel_at_period_end || store.suspended_by_admin || !['trialing', 'active'].includes(store.status)) continue;
    const res = await ensureInvoice(store.id);
    if (res?.created) {
      counts.invoices++;
      await notify(store.id, store.status === 'trialing' ? 'trial_ending' : 'renewal_reminder', res.invoice.id);
    }
  }

  // 2. Period over and unpaid: past due (or cancelled, if the owner asked to cancel).
  for (const sub of await subscriptions.endingBetween(new Date(0), now, BATCH)) {
    const store = await stores.byId(sub.store_id);
    if (!store || !['trialing', 'active'].includes(store.status)) continue;
    if (sub.cancel_at_period_end) {
      if (await moveStatus(store, ['trialing', 'active'], { status: 'cancelled', status_reason: 'cancelled_by_owner', delete_after: new Date(now.getTime() + config.DATA_RETENTION_DAYS * DAY) })) {
        await invoices.voidOpen(store.id);
        counts.cancelled++;
        await notify(store.id, 'cancelled', sub.current_period_end.toISOString());
      }
      continue;
    }
    await ensureInvoice(store.id); // normally made in step 1; covers a trial shorter than the reminder window
    const moved = await transaction(async (tx) => {
      const s = await stores.setStatus(store.id, ['trialing', 'active'], { status: 'past_due', status_reason: 'payment_overdue' }, tx);
      if (s) await subscriptions.update(store.id, { past_due_since: sub.current_period_end }, tx);
      return s;
    });
    if (moved) {
      await invalidateStore(moved);
      counts.past_due++;
      await notify(store.id, 'payment_overdue', sub.current_period_end.toISOString());
    }
  }

  // 3 + 4. Overdue long enough: read-only, then suspended (data kept for the retention period).
  for (const sub of await subscriptions.pastDueBefore(new Date(now.getTime() - config.BILLING_READ_ONLY_DAYS * DAY), BATCH)) {
    const store = await stores.byId(sub.store_id);
    if (!store) continue;
    const overdueDays = (now.getTime() - sub.past_due_since!.getTime()) / DAY;
    const key = sub.past_due_since!.toISOString();
    if (overdueDays >= config.BILLING_SUSPEND_DAYS) {
      if (await moveStatus(store, ['past_due', 'read_only'], { status: 'suspended', status_reason: 'non_payment', delete_after: new Date(now.getTime() + config.DATA_RETENTION_DAYS * DAY) })) {
        counts.suspended++;
        await notify(store.id, 'suspended', key);
      }
    } else if (await moveStatus(store, ['past_due'], { status: 'read_only', status_reason: 'payment_overdue' })) {
      counts.read_only++;
      await notify(store.id, 'read_only', key);
    }
  }

  // 5. Retention over: delete the store's data. Only for stores still suspended or cancelled.
  for (const store of await stores.dueForPurge(now, 50)) {
    if (!['suspended', 'cancelled'].includes(store.status)) continue;
    await purgeStore(store.id);
    await invalidateStore(store);
    counts.purged++;
    log.warn({ store_id: store.id, subdomain: store.subdomain }, 'store data purged after retention period');
  }

  // 6. Payments the payer never came back from: ask the provider. Older than 2 days and still pending: give up.
  for (const p of await payments.pendingBetween(new Date(now.getTime() - 2 * DAY), new Date(now.getTime() - 10 * 60_000), BATCH)) {
    try {
      if (await reconcile(p)) counts.reconciled++;
    } catch (err) {
      log.warn({ err, payment_id: p.id }, 'reconcile failed; will retry next sweep');
    }
  }
  for (const p of await payments.pendingBetween(new Date(0), new Date(now.getTime() - 2 * DAY), BATCH)) {
    await payments.settle(p.id, 'failed', { failure_reason: 'EXPIRED' });
  }

  if (Object.values(counts).some(Boolean)) log.info(counts, 'billing sweep');
  return counts;
}
defineTask('billing_sweep', async () => { await runBillingSweep(); });
