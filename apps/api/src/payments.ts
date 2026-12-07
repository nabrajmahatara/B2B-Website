// Payment providers. Everything gateway-specific lives here behind one interface; callers only use start / callbackRef / check.
// Membership billing uses the platform's merchant accounts (providers()); website checkout uses each store's own (checkoutProvider()).
import { createHmac, timingSafeEqual } from 'node:crypto';
import { config, isProd } from './config.js';
import type { Payment, PaymentProviderId, Store } from './db.js';
import { AppError } from './errors.js';
import { decryptSecret } from './totp.js';

export type Redirect = { method: 'GET'; url: string } | { method: 'POST'; url: string; fields: Record<string, string> };
export type StartInput = {
  payment_id: string; amount: number; description: string;
  return_url: string; // the provider sends the payer back here (and adds its own query)
  customer: { name: string; email: string; phone: string };
};
/** What the provider says about a payment, from a server-to-server lookup. Never from the browser. */
export type CheckResult = { status: 'paid' | 'pending' | 'failed'; amount?: number; reason?: string; raw: unknown };

export interface PaymentProvider {
  id: PaymentProviderId;
  label: string;
  start(p: StartInput): Promise<{ provider_ref: string; redirect: Redirect }>;
  /** The provider reference named by a return callback. Throws if the callback carries a signature that does not verify. */
  callbackRef(query: Record<string, string>): string | null;
  check(p: PaymentLike): Promise<CheckResult>;
}
/** What check() needs: a membership Payment or a checkout order both fit. */
export type PaymentLike = Pick<Payment, 'id' | 'amount' | 'provider_ref'>;

const providerError = (what: string) => new AppError(502, 'PAYMENT_PROVIDER_ERROR', `Could not reach ${what}. Please try again in a minute.`);
async function json(url: string, init: RequestInit, what: string) {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
  } catch {
    throw providerError(what);
  }
  const body = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, body };
}

// ---------- eSewa (ePay v2) ----------
// eSewa's published sandbox values, used outside production when no merchant credentials are set.
const ESEWA_SANDBOX = { product_code: 'EPAYTEST', secret: '8gBm/:&EnhH.1/q' };
const esewaCode = () => config.ESEWA_PRODUCT_CODE ?? (isProd ? undefined : ESEWA_SANDBOX.product_code);
const esewaSecret = () => config.ESEWA_SECRET_KEY ?? (isProd ? undefined : ESEWA_SANDBOX.secret);
const rupees = (paisa: number) => (paisa / 100).toFixed(2);
export const esewaSign = (message: string, secret = esewaSecret()!) => createHmac('sha256', secret).update(message).digest('base64');
const safeEqual = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

const esewaWith = (code: string, secret: string): PaymentProvider => ({
  id: 'esewa',
  label: 'eSewa',
  async start(p) {
    const total = rupees(p.amount);
    const fields = {
      amount: total, tax_amount: '0', total_amount: total, transaction_uuid: p.payment_id, product_code: code,
      product_service_charge: '0', product_delivery_charge: '0', success_url: p.return_url, failure_url: `${p.return_url}?status=failed`,
      signed_field_names: 'total_amount,transaction_uuid,product_code',
      signature: esewaSign(`total_amount=${total},transaction_uuid=${p.payment_id},product_code=${code}`, secret),
    };
    return { provider_ref: p.payment_id, redirect: { method: 'POST', url: config.ESEWA_FORM_URL, fields } };
  },
  callbackRef(q) {
    if (!q.data) return null;
    let data: Record<string, string>;
    try {
      data = JSON.parse(Buffer.from(q.data, 'base64').toString('utf8'));
    } catch {
      throw new AppError(400, 'INVALID_CALLBACK', 'The payment response could not be read');
    }
    const names = String(data.signed_field_names ?? '').split(',').filter(Boolean);
    const expected = esewaSign(names.map((n) => `${n}=${data[n]}`).join(','), secret);
    if (!names.includes('transaction_uuid') || !safeEqual(expected, String(data.signature ?? ''))) {
      throw new AppError(400, 'INVALID_SIGNATURE', 'The payment response signature is not valid');
    }
    return String(data.transaction_uuid);
  },
  async check(p) {
    const qs = new URLSearchParams({ product_code: code, total_amount: rupees(p.amount), transaction_uuid: p.provider_ref ?? p.id });
    const res = await json(`${config.ESEWA_STATUS_URL}?${qs}`, {}, 'eSewa');
    const b = res.body as { status?: string; total_amount?: number | string } | null;
    if (!b?.status) throw providerError('eSewa');
    if (b.status === 'COMPLETE') return { status: 'paid', amount: Math.round(Number(b.total_amount) * 100), raw: b };
    if (['CANCELED', 'FULL_REFUND', 'PARTIAL_REFUND'].includes(b.status)) return { status: 'failed', reason: b.status, raw: b };
    return { status: 'pending', reason: b.status, raw: b }; // PENDING, AMBIGUOUS, NOT_FOUND (payer has not finished)
  },
});

// ---------- Khalti (KPG-2 ePayment) ----------
const khaltiStatus: Record<string, CheckResult['status']> = { Completed: 'paid', Pending: 'pending', Initiated: 'pending' };
const khaltiWith = (secretKey: string): PaymentProvider => ({
  id: 'khalti',
  label: 'Khalti',
  async start(p) {
    const res = await json(`${config.KHALTI_BASE_URL}/epayment/initiate/`, {
      method: 'POST',
      headers: { Authorization: `Key ${secretKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        return_url: p.return_url, website_url: new URL(p.return_url).origin, amount: p.amount,
        purchase_order_id: p.payment_id, purchase_order_name: p.description,
        customer_info: { name: p.customer.name, email: p.customer.email, phone: p.customer.phone || undefined },
      }),
    }, 'Khalti');
    const b = res.body as { pidx?: string; payment_url?: string } | null;
    if (!res.ok || !b?.pidx || !b.payment_url) throw providerError('Khalti');
    return { provider_ref: b.pidx, redirect: { method: 'GET', url: b.payment_url } };
  },
  // Khalti's return carries no signature; the lookup below is what proves payment.
  callbackRef: (q) => q.pidx || null,
  async check(p) {
    const res = await json(`${config.KHALTI_BASE_URL}/epayment/lookup/`, {
      method: 'POST', headers: { Authorization: `Key ${secretKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ pidx: p.provider_ref }),
    }, 'Khalti');
    const b = res.body as { status?: string; total_amount?: number } | null;
    if (!b?.status) throw providerError('Khalti');
    const status = khaltiStatus[b.status] ?? 'failed'; // Expired, User canceled, Refunded, Partially Refunded
    return { status, amount: b.total_amount, reason: status === 'failed' ? b.status : undefined, raw: b };
  },
});

// ---------- Fake (development and tests only) ----------
// Sends the payer straight back as if they had paid, so billing can be tried without gateway accounts.
const fake: PaymentProvider = {
  id: 'fake',
  label: 'Test payment (development only)',
  async start(p) {
    return { provider_ref: `fake-${p.payment_id}`, redirect: { method: 'GET', url: `${p.return_url}?ref=fake-${p.payment_id}` } };
  },
  callbackRef: (q) => q.ref || null,
  async check(p) { return { status: 'paid', amount: p.amount, raw: { fake: true } }; },
};

/** Providers that are configured right now. In production only real gateways with credentials. */
export function providers(): PaymentProvider[] {
  const list: PaymentProvider[] = [];
  if (esewaCode() && esewaSecret()) list.push(esewaWith(esewaCode()!, esewaSecret()!));
  if (config.KHALTI_SECRET_KEY) list.push(khaltiWith(config.KHALTI_SECRET_KEY));
  if (!isProd) list.push(fake);
  return list;
}
export function provider(id: string) {
  const p = providers().find((x) => x.id === id);
  if (!p) throw new AppError(400, 'PROVIDER_UNAVAILABLE', 'That payment method is not available');
  return p;
}

/**
 * A store's own gateway for website checkout, or null when the store has not set it up. Customer money goes to the
 * store's merchant account, never the platform's. Outside production, eSewa without credentials uses the sandbox.
 */
export function checkoutProvider(store: Store, id: 'esewa' | 'khalti'): PaymentProvider | null {
  const c = store.checkout;
  if (id === 'esewa') {
    if (!c?.esewa.enabled) return null;
    if (c.esewa.product_code && c.esewa.secret_enc) return esewaWith(c.esewa.product_code, decryptSecret(c.esewa.secret_enc));
    return isProd ? null : esewaWith(ESEWA_SANDBOX.product_code, ESEWA_SANDBOX.secret);
  }
  return c?.khalti.enabled && c.khalti.secret_enc ? khaltiWith(decryptSecret(c.khalti.secret_enc)) : null;
}
