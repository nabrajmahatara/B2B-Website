// Website checkout payments. eSewa and Khalti go to the store's own merchant account and are confirmed server-to-server
// before an order counts as paid (never on the browser's word); bank transfers are confirmed by staff. Unpaid orders
// hold stock in 'pending_payment' until they are paid or expire. Cash-on-delivery orders start at 'new' and never expire.
import { CHECKOUT_METHODS, type CheckoutMethod } from '@platform/shared';
import { config } from './config.js';
import { repos, stores, type Order, type Store } from './db.js';
import { AppError } from './errors.js';
import { defineTask, schedule } from './jobs.js';
import { log } from './log.js';
import { checkoutProvider, type CheckResult, type Redirect } from './payments.js';
import { setOrderStatus } from './routes/orders.js';

export const isOnline = (m: string): m is 'esewa' | 'khalti' => m === 'esewa' || m === 'khalti';

/** What a visitor may choose at checkout. Bank details are public on purpose: customers need them to pay. */
export function checkoutOptions(store: Store) {
  const c = store.checkout;
  const offered: Record<CheckoutMethod, boolean> = {
    cod: c?.cod ?? true,
    esewa: !!checkoutProvider(store, 'esewa'),
    khalti: !!checkoutProvider(store, 'khalti'),
    bank_transfer: !!c?.bank.enabled,
  };
  const b = c?.bank;
  const methods = CHECKOUT_METHODS.filter((m) => offered[m]);
  const qrs = { esewa: c?.esewa.qr, khalti: c?.khalti.qr, bank_transfer: b?.qr };
  return {
    methods,
    bank: b?.enabled ? { bank_name: b.bank_name, account_name: b.account_name, account_number: b.account_number, note: b.note } : null,
    // Scan-to-pay images for the methods on offer. eSewa/Khalti QR payments are confirmed by staff, like bank transfers.
    qr: Object.fromEntries(methods.flatMap((m) => (m !== 'cod' && qrs[m] ? [[m, qrs[m]]] : []))) as Partial<Record<CheckoutMethod, string>>,
  };
}

/** Sends the customer to the gateway for a pending order. Each attempt gets its own reference; the latest one counts. */
export async function startPayment(store: Store, order: Order, returnUrl: string): Promise<Redirect> {
  const provider = isOnline(order.payment_method) ? checkoutProvider(store, order.payment_method) : null;
  if (!provider) throw new AppError(400, 'PROVIDER_UNAVAILABLE', 'This payment method is not available at this store right now');
  if (order.status !== 'pending_payment') throw new AppError(409, 'INVALID_STATUS', 'This order is not waiting for payment');
  // shortcut: an older attempt completed after a newer one started is not seen; staff can still mark the order paid.
  const attempt = `${order.id}-${Date.now().toString(36)}`;
  const { provider_ref, redirect } = await provider.start({
    payment_id: attempt, amount: order.total, description: `${store.name} order #${order.number}`, return_url: returnUrl,
    customer: { name: order.contact?.name ?? '', email: order.contact?.email ?? '', phone: order.contact?.phone ?? '' },
  });
  if (!(await repos(store.id).orders.setPaymentRef(order.id, provider_ref))) throw new AppError(409, 'INVALID_STATUS', 'This order is not waiting for payment');
  return redirect;
}

/**
 * Asks the store's gateway whether a pending order was paid, and marks it paid if so. `query` is the gateway's return
 * callback: it must name this order's latest payment, and eSewa's signature must verify. Safe to call twice.
 */
export async function confirmPayment(store: Store, order: Order, query?: Record<string, string>): Promise<CheckResult['status'] | 'not_online'> {
  if (order.status !== 'pending_payment') return order.status === 'cancelled' ? 'failed' : 'paid';
  const provider = isOnline(order.payment_method) ? checkoutProvider(store, order.payment_method) : null;
  if (!provider || !order.payment_ref) return 'not_online';
  if (query) {
    const ref = provider.callbackRef(query);
    if (ref && ref !== order.payment_ref) throw new AppError(400, 'PAYMENT_MISMATCH', 'This payment response is for a different payment');
  }
  const result = await provider.check({ id: order.id, amount: order.total, provider_ref: order.payment_ref });
  if (result.status !== 'paid') return result.status;
  if (result.amount !== order.total) {
    // Paid, but not this amount: leave it for staff to sort out rather than confirm or cancel automatically.
    log.warn({ store_id: store.id, order_id: order.id, expected: order.total, got: result.amount }, 'checkout payment amount mismatch');
    return 'failed';
  }
  try {
    await setOrderStatus(repos(store.id), order.id, 'paid', `system:${order.payment_method}`);
  } catch (e) {
    if (!(e instanceof AppError && e.code === 'INVALID_TRANSITION')) throw e; // a parallel confirm (or staff) got there first
  }
  return 'paid';
}

/** Unpaid orders give their stock back after a while: online payments quickly, bank transfers after a couple of days. */
export function scheduleExpiry(storeId: string, order: Order) {
  const ms = order.payment_method === 'bank_transfer' || order.qr_payment ? config.BANK_TRANSFER_EXPIRY_HOURS * 3600_000 : config.ORDER_EXPIRY_MINUTES * 60_000;
  return schedule('order_expiry', { store_id: storeId, id: order.id }, ms);
}

/**
 * Cancels an unpaid order and releases its stock. Only 'pending_payment' orders expire, so cash-on-delivery orders
 * (which start at 'new') never do. Before cancelling an online order it asks the gateway once more, so a payment
 * whose return callback was lost is confirmed, not cancelled. If the gateway can't be reached it throws, and the job retries.
 */
export async function expireOrder(storeId: string, orderId: string) {
  const r = repos(storeId);
  const order = await r.orders.findById(orderId);
  if (order?.status !== 'pending_payment') return false;
  const store = await stores.byId(storeId);
  if (store && (await confirmPayment(store, order)) === 'paid') return false;
  try {
    await setOrderStatus(r, orderId, 'cancelled', 'system:expiry');
    return true;
  } catch (e) {
    if (e instanceof AppError && e.code === 'INVALID_TRANSITION') return false; // staff moved it at the same moment
    throw e;
  }
}
defineTask('order_expiry', (d) => expireOrder(d.store_id!, d.id).then(() => {}));
