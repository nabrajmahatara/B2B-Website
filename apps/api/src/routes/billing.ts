import { audit, diff } from '../audit.js';
import { Router } from 'express';
import { z } from 'zod';
import { BILLING_INTERVALS } from '@platform/shared';
import { limit, requireRole } from '../auth.js';
import { applyCheck, changePlan, ensureInvoice, planFor, taxDetails, usage } from '../billing.js';
import { config } from '../config.js';
import { invoices, payments, plans, stores, subscriptions } from '../db.js';
import { AppError, notFound, parse } from '../errors.js';
import { provider, providers } from '../payments.js';

const DAY = 864e5;
export const publicPlan = (p: Awaited<ReturnType<typeof plans.all>>[number]) => ({
  id: p.id, code: p.code, name: p.name, description: p.description, monthly_price: p.monthly_price, annual_price: p.annual_price, limits: p.limits, features: p.features,
});

/** Billing is for the owner only (managers and staff never see the store's membership or payments). */
export const billingRouter = Router();
billingRouter.use(requireRole('owner'));

async function summary(storeId: string) {
  const [store, { sub, plan }, used, all, invs, pays] = await Promise.all([
    stores.byId(storeId), planFor(storeId), usage(storeId), plans.all(true), invoices.forStore(storeId, 24), payments.forStore(storeId, 24),
  ]);
  const overdue = sub.past_due_since?.getTime();
  return {
    status: store!.status, suspended_by_admin: store!.suspended_by_admin, trial_ends_at: store!.trial_ends_at,
    plan: publicPlan(plan), interval: sub.interval, current_period_end: sub.current_period_end, cancel_at_period_end: sub.cancel_at_period_end,
    past_due_since: sub.past_due_since ?? null,
    read_only_on: overdue ? new Date(overdue + config.BILLING_READ_ONLY_DAYS * DAY) : null,
    suspend_on: overdue ? new Date(overdue + config.BILLING_SUSPEND_DAYS * DAY) : null,
    delete_after: store!.delete_after ?? null,
    usage: used, plans: all.map(publicPlan),
    open_invoice: invs.find((i) => i.status === 'open') ?? null,
    invoices: invs, payments: pays,
    providers: providers().map((p) => ({ id: p.id, label: p.label })),
    details: { legal_name: store!.billing?.legal_name ?? '', pan: store!.billing?.pan ?? '', address: store!.billing?.address ?? '' },
  };
}

billingRouter.get('/', async (req, res) => {
  res.json(await summary(req.store!.id));
});

billingRouter.get('/invoices/:id', async (req, res) => {
  const inv = await invoices.byId(req.store!.id, String(req.params.id));
  if (!inv) throw notFound('Invoice');
  res.json({ ...inv, store: { name: req.store!.name, subdomain: req.store!.subdomain, contact: req.store!.contact }, platform: config.PLATFORM_NAME });
});

const detailsSchema = z.object({
  legal_name: z.string().trim().max(160),
  pan: z.union([z.literal(''), z.string().trim().regex(/^\d{9}$/, 'A PAN is 9 digits')]),
  address: z.string().trim().max(300),
});

/** Who membership invoices are made out to. A PAN lets the business claim the VAT. */
billingRouter.put('/details', async (req, res) => {
  const billing = parse(detailsSchema, req.body);
  const before = await stores.byId(req.store!.id);
  const store = await stores.setBilling(req.store!.id, billing);
  await invoices.setBuyerOnOpen(store.id, taxDetails(store, 0).buyer);
  const changes = diff(before!.billing ?? { legal_name: '', pan: '', address: '' }, billing, ['legal_name', 'pan', 'address']);
  if (changes) await audit(req, 'billing.details_changed', `Changed invoice details (${Object.keys(changes).join(', ')})`, { target_type: 'store', target_id: store.id, changes });
  res.json(await summary(req.store!.id));
});

/** Starts paying the open invoice (made now if needed). The response tells the browser where to send the payer. */
billingRouter.post('/pay', async (req, res) => {
  const { provider: providerId } = parse(z.object({ provider: z.string() }), req.body);
  const p = provider(providerId);
  const storeId = req.store!.id;
  await limit(`billing:pay:${storeId}`, 20, 3600);
  const invoice = (await invoices.openForStore(storeId))[0] ?? (await ensureInvoice(storeId))?.invoice;
  if (!invoice) throw new AppError(409, 'NOTHING_TO_PAY', 'Your plan is set to end. Resume it first to pay for the next period.');
  const payment = await payments.insert({ store_id: storeId, invoice_id: invoice.id, provider: p.id, amount: invoice.amount });
  try {
    const started = await p.start({
      payment_id: payment.id, amount: invoice.amount, description: `${config.PLATFORM_NAME} ${invoice.plan_name} (${invoice.interval}) #${invoice.number}`,
      return_url: `${req.protocol}://${req.get('host')}/admin/billing/return/${p.id}/${payment.id}`,
      customer: { name: req.user!.name, email: req.user!.email, phone: req.store!.contact.phone },
    });
    await payments.setRef(payment.id, started.provider_ref);
    req.log.info({ store_id: storeId, payment_id: payment.id, provider: p.id, amount: invoice.amount }, 'membership payment started');
    res.json({ payment_id: payment.id, redirect: started.redirect });
  } catch (e) {
    await payments.settle(payment.id, 'failed', { failure_reason: 'START_FAILED' });
    throw e;
  }
});

/**
 * The payer is back from the provider. The callback only says which payment it was (and, for eSewa, carries a
 * signature we verify); whether it was paid comes from a server-to-server lookup.
 */
billingRouter.post('/payments/:id/verify', async (req, res) => {
  const { query } = parse(z.object({ query: z.record(z.string(), z.string().max(4000)).default({}) }), req.body);
  const storeId = req.store!.id;
  const payment = await payments.byId(storeId, String(req.params.id));
  if (!payment) throw notFound('Payment');
  if (payment.status === 'pending') {
    const p = provider(payment.provider);
    const ref = p.callbackRef(query);
    if (ref && ref !== payment.provider_ref) throw new AppError(400, 'CALLBACK_MISMATCH', 'This payment response belongs to a different payment');
    let result = await p.check(payment);
    // The payer pressed cancel at the provider, which has no record of a payment: close it rather than leave it pending.
    if (result.status === 'pending' && query.status === 'failed') result = { ...result, status: 'failed', reason: 'CANCELLED_BY_PAYER' };
    await applyCheck(payment, result);
  }
  res.json({ payment: await payments.byId(storeId, payment.id), billing: await summary(storeId) });
});

billingRouter.post('/plan', async (req, res) => {
  const { plan_id, interval } = parse(z.object({ plan_id: z.string().min(1), interval: z.enum(BILLING_INTERVALS) }), req.body);
  await changePlan(req.store!.id, plan_id, interval);
  const plan = await plans.byId(plan_id);
  await audit(req, 'billing.plan_changed', `Changed the plan to ${plan?.name ?? plan_id}, ${interval === 'annual' ? 'yearly' : 'monthly'}`, { target_type: 'subscription', target_id: req.store!.id });
  res.json(await summary(req.store!.id));
});

billingRouter.post('/cancel', async (req, res) => {
  await subscriptions.update(req.store!.id, { cancel_at_period_end: true });
  await invoices.voidOpen(req.store!.id);
  await audit(req, 'billing.cancelled', 'Cancelled the membership at the end of the paid period');
  res.json(await summary(req.store!.id));
});

billingRouter.post('/resume', async (req, res) => {
  await subscriptions.update(req.store!.id, { cancel_at_period_end: false });
  await audit(req, 'billing.resumed', 'Kept the membership going');
  res.json(await summary(req.store!.id));
});
