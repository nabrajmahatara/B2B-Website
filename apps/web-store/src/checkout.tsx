// Cart, checkout and the page the payment gateway sends customers back to.
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useParams } from 'react-router';
import { formatMoney, type CheckoutMethod, type OrderType } from '@platform/shared';
import { useAccount } from './account';
import { api, ApiError } from './api';
import { button, goToGateway, lineKey, Stepper, useStore, wrap, type BankDetails, type Redirect, type T } from './shop';

type PublicOrder = {
  id: string; number: number; total: number; discount: number; discount_code: string; status: string; payment_method: CheckoutMethod; order_type: OrderType; table: string;
  bank: BankDetails | null; qr: string | null; qr_payment: boolean; items: { name: string; quantity: number; unit_price: number; line_total: number; note: string }[];
};
const payLabel = (t: T, m: CheckoutMethod, type: OrderType) => (m === 'cod' && type !== 'delivery' ? t.pay_cod_takeaway : t[`pay_${m}`]);
const choice = (on: boolean) => `flex cursor-pointer items-center gap-3 rounded-t border px-4 py-3 text-[15px] ${on ? 'border-t-accent ring-1 ring-t-accent' : 'border-t-border'}`;

export function CartPage() {
  const { t, store, cart } = useStore();
  const account = useAccount().data;
  const offer = account?.birthday?.offer;
  const [form, setForm] = useState({ name: account?.customer.name ?? '', phone: '', email: account?.customer.email ?? '', address: '', notes: '', table: '', bank_reference: '' });
  const [useCode, setUseCode] = useState(true);
  // The account may load after the page: fill in what the customer has not typed yet.
  useEffect(() => { if (account) setForm((f) => ({ ...f, name: f.name || account.customer.name, email: f.email || account.customer.email })); }, [account?.customer.email]); // eslint-disable-line react-hooks/exhaustive-deps
  const [orderType, setOrderType] = useState<OrderType>(store.order_types[0]);
  const [method, setMethod] = useState<CheckoutMethod>(store.checkout.methods[0]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [placed, setPlaced] = useState<PublicOrder | null>(null);
  const [key, setKey] = useState(() => crypto.randomUUID()); // a double-click or retry places one order
  const subtotal = cart.lines.reduce((n, l) => n + l.price * l.quantity, 0);
  const discount = offer && useCode ? Math.round(subtotal * offer.percent / 100) : 0; // same rounding as the API
  const total = subtotal - discount;
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  async function submit(e: FormEvent, paidByQr = false) {
    e.preventDefault();
    setBusy(true); setError(''); setErrors({});
    try {
      const { notes, table, bank_reference, ...customer } = form;
      const order = await api<PublicOrder & { redirect?: Redirect }>('/storefront/orders', {
        method: 'POST', headers: { 'Idempotency-Key': key },
        body: JSON.stringify({
          items: cart.lines.map((l) => ({ variant_id: l.variant_id, quantity: l.quantity, note: l.note ?? '' })),
          customer: { ...customer, address: orderType === 'delivery' ? customer.address : '' }, notes, order_type: orderType, table, payment_method: method, bank_reference, paid_by_qr: paidByQr,
          discount_code: discount ? offer!.code : '',
        }),
      });
      cart.clear(); setKey(crypto.randomUUID());
      if (order.redirect) { goToGateway(order.redirect); return; } // stays "busy" while the browser leaves
      setPlaced(order);
      scrollTo(0, 0);
    } catch (err) {
      if (err instanceof ApiError && err.fields) {
        setErrors(Object.fromEntries(Object.entries(err.fields).map(([k, m]) => [k.replace('customer.', ''), m])));
        setError(t.checkFields);
      } else setError(err instanceof ApiError ? err.message : t.error);
    }
    setBusy(false);
  }

  if (placed) return <Placed order={placed} />;
  if (!cart.lines.length) return (
    <div className={`${wrap} pt-12`}>
      <h1 className="font-t-heading text-4xl font-bold">{t.cart}</h1>
      <p className="mt-4 text-lg text-t-soft">{t.emptyCart}</p>
      <Link to={store.layout === 'menu' ? '/' : '/products'} className={`${button} mt-6`}>{t.continueShopping}</Link>
    </div>
  );

  const field = (k: keyof typeof form, label: string, type = 'text', autoComplete?: string, hint?: string) => (
    <label className="block text-sm">
      <span className="font-medium">{label}</span>
      {k === 'address' || k === 'notes'
        ? <textarea rows={2} value={form[k]} onChange={set(k)} aria-invalid={!!errors[k]} autoComplete={autoComplete} className="mt-1 w-full rounded-t border border-t-border bg-t-card px-3 py-2 text-t-text" />
        : <input type={type} value={form[k]} onChange={set(k)} aria-invalid={!!errors[k]} autoComplete={autoComplete} className="mt-1 h-11 w-full rounded-t border border-t-border bg-t-card px-3 text-t-text" />}
      {hint && !errors[k] && <span className="mt-1 block text-xs text-t-soft">{hint}</span>}
      {errors[k] && <span className="mt-1 block text-xs text-red-700">{errors[k]}</span>}
    </label>
  );
  const online = method === 'esewa' || method === 'khalti';
  const qr = store.checkout.qr?.[method];
  return (
    <div className={`${wrap} pt-10`}>
      <h1 className="font-t-heading text-4xl font-bold">{t.cart}</h1>
      <div className="mt-8 grid gap-10 lg:grid-cols-[minmax(0,1fr)_420px]">
        <ul className="h-fit divide-y divide-t-border border-y border-t-border">
          {cart.lines.map((l) => (
            <li key={lineKey(l)} className="flex items-center gap-4 py-4">
              {l.image && <div className="size-16 shrink-0 overflow-hidden rounded-t bg-t-card"><img src={l.image} alt="" className="size-full object-cover" /></div>}
              <div className="min-w-0 flex-1">
                {store.layout === 'menu' ? <p className="font-medium">{l.name}</p> : <Link to={`/products/${l.product_id}`} className="font-medium hover:underline">{l.name}</Link>}
                {l.option && <p className="text-sm text-t-soft">{l.option}</p>}
                {l.note && <p className="text-sm italic">“{l.note}”</p>}
                <p className="text-sm tabular-nums">{formatMoney(l.price, store.currency)}</p>
              </div>
              <Stepper size="sm" value={l.quantity} onChange={(n) => cart.setQty(lineKey(l), n)} label={`${l.name}: ${t.quantity}`} />
            </li>
          ))}
          {!!discount && <li className="flex justify-between py-3"><span>{t.discount} ({offer!.code})</span><span className="tabular-nums">−{formatMoney(discount, store.currency)}</span></li>}
          <li className="flex justify-between py-4 text-lg font-semibold"><span>{t.total}</span><span className="tabular-nums">{formatMoney(total, store.currency)}</span></li>
        </ul>
        <form onSubmit={submit} className="h-fit space-y-5 rounded-t bg-t-card p-6 ring-1 ring-t-border ring-inset" noValidate>
          {error && <p role="alert" className="rounded-t border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
          {store.order_types.length > 1 && (
            <fieldset>
              <legend className="mb-2 font-t-heading text-lg font-bold">{t.howGet}</legend>
              <div className="flex flex-wrap gap-2">
                {store.order_types.map((o) => (
                  <label key={o} className={`${choice(o === orderType)} min-w-32 flex-1`}><input type="radio" name="order_type" className="accent-[var(--t-accent)]" checked={o === orderType} onChange={() => setOrderType(o)} />{t[o]}</label>
                ))}
              </div>
            </fieldset>
          )}
          <fieldset className="space-y-4">
            <legend className="mb-2 font-t-heading text-lg font-bold">{t.yourDetails}</legend>
            {field('name', t.name, 'text', 'name')}
            {field('phone', t.phone, 'tel', 'tel')}
            {field('email', t.emailOptional, 'email', 'email')}
            {orderType === 'delivery' && field('address', t.deliveryAddress, 'text', 'street-address')}
            {orderType === 'dine_in' && field('table', t.table, 'text', 'off')}
            {field('notes', t.notes)}
          </fieldset>
          <fieldset>
            <legend className="mb-2 font-t-heading text-lg font-bold">{t.howPay}</legend>
            <div className="space-y-2">
              {store.checkout.methods.map((m) => (
                <label key={m} className={choice(m === method)}><input type="radio" name="payment" className="accent-[var(--t-accent)]" checked={m === method} onChange={() => setMethod(m)} />{payLabel(t, m, orderType)}</label>
              ))}
            </div>
            {method === 'bank_transfer' && store.checkout.bank && (
              <div className="mt-4 space-y-3">
                {qr && <QrBox src={qr} caption={t.scanToPay} />}
                <Bank bank={store.checkout.bank} />
                {field('bank_reference', t.bankRef, 'text', 'off', t.bankRefHint)}
              </div>
            )}
            {online && qr && (
              <div className="mt-4 space-y-3">
                <QrBox src={qr} caption={t.scanOrButton} />
                {field('bank_reference', t.qrRef, 'text', 'off', t.qrRefHint)}
              </div>
            )}
          </fieldset>
          {offer && (
            <label className="flex items-center gap-3 rounded-t border border-dashed border-t-accent px-4 py-3 text-[15px]">
              <input type="checkbox" className="size-4 accent-[var(--t-accent)]" checked={useCode} onChange={(e) => setUseCode(e.target.checked)} />
              <span>{t.birthdayCode} <span className="font-semibold">{offer.code}</span>, {offer.percent}%. {t.applyCode}</span>
            </label>
          )}
          <button type="submit" disabled={busy} className={`${button} w-full`}>
            {busy ? t.placing : online ? `${t.payWithOnline} ${formatMoney(total, store.currency)} (${t[`pay_${method}`]})` : `${t.placeOrder}, ${formatMoney(total, store.currency)}`}
          </button>
          {online && qr && (
            // Alongside the gateway button, not instead of it: for customers who already paid by scanning.
            <button type="button" disabled={busy} onClick={(e) => submit(e, true)} className="h-12 w-full rounded-t border border-t-text font-semibold disabled:opacity-60">{t.paidByQr}</button>
          )}
        </form>
      </div>
    </div>
  );
}

/** The store's scan-to-pay QR. */
function QrBox({ src, caption }: { src: string; caption: string }) {
  const { t } = useStore();
  return (
    <div className="flex items-center gap-4 rounded-t border border-t-border p-4 text-sm">
      <img src={src} alt={t.qrCode} className="size-36 shrink-0 rounded-t bg-white object-contain p-1 ring-1 ring-t-border" />
      <p className="font-medium">{caption}</p>
    </div>
  );
}

/** Copies the account number: typing a long number from a screen is error-prone. */
function CopyButton({ text }: { text: string }) {
  const { t } = useStore();
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="ml-2 text-xs font-medium underline underline-offset-2"
      onClick={() => navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 2000); })}>
      <span aria-live="polite">{done ? t.copied : t.copy}</span>
    </button>
  );
}

function Bank({ bank }: { bank: BankDetails }) {
  const { t } = useStore();
  return (
    <div className="rounded-t border border-t-border p-4 text-sm">
      <p className="mb-2 font-semibold">{t.bankDetails}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt className="text-t-soft">{t.bankName}</dt><dd>{bank.bank_name}</dd>
        <dt className="text-t-soft">{t.accountName}</dt><dd>{bank.account_name}</dd>
        <dt className="text-t-soft">{t.accountNumber}</dt><dd className="font-semibold tabular-nums">{bank.account_number}<CopyButton text={bank.account_number} /></dd>
      </dl>
      <p className="mt-2 text-t-soft">{bank.note || t.useOrderNumber}</p>
    </div>
  );
}

/** Order summary card used after checkout and on the payment return page. */
function Summary({ order, children }: { order: PublicOrder; children?: ReactNode }) {
  const { t, store } = useStore();
  return (
    <>
      <dl className="mx-auto mt-6 grid max-w-xs grid-cols-2 border-y border-t-border py-4 text-left">
        <dt className="text-t-soft">{t.orderNumber}</dt><dd className="text-right font-semibold tabular-nums">#{order.number}</dd>
        {!!order.discount && <><dt className="text-t-soft">{t.discount}</dt><dd className="text-right tabular-nums">−{formatMoney(order.discount, store.currency)}</dd></>}
        <dt className="text-t-soft">{t.total}</dt><dd className="text-right font-semibold tabular-nums">{formatMoney(order.total, store.currency)}</dd>
        {order.order_type !== 'delivery' && <><dt className="text-t-soft">{t[order.order_type]}</dt><dd className="text-right">{order.table && `${t.table} ${order.table}`}</dd></>}
      </dl>
      {children}
    </>
  );
}

function Placed({ order }: { order: PublicOrder }) {
  const { t, store } = useStore();
  const next = order.order_type === 'takeaway' ? t.readyTakeaway : order.order_type === 'dine_in' ? t.readyDineIn : t.weWillCall;
  return (
    <div className={`${wrap} max-w-xl pt-16 text-center`}>
      <h1 className="font-t-heading text-3xl font-bold">{order.status !== 'pending_payment' ? t.thanks : order.qr_payment ? t.awaitingQr : t.awaitingBank}</h1>
      <Summary order={order} />
      {order.qr && <div className="mt-6 text-left"><QrBox src={order.qr} caption={order.bank ? t.scanToPay : t.qrWait} /></div>}
      {order.bank ? <div className="mt-6 text-left"><Bank bank={order.bank} /><p className="mt-3 text-sm text-t-soft">{t.bankWait}</p></div>
        : order.qr_payment ? null
        : <p className="mt-4 text-t-soft">{next}{order.payment_method === 'cod' && order.order_type === 'delivery' ? ` ${t.cod}` : ''}</p>}
      <Link to={store.layout === 'menu' ? '/' : '/products'} className={`${button} mt-8`}>{t.continueShopping}</Link>
    </div>
  );
}

/** eSewa/Khalti send the customer here. The API confirms with the gateway itself; this page only shows the result. */
export function PaymentReturn() {
  const { id } = useParams();
  const { t, store } = useStore();
  const verify = useQuery({
    queryKey: ['verify', id],
    queryFn: () => api<{ payment: string; order: PublicOrder }>(`/storefront/orders/${id}/verify`, { method: 'POST', body: JSON.stringify({ query: Object.fromEntries(new URLSearchParams(location.search)) }) }),
    retry: false, staleTime: Infinity,
  });
  const retry = useMutation({ mutationFn: () => api<{ redirect: Redirect }>(`/storefront/orders/${id}/pay`, { method: 'POST' }), onSuccess: (r) => goToGateway(r.redirect) });
  // Once confirmed, drop the gateway's query from the address bar so a reload doesn't resend it.
  useEffect(() => { if (verify.data?.payment === 'paid') history.replaceState(null, '', location.pathname); }, [verify.data?.payment]);

  const page = (title: string, body: ReactNode) => <div className={`${wrap} max-w-xl pt-16 text-center`}><h1 className="font-t-heading text-3xl font-bold">{title}</h1>{body}</div>;
  if (verify.isPending) return page(t.checking, null);
  if (verify.isError) return page(t.error, <p className="mt-4 text-t-soft">{verify.error instanceof ApiError ? verify.error.message : ''}</p>);
  const { payment, order } = verify.data;
  const back = <Link to={store.layout === 'menu' ? '/' : '/products'} className={`${button} mt-8`}>{t.continueShopping}</Link>;
  if (order.status === 'cancelled') return page(t.orderCancelled, back);
  if (payment === 'paid' || order.status !== 'pending_payment') return page(t.paidThanks, <><Summary order={order} /><p className="mt-4 text-t-soft">{order.order_type === 'takeaway' ? t.readyTakeaway : order.order_type === 'dine_in' ? t.readyDineIn : t.weWillCall}</p>{back}</>);
  const failed = payment === 'failed' || new URLSearchParams(location.search).get('status')?.toLowerCase().includes('fail') || location.search.includes('canceled');
  return page(failed ? t.paymentFailed : t.paymentPending, (
    <>
      <Summary order={order} />
      <p className="mt-4 text-t-soft">{failed ? t.paymentFailedHint : t.paymentPendingHint}</p>
      {retry.isError && <p role="alert" className="mt-4 text-sm text-red-700">{retry.error instanceof ApiError ? retry.error.message : t.error}</p>}
      <div className="mt-8 flex flex-wrap justify-center gap-4">
        <button type="button" disabled={retry.isPending} onClick={() => retry.mutate()} className={button}>{t.tryAgain}</button>
        {!failed && <button type="button" onClick={() => verify.refetch()} className="text-[15px] font-medium underline underline-offset-4">{t.checkAgain}</button>}
      </div>
    </>
  ));
}
