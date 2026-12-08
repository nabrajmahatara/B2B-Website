import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { formatMoney, ORDER_STATUSES, ORDER_TRANSITIONS, PAYMENT_METHODS, type OrderStatus } from '@platform/shared';
import { Alert, Badge, Button, Card, Field, Input, Select } from '@platform/ui';
import { api, ApiError, send } from './api';
import { can, PageTitle, useAuth } from './main';

export type FoundVariant = { id: string; product_id: string; product_name: string; sku: string; barcode?: string; size?: string; color?: string; selling_price: number; cost_price?: number; quantity: number };
type OrderItem = { id: string; name: string; sku: string; quantity: number; unit_price: number; line_total: number; note?: string };
type Customer = { id: string; name: string; phone?: string; email?: string };
type Order = {
  id: string; number: number; channel: 'web' | 'pos'; status: OrderStatus; total: number; discount?: number; discount_code?: string; payment_method: string; notes: string; created_at: string;
  contact?: { name?: string; phone?: string; email?: string; address?: string }; customer?: Customer | null; customer_id?: string;
  items?: OrderItem[]; history?: { status: string; at: string }[];
  order_type?: 'delivery' | 'takeaway' | 'dine_in'; table?: string; bank_reference?: string; qr_payment?: boolean;
};

export const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : e ? 'Could not reach the server' : '');
export const optionLabel = (v: { size?: string; color?: string }) => [v.size, v.color].filter(Boolean).join(' / ');
const STATUS_TONE: Record<OrderStatus, 'neutral' | 'green' | 'amber' | 'red'> = { pending_payment: 'neutral', new: 'amber', paid: 'green', packed: 'neutral', delivered: 'green', cancelled: 'red', refunded: 'red' };
export const statusLabel = (s: string) => (s === 'pending_payment' ? 'awaiting payment' : s);

/** Whether the money is in, from the order's status and history (cash on delivery is only paid once staff mark it). */
export function paymentStatus(o: Pick<Order, 'status' | 'history' | 'payment_method' | 'order_type'>) {
  const wasPaid = o.status === 'paid' || !!o.history?.some((h) => h.status === 'paid');
  if (o.status === 'refunded') return 'Refunded';
  if (o.status === 'pending_payment') return 'Awaiting payment';
  if (wasPaid) return 'Paid';
  if (o.status === 'cancelled') return 'Not paid (cancelled)';
  if (o.payment_method !== 'cod') return 'Not marked paid';
  return o.order_type && o.order_type !== 'delivery' ? 'Not paid yet: take payment at the counter, then mark it paid' : 'Not paid yet: collect cash on delivery, then mark it paid';
}
export const StatusBadge = ({ status }: { status: string }) => <Badge tone={STATUS_TONE[status as OrderStatus] ?? 'neutral'}>{statusLabel(status)}</Badge>;
const ORDER_TYPE_LABEL = { delivery: 'Delivery', takeaway: 'Takeaway', dine_in: 'Dine-in' } as const;
const payLabel = (m: string) => ({ cash: 'Cash', card: 'Card', esewa: 'eSewa', khalti: 'Khalti', bank_transfer: 'Bank transfer', cod: 'Cash on delivery' })[m] ?? m;

/** Scan a barcode/SKU (Enter) or type to search by name; calls onPick with the variant. */
export function VariantSearch({ onPick, autoFocus, label = 'Scan barcode or search products' }: { onPick: (v: FoundVariant) => void; autoFocus?: boolean; label?: string }) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [error, setError] = useState('');
  useEffect(() => { const t = setTimeout(() => setDebounced(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  const results = useQuery({
    queryKey: ['variant-search', debounced], enabled: debounced.length >= 2,
    queryFn: () => api<{ items: FoundVariant[] }>(`/variants/search?q=${encodeURIComponent(debounced)}`),
  });
  const pick = (v: FoundVariant) => { onPick(v); setQ(''); setDebounced(''); setError(''); };
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!q.trim()) return;
    try { pick(await api<FoundVariant>(`/variants/lookup?code=${encodeURIComponent(q.trim())}`)); }
    catch { setError(results.data?.items.length ? 'No exact barcode/SKU match. Pick from the list.' : `Nothing found for "${q.trim()}"`); }
  }
  return (
    <form onSubmit={submit} className="relative">
      <Field label={label} error={error}>
        {(id, d) => <Input id={id} aria-describedby={d} autoFocus={autoFocus} autoComplete="off" value={q} onChange={(e) => { setQ(e.target.value); setError(''); }} placeholder="Barcode, SKU or name" />}
      </Field>
      {debounced.length >= 2 && !!results.data?.items.length && (
        <ul className="absolute z-10 mt-1 max-h-72 w-full overflow-auto rounded-md border border-line bg-white shadow-lg">
          {results.data.items.map((v) => (
            <li key={v.id}>
              <button type="button" onClick={() => pick(v)} className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm hover:bg-paper">
                <span className="min-w-0"><span className="font-medium">{v.product_name}</span>{optionLabel(v) && <span className="text-ink/60">, {optionLabel(v)}</span>}<span className="block text-xs text-ink/50">{v.sku}</span></span>
                <span className="shrink-0 text-right text-xs"><span className="block tabular-nums">{formatMoney(v.selling_price)}</span><span className={v.quantity > 0 ? 'text-ink/60' : 'text-red-700'}>{v.quantity} in stock</span></span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}

// ---------- POS ----------
type CartLine = { variant: FoundVariant; quantity: number };

export function Pos() {
  const { store } = useAuth();
  const qc = useQueryClient();
  const [cart, setCart] = useState<CartLine[]>([]);
  const [payment, setPayment] = useState<string>('cash');
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [notice, setNotice] = useState('');
  const [saleKey, setSaleKey] = useState(() => crypto.randomUUID()); // one key per sale: a double click can't charge twice
  const [receipt, setReceipt] = useState<Order | null>(null);
  const total = cart.reduce((n, l) => n + l.quantity * l.variant.selling_price, 0);

  const add = (v: FoundVariant) => {
    setNotice('');
    setCart((c) => {
      const line = c.find((l) => l.variant.id === v.id);
      const next = (line?.quantity ?? 0) + 1;
      if (next > v.quantity) { setNotice(`Only ${v.quantity} of ${v.product_name} in stock`); return c; }
      return line ? c.map((l) => (l === line ? { ...l, quantity: next } : l)) : [...c, { variant: v, quantity: 1 }];
    });
  };
  const setQty = (id: string, n: number) => setCart((c) => c.map((l) => (l.variant.id === id ? { ...l, quantity: Math.max(1, Math.min(n, l.variant.quantity)) } : l)));

  const sell = useMutation({
    mutationFn: () => send<Order>('POST', '/orders', {
      items: cart.map((l) => ({ variant_id: l.variant.id, quantity: l.quantity })), payment_method: payment, customer_id: customer?.id,
    }, { 'Idempotency-Key': saleKey }),
    onSuccess: (o) => {
      setReceipt(o); setCart([]); setCustomer(null); setSaleKey(crypto.randomUUID());
      qc.invalidateQueries({ queryKey: ['orders'] }); qc.invalidateQueries({ queryKey: ['products'] });
    },
  });

  if (receipt) return <Receipt order={receipt} storeName={store.name} onNew={() => setReceipt(null)} />;

  return (
    <>
      <PageTitle title="Sell" />
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Card className="p-4">
          <VariantSearch onPick={add} autoFocus />
          {notice && <div className="mt-3"><Alert tone="amber">{notice}</Alert></div>}
          {cart.length === 0 ? <p className="py-10 text-center text-sm text-ink/60">Scan an item to start a sale.</p> : (
            <table className="mt-4 w-full text-sm">
              <caption className="sr-only">Items in this sale</caption>
              <thead className="text-left text-xs text-ink/60"><tr><th className="py-1 font-medium">Item</th><th className="font-medium">Qty</th><th className="text-right font-medium">Amount</th><th><span className="sr-only">Remove</span></th></tr></thead>
              <tbody>
                {cart.map((l) => (
                  <tr key={l.variant.id} className="border-t border-line">
                    <td className="py-2 pr-2">{l.variant.product_name}{optionLabel(l.variant) && <span className="text-ink/60">, {optionLabel(l.variant)}</span>}<span className="block text-xs text-ink/50">{formatMoney(l.variant.selling_price, store.currency)} each</span></td>
                    <td>
                      <div className="flex items-center gap-1">
                        <Button variant="secondary" className="h-8 w-8 px-0" aria-label="One less" onClick={() => setQty(l.variant.id, l.quantity - 1)}>−</Button>
                        <Input aria-label="Quantity" inputMode="numeric" className="h-8 w-14 text-center" value={l.quantity} onChange={(e) => setQty(l.variant.id, Number(e.target.value) || 1)} />
                        <Button variant="secondary" className="h-8 w-8 px-0" aria-label="One more" onClick={() => setQty(l.variant.id, l.quantity + 1)}>+</Button>
                      </div>
                    </td>
                    <td className="text-right tabular-nums">{formatMoney(l.quantity * l.variant.selling_price, store.currency)}</td>
                    <td className="pl-2 text-right"><Button variant="ghost" className="h-8 px-2" onClick={() => setCart((c) => c.filter((x) => x !== l))}>Remove</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>

        <Card className="h-fit space-y-4 p-4">
          <CustomerPicker value={customer} onChange={setCustomer} />
          <Field label="Payment">{(id) => (
            <Select id={id} value={payment} onChange={(e) => setPayment(e.target.value)}>
              {PAYMENT_METHODS.filter((m) => m !== 'cod').map((m) => <option key={m} value={m}>{payLabel(m)}</option>)}
            </Select>
          )}</Field>
          <div className="flex items-baseline justify-between border-t border-line pt-4">
            <span className="text-sm text-ink/60">Total</span>
            <span className="text-2xl font-semibold tabular-nums">{formatMoney(total, store.currency)}</span>
          </div>
          {sell.isError && <Alert>{errMsg(sell.error)}</Alert>}
          <Button className="h-11 w-full text-base" disabled={!cart.length || sell.isPending} onClick={() => sell.mutate()}>
            {sell.isPending ? 'Completing…' : 'Complete sale'}
          </Button>
        </Card>
      </div>
    </>
  );
}

function CustomerPicker({ value, onChange }: { value: Customer | null; onChange: (c: Customer | null) => void }) {
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState({ name: '', phone: '' });
  const results = useQuery({ queryKey: ['customers', 'pick', q], enabled: q.trim().length >= 2, queryFn: () => api<{ items: Customer[] }>(`/customers?limit=5&search=${encodeURIComponent(q.trim())}`) });
  const create = useMutation({ mutationFn: () => send<Customer>('POST', '/customers', draft), onSuccess: (c) => { onChange(c); setAdding(false); setDraft({ name: '', phone: '' }); } });
  if (value) return (
    <div className="flex items-center justify-between rounded-md bg-paper px-3 py-2 text-sm">
      <span><span className="font-medium">{value.name}</span>{value.phone && <span className="text-ink/60">, {value.phone}</span>}</span>
      <Button variant="ghost" className="h-7 px-2" onClick={() => onChange(null)}>Change</Button>
    </div>
  );
  if (adding) return (
    <div className="space-y-2">
      <Field label="Customer name">{(id) => <Input id={id} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />}</Field>
      <Field label="Phone" error={errMsg(create.error)}>{(id) => <Input id={id} type="tel" value={draft.phone} onChange={(e) => setDraft({ ...draft, phone: e.target.value })} />}</Field>
      <div className="flex gap-2"><Button onClick={() => create.mutate()} disabled={!draft.name.trim() || create.isPending}>Add customer</Button><Button variant="ghost" onClick={() => setAdding(false)}>Cancel</Button></div>
    </div>
  );
  return (
    <div className="relative">
      <Field label="Customer (optional)">{(id) => <Input id={id} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name or phone" autoComplete="off" />}</Field>
      {!!results.data?.items.length && (
        <ul className="absolute z-10 mt-1 w-full rounded-md border border-line bg-white shadow-lg">
          {results.data.items.map((c) => <li key={c.id}><button type="button" className="w-full px-3 py-2 text-left text-sm hover:bg-paper" onClick={() => { onChange(c); setQ(''); }}>{c.name}{c.phone && <span className="text-ink/60">, {c.phone}</span>}</button></li>)}
        </ul>
      )}
      <button type="button" className="mt-1 text-xs underline" onClick={() => setAdding(true)}>+ New customer</button>
    </div>
  );
}

function Receipt({ order, storeName, onNew }: { order: Order; storeName: string; onNew?: () => void }) {
  const { store } = useAuth();
  return (
    <div className="mx-auto max-w-sm">
      <Card className="p-5 print:border-0">
        <p className="text-center font-semibold">{storeName}</p>
        <p className="text-center text-xs text-ink/60">Order #{order.number}, {new Date(order.created_at).toLocaleString()}</p>
        <table className="mt-4 w-full text-sm">
          <tbody>
            {order.items?.map((i) => (
              <tr key={i.id}><td className="py-1">{i.quantity} × {i.name}</td><td className="text-right tabular-nums">{formatMoney(i.line_total, store.currency)}</td></tr>
            ))}
          </tbody>
          <tfoot><tr className="border-t border-line font-semibold"><td className="pt-2">Total ({payLabel(order.payment_method)})</td><td className="pt-2 text-right tabular-nums">{formatMoney(order.total, store.currency)}</td></tr></tfoot>
        </table>
        {order.customer && <p className="mt-3 text-xs text-ink/60">Customer: {order.customer.name}</p>}
      </Card>
      <div className="mt-4 flex justify-center gap-2 print:hidden">
        <Button variant="secondary" onClick={() => print()}>Print receipt</Button>
        {onNew && <Button autoFocus onClick={onNew}>New sale</Button>}
      </div>
    </div>
  );
}

// ---------- Orders ----------
export function Orders() {
  const { store } = useAuth();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const channel = params.get('channel') ?? '';
  const page = Number(params.get('page') ?? 1);
  const [draft, setDraft] = useState(params.get('search') ?? '');
  const qs = new URLSearchParams({ page: String(page), ...(status && { status }), ...(channel && { channel }), ...(params.get('search') && { search: params.get('search')! }) });
  const q = useQuery({ queryKey: ['orders', qs.toString()], queryFn: () => api<{ items: Order[]; total: number; limit: number }>(`/orders?${qs}`), placeholderData: keepPreviousData });
  const update = (patch: Record<string, string>) => setParams((p) => { for (const [k, v] of Object.entries(patch)) v ? p.set(k, v) : p.delete(k); return p; });
  const pages = q.data ? Math.max(1, Math.ceil(q.data.total / q.data.limit)) : 1;
  return (
    <>
      <PageTitle title="Orders"><Link to="/sell"><Button>New sale</Button></Link></PageTitle>
      <div className="mb-4 flex flex-wrap gap-2">
        <form role="search" onSubmit={(e) => { e.preventDefault(); update({ search: draft.replace(/\D/g, ''), page: '' }); }}>
          <label htmlFor="osearch" className="sr-only">Order number</label>
          <Input id="osearch" inputMode="numeric" placeholder="Order #" value={draft} onChange={(e) => setDraft(e.target.value)} className="w-32" />
        </form>
        <label htmlFor="ostatus" className="sr-only">Status</label>
        <Select id="ostatus" className="w-auto" value={status} onChange={(e) => update({ status: e.target.value, page: '' })}>
          <option value="">All statuses</option>{ORDER_STATUSES.map((s) => <option key={s} value={s}>{statusLabel(s)}</option>)}
        </Select>
        <label htmlFor="ochannel" className="sr-only">Channel</label>
        <Select id="ochannel" className="w-auto" value={channel} onChange={(e) => update({ channel: e.target.value, page: '' })}>
          <option value="">Website and shop</option><option value="web">Website</option><option value="pos">In shop</option>
        </Select>
      </div>
      {q.isError && <Alert>{errMsg(q.error)}</Alert>}
      <Card className="overflow-x-auto">
        {q.data && !q.data.items.length && <p className="p-6 text-sm text-ink/60">No orders yet.</p>}
        {!!q.data?.items.length && (
          <table className="stack w-full text-sm">
            <thead className="border-b border-line text-left text-xs text-ink/60"><tr><th className="p-3 font-medium">Order</th><th className="font-medium">Date</th><th className="font-medium">Customer</th><th className="font-medium">Channel</th><th className="text-right font-medium">Total</th><th className="p-3 font-medium">Status</th></tr></thead>
            <tbody>
              {q.data.items.map((o) => (
                // The whole row opens the order; the number stays a real link for keyboard and new-tab use.
                <tr key={o.id} onClick={() => nav(`/orders/${o.id}`)} className="cursor-pointer border-b border-line last:border-0 hover:bg-paper">
                  <td className="p-3"><Link className="font-medium underline-offset-2 hover:underline" to={`/orders/${o.id}`}>#{o.number}</Link></td>
                  <td>{new Date(o.created_at).toLocaleDateString()}</td>
                  <td>{o.contact?.name ?? '—'}</td>
                  <td>{o.channel === 'web' ? `Website${o.order_type && o.order_type !== 'delivery' ? `, ${ORDER_TYPE_LABEL[o.order_type].toLowerCase()}` : ''}` : 'In shop'}</td>
                  <td className="text-right tabular-nums" data-label="Total">{formatMoney(o.total, store.currency)}</td>
                  <td className="p-3"><StatusBadge status={o.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {pages > 1 && (
        <div className="mt-4 flex items-center justify-end gap-3 text-sm">
          <Button variant="secondary" disabled={page <= 1} onClick={() => update({ page: String(page - 1) })}>Previous</Button>
          <span>{page} / {pages}</span>
          <Button variant="secondary" disabled={page >= pages} onClick={() => update({ page: String(page + 1) })}>Next</Button>
        </div>
      )}
    </>
  );
}

export function OrderDetail() {
  const { id } = useParams();
  const { user, store } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['order', id], queryFn: () => api<Order>(`/orders/${id}`) });
  const move = useMutation({
    mutationFn: (status: OrderStatus) => send<Order>('POST', `/orders/${id}/status`, { status }),
    onSuccess: (o) => { qc.setQueryData(['order', id], o); qc.invalidateQueries({ queryKey: ['orders'] }); qc.invalidateQueries({ queryKey: ['products'] }); },
  });
  if (q.isPending) return <p className="text-sm text-ink/60">Loading…</p>;
  if (q.isError) return <Alert>{errMsg(q.error)}</Alert>;
  const o = q.data;
  const next = can(user, 'owner', 'manager') ? ORDER_TRANSITIONS[o.status] : [];
  const actionLabel: Record<OrderStatus, string> = { pending_payment: 'Awaiting payment', new: 'New', paid: o.status === 'pending_payment' ? 'Payment received' : 'Mark paid', packed: 'Mark packed', delivered: 'Mark delivered', cancelled: 'Cancel order', refunded: 'Refund' };
  return (
    <>
      <PageTitle title={`Order #${o.number}`}><StatusBadge status={o.status} /></PageTitle>
      <Link to="/orders" className="mb-4 inline-block text-sm underline print:hidden">← All orders</Link>
      {move.isError && <div className="mb-4"><Alert>{errMsg(move.error)}</Alert></div>}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_300px]">
        <Card className="p-4">
          <table className="w-full text-sm">
            <caption className="sr-only">Items</caption>
            <thead className="text-left text-xs text-ink/60"><tr><th className="py-1 font-medium">Item</th><th className="text-right font-medium">Qty</th><th className="text-right font-medium">Price</th><th className="text-right font-medium">Amount</th></tr></thead>
            <tbody>
              {o.items?.map((i) => (
                <tr key={i.id} className="border-t border-line"><td className="py-2">{i.name}{i.note && <span className="block font-medium">Note: {i.note}</span>}<span className="block text-xs text-ink/50">{i.sku}</span></td><td className="text-right tabular-nums">{i.quantity}</td><td className="text-right tabular-nums">{formatMoney(i.unit_price, store.currency)}</td><td className="text-right tabular-nums">{formatMoney(i.quantity * i.unit_price, store.currency)}</td></tr>
              ))}
            </tbody>
            <tfoot>{!!o.discount && <tr className="border-t border-line"><td className="pt-2" colSpan={3}>Birthday discount ({o.discount_code})</td><td className="pt-2 text-right tabular-nums">−{formatMoney(o.discount, store.currency)}</td></tr>}<tr className="border-t border-line font-semibold"><td className="pt-2" colSpan={3}>Total</td><td className="pt-2 text-right tabular-nums">{formatMoney(o.total, store.currency)}</td></tr></tfoot>
          </table>
          {o.status === 'pending_payment' && (
            <p className="mt-4 border-l-2 border-line pl-3 text-sm text-ink/70 print:hidden">
              {o.payment_method === 'bank_transfer'
                ? `Waiting for a bank transfer${o.bank_reference ? ` (customer's reference: ${o.bank_reference})` : ''}. Press Payment received once it shows in your account.`
                : o.qr_payment
                ? `The customer chose to pay by scanning your ${payLabel(o.payment_method)} QR${o.bank_reference ? ` (their reference: ${o.bank_reference})` : ''}. Check your ${payLabel(o.payment_method)} app and press Payment received once the money is there. Unpaid, it is cancelled after two days.`
                : `Waiting for ${payLabel(o.payment_method)} to confirm the payment. This updates by itself; the order is cancelled and restocked if it is never paid.`}
            </p>
          )}
          {next.length > 0 && (
            <div className="mt-5 flex flex-wrap gap-2 print:hidden">
              {next.map((s) => (
                <Button key={s} variant={s === 'cancelled' || s === 'refunded' ? 'danger' : 'primary'} disabled={move.isPending}
                  onClick={() => (s !== 'cancelled' && s !== 'refunded') || confirm(`${actionLabel[s]}? Items go back into stock.`) ? move.mutate(s) : undefined}>
                  {actionLabel[s]}
                </Button>
              ))}
            </div>
          )}
        </Card>
        <div className="space-y-4">
          <Card className="space-y-1 p-4 text-sm">
            <p className="font-medium">{o.channel === 'web' ? 'Website order' : 'In-shop sale'}</p>
            <p>Payment method: <span className="font-medium">{o.payment_method === 'cod' && o.order_type && o.order_type !== 'delivery' ? 'Pay at the counter' : `${payLabel(o.payment_method)}${o.qr_payment ? ' (scanned QR)' : ''}`}</span></p>
            <p>Payment status: <span className="font-medium">{paymentStatus(o)}</span></p>
            {o.channel === 'web' && o.order_type && <p className="font-medium">{ORDER_TYPE_LABEL[o.order_type]}{o.table ? `, table ${o.table}` : ''}</p>}
            {o.bank_reference && <p>{o.qr_payment ? 'Payment reference' : 'Transfer reference'}: {o.bank_reference}</p>}
            {o.contact?.name && <p>{o.contact.name}</p>}
            {o.contact?.phone && <p><a className="underline" href={`tel:${o.contact.phone}`}>{o.contact.phone}</a></p>}
            {o.contact?.email && <p>{o.contact.email}</p>}
            {o.contact?.address && <p className="whitespace-pre-line text-ink/70">{o.contact.address}</p>}
            {o.customer && <p className="pt-1"><Link className="underline" to={`/customers/${o.customer.id}`}>Customer: {o.customer.name}</Link></p>}
            {o.notes && <p className="pt-1 text-ink/70">Note: {o.notes}</p>}
          </Card>
          <Card className="p-4 text-sm">
            <p className="mb-2 font-medium">History</p>
            <ol className="space-y-1">{o.history?.map((h, i) => <li key={i} className="flex justify-between gap-2"><span className="capitalize">{statusLabel(h.status)}</span><span className="text-ink/60">{new Date(h.at).toLocaleString()}</span></li>)}</ol>
          </Card>
          <Button variant="secondary" className="w-full print:hidden" onClick={() => print()}>Print</Button>
        </div>
      </div>
    </>
  );
}
