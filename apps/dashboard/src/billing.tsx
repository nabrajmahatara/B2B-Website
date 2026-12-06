import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import { formatMoney } from '@platform/shared';
import { Alert, Badge, Button, Card, Field, Input } from '@platform/ui';
import { api, ApiError, send, type Billing, type BillingDetails, type Invoice, type Limits, type PlanInfo } from './api';
import { PageTitle, useAuth } from './main';
import { errMsg } from './sales';

const npr = (paisa: number) => formatMoney(paisa, 'NPR');
const date = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : '—');
const LIMIT_LABEL: Record<keyof Limits, string> = { products: 'Products', staff: 'Staff accounts', themes: 'Themes', storage_mb: 'Storage (MB)' };
const FEATURE_LABEL: Record<string, string> = { purchasing: 'Suppliers and purchase orders', reports: 'Sales and profit reports', custom_domain: 'Your own domain' };
const STATUS_TONE: Record<string, 'neutral' | 'green' | 'amber' | 'red'> = { trialing: 'amber', active: 'green', past_due: 'red', read_only: 'red', suspended: 'red', cancelled: 'red' };
export const StoreStatusBadge = ({ status }: { status: string }) => <Badge tone={STATUS_TONE[status] ?? 'neutral'}>{status.replace('_', ' ')}</Badge>;

/** Sends the browser to the provider: a plain redirect (Khalti) or an auto-submitted signed form (eSewa). */
function goToProvider(r: { method: 'GET'; url: string } | { method: 'POST'; url: string; fields: Record<string, string> }) {
  if (r.method === 'GET') return void location.assign(r.url);
  const form = Object.assign(document.createElement('form'), { method: 'POST', action: r.url });
  for (const [name, value] of Object.entries(r.fields)) form.append(Object.assign(document.createElement('input'), { type: 'hidden', name, value }));
  document.body.append(form);
  form.submit();
}

function statusLine(b: Billing) {
  switch (b.status) {
    case 'trialing': return { tone: 'amber' as const, text: `Free trial until ${date(b.current_period_end)}. Pay before then to keep your store open.` };
    case 'active': return b.cancel_at_period_end
      ? { tone: 'amber' as const, text: `Your plan ends on ${date(b.current_period_end)}. Resume it to keep your store open.` }
      : { tone: 'green' as const, text: `Paid until ${date(b.current_period_end)}.` };
    case 'past_due': return { tone: 'red' as const, text: `Payment overdue. Pay now: on ${date(b.read_only_on)} your store becomes read-only.` };
    case 'read_only': return { tone: 'red' as const, text: `Your store is read-only because payment is overdue. Pay now: on ${date(b.suspend_on)} it will be suspended.` };
    case 'suspended': return b.suspended_by_admin
      ? { tone: 'red' as const, text: 'Your store has been suspended by the platform. Please contact support.' }
      : { tone: 'red' as const, text: `Your store is suspended. Pay to reopen it.${b.delete_after ? ` Your data is kept until ${date(b.delete_after)}.` : ''}` };
    case 'cancelled': return { tone: 'red' as const, text: `Your membership has ended.${b.delete_after ? ` Your data is kept until ${date(b.delete_after)}; pay to reopen your store before then.` : ''}` };
    default: return { tone: 'amber' as const, text: b.status };
  }
}

export function BillingPage() {
  const { store, setStore } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['billing'], queryFn: () => api<Billing>('/billing') });
  const [period, setPeriod] = useState<'monthly' | 'annual' | null>(null);
  const done = (b: Billing) => { qc.setQueryData(['billing'], b); qc.invalidateQueries({ queryKey: ['store-plan'] }); setStore({ ...store, status: b.status }); };
  const pay = useMutation({ mutationFn: (provider: string) => send<{ redirect: Parameters<typeof goToProvider>[0] }>('POST', '/billing/pay', { provider }), onSuccess: (r) => goToProvider(r.redirect) });
  const change = useMutation({ mutationFn: (v: { plan_id: string; interval: string }) => send<Billing>('POST', '/billing/plan', v), onSuccess: done });
  const cancel = useMutation({ mutationFn: () => send<Billing>('POST', '/billing/cancel'), onSuccess: done });
  const resume = useMutation({ mutationFn: () => send<Billing>('POST', '/billing/resume'), onSuccess: done });

  if (q.isPending) return <p className="text-sm text-ink/60">Loading…</p>;
  if (q.isError) return <Alert>{errMsg(q.error)}</Alert>;
  const b = q.data;
  const iv = period ?? b.interval;
  const line = statusLine(b);
  const due = b.open_invoice;
  const canPay = !b.suspended_by_admin && !b.cancel_at_period_end;
  const error = pay.error ?? change.error ?? cancel.error ?? resume.error;

  return (
    <>
      <PageTitle title="Billing" />
      <div className="mb-5"><Alert tone={line.tone}>{line.text}</Alert></div>
      {error && <div className="mb-4"><Alert>{errMsg(error)}</Alert></div>}

      <div className="mb-6 grid gap-4 lg:grid-cols-2">
        <Card className="p-5">
          <p className="text-sm text-ink/60">Current plan</p>
          <p className="mt-1 text-xl font-semibold">{b.plan.name} <span className="text-base font-normal text-ink/60">· {b.interval === 'annual' ? 'yearly' : 'monthly'}</span></p>
          <p className="mt-1 text-sm"><StoreStatusBadge status={b.status} /> <span className="text-ink/60">{b.status === 'trialing' ? 'Trial ends' : 'Next payment'}: {date(b.current_period_end)}</span></p>
          <dl className="mt-4 grid grid-cols-2 gap-2 text-sm">
            {(Object.keys(LIMIT_LABEL) as (keyof Limits)[]).map((k) => (
              <div key={k}><dt className="text-ink/60">{LIMIT_LABEL[k]}</dt><dd className="tabular-nums">{k === 'storage_mb' ? '' : `${b.usage[k]} of `}{b.plan.limits[k] ?? 'unlimited'}</dd></div>
            ))}
          </dl>
          <div className="mt-4">
            {b.cancel_at_period_end
              ? <Button variant="secondary" disabled={resume.isPending} onClick={() => resume.mutate()}>Resume my plan</Button>
              : ['trialing', 'active'].includes(b.status) && (
                <Button variant="ghost" disabled={cancel.isPending} onClick={() => confirm(`Cancel your plan? Your store stays open until ${date(b.current_period_end)}, then closes. Your data is kept for 30 days after that.`) && cancel.mutate()}>Cancel plan</Button>
              )}
          </div>
        </Card>

        <Card className="p-5">
          <p className="text-sm text-ink/60">{due ? `Invoice #${due.number}` : 'Pay in advance'}</p>
          <p className="mt-1 text-xl font-semibold tabular-nums">{npr(due?.amount ?? (b.interval === 'annual' ? b.plan.annual_price : b.plan.monthly_price))}</p>
          <p className="mt-1 text-sm text-ink/60">{due ? `For ${date(due.period_start)} – ${date(due.period_end)}` : `Covers the ${b.interval === 'annual' ? 'year' : 'month'} after ${date(b.current_period_end)}`}</p>
          {canPay ? (
            <div className="mt-4 flex flex-wrap gap-2">
              {b.providers.map((p) => (
                <Button key={p.id} variant={p.id === 'fake' ? 'secondary' : 'primary'} disabled={pay.isPending} onClick={() => pay.mutate(p.id)}>
                  {pay.isPending && pay.variables === p.id ? 'Opening…' : `Pay with ${p.label}`}
                </Button>
              ))}
              {!b.providers.length && <p className="text-sm text-ink/60">Online payment is not set up yet. Please contact support.</p>}
            </div>
          ) : <p className="mt-4 text-sm text-ink/60">{b.cancel_at_period_end ? 'Resume your plan to pay for the next period.' : 'Payments are disabled while the store is suspended by the platform.'}</p>}
        </Card>
      </div>

      <section aria-labelledby="plans" className="mb-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 id="plans" className="text-lg font-semibold">Plans</h2>
          <div role="radiogroup" aria-label="Billing period" className="inline-flex rounded-md border border-line bg-white p-0.5 text-sm">
            {(['monthly', 'annual'] as const).map((v) => (
              <button key={v} role="radio" aria-checked={iv === v} onClick={() => setPeriod(v)} className={`rounded px-3 py-1 ${iv === v ? 'bg-ink text-paper' : ''}`}>{v === 'monthly' ? 'Monthly' : 'Yearly (save)'}</button>
            ))}
          </div>
        </div>
        <div className="grid gap-4 md:grid-cols-3">
          {b.plans.map((p) => <PlanCard key={p.id} plan={p} interval={iv} current={p.id === b.plan.id && iv === b.interval} busy={change.isPending}
            onPick={() => confirm(`Switch to ${p.name} (${iv === 'annual' ? 'yearly' : 'monthly'})? Limits change now; the new price applies from your next invoice.`) && change.mutate({ plan_id: p.id, interval: iv })} />)}
        </div>
      </section>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card className="overflow-x-auto">
          <h2 className="border-b border-line p-3 font-semibold">Invoices</h2>
          {!b.invoices.length ? <p className="p-4 text-sm text-ink/60">No invoices yet.</p> : (
            <table className="w-full text-sm"><tbody>
              {b.invoices.map((i) => (
                <tr key={i.id} className="border-b border-line last:border-0">
                  <td className="p-3"><Link className="font-medium hover:underline" to={`/billing/invoices/${i.id}`}>#{i.number}</Link></td>
                  <td className="px-2">{date(i.period_start)}</td><td className="text-right tabular-nums">{npr(i.amount)}</td>
                  <td className="p-3 text-right"><Badge tone={i.status === 'paid' ? 'green' : i.status === 'open' ? 'amber' : 'neutral'}>{i.status}</Badge></td>
                </tr>
              ))}
            </tbody></table>
          )}
        </Card>
        <Card className="overflow-x-auto">
          <h2 className="border-b border-line p-3 font-semibold">Payment history</h2>
          {!b.payments.length ? <p className="p-4 text-sm text-ink/60">No payments yet.</p> : (
            <table className="w-full text-sm"><tbody>
              {b.payments.map((p) => (
                <tr key={p.id} className="border-b border-line last:border-0">
                  <td className="p-3">{new Date(p.created_at).toLocaleString()}</td><td className="px-2">{p.provider === 'fake' ? 'Test' : p.provider === 'esewa' ? 'eSewa' : 'Khalti'}</td>
                  <td className="text-right tabular-nums">{npr(p.amount)}</td>
                  <td className="p-3 text-right"><Badge tone={p.status === 'paid' ? 'green' : p.status === 'failed' ? 'red' : 'amber'}>{p.status}</Badge></td>
                </tr>
              ))}
            </tbody></table>
          )}
        </Card>
      </div>
      <InvoiceDetails details={b.details} onSaved={(nb) => qc.setQueryData(['billing'], nb)} />
    </>
  );
}

function PlanCard({ plan, interval, current, busy, onPick }: { plan: PlanInfo; interval: 'monthly' | 'annual'; current: boolean; busy: boolean; onPick: () => void }) {
  const price = interval === 'annual' ? plan.annual_price : plan.monthly_price;
  const saving = plan.monthly_price * 12 - plan.annual_price;
  return (
    <Card className={`flex flex-col p-5 ${current ? 'ring-2 ring-accent' : ''}`}>
      <h3 className="font-semibold">{plan.name}</h3>
      <p className="text-sm text-ink/60">{plan.description}</p>
      <p className="mt-3 text-2xl font-semibold tabular-nums">{npr(price)}<span className="text-sm font-normal text-ink/60"> / {interval === 'annual' ? 'year' : 'month'}</span></p>
      {interval === 'annual' && saving > 0 && <p className="text-xs text-green-700">Save {npr(saving)} a year</p>}
      <ul className="mt-3 flex-1 space-y-1 text-sm">
        {(Object.keys(LIMIT_LABEL) as (keyof Limits)[]).map((k) => <li key={k}>{plan.limits[k] ?? 'Unlimited'} {LIMIT_LABEL[k].toLowerCase()}</li>)}
        {plan.features.map((f) => <li key={f}>✓ {FEATURE_LABEL[f] ?? f}</li>)}
      </ul>
      <Button className="mt-4" variant={current ? 'secondary' : 'primary'} disabled={current || busy} onClick={onPick}>{current ? 'Current plan' : `Switch to ${plan.name}`}</Button>
    </Card>
  );
}

/** Where eSewa/Khalti send the payer back. The server checks with the provider; this page only shows the outcome. */
export function BillingReturn() {
  const { id } = useParams();
  const { search } = useLocation();
  const { store, setStore } = useAuth();
  const qc = useQueryClient();
  const started = useRef(false);
  const verify = useMutation({
    mutationFn: () => send<{ payment: { status: string; failure_reason?: string }; billing: Billing }>('POST', `/billing/payments/${id}/verify`, {
      query: Object.fromEntries(new URLSearchParams(search)),
    }),
    onSuccess: (r) => { qc.setQueryData(['billing'], r.billing); setStore({ ...store, status: r.billing.status }); },
  });
  useEffect(() => {
    if (started.current) return; // StrictMode runs effects twice in development
    started.current = true;
    verify.mutate();
  }, [verify]);
  const s = verify.data?.payment.status;
  return (
    <>
      <PageTitle title="Payment" />
      <Card className="max-w-lg p-6">
        {verify.isPending && <p>Checking your payment with the provider…</p>}
        {verify.isError && <Alert>{errMsg(verify.error)}</Alert>}
        {s === 'paid' && <Alert tone="green">Payment received, thank you. Your plan is paid until {date(verify.data!.billing.current_period_end)}.</Alert>}
        {s === 'failed' && <Alert>The payment did not go through{verify.data!.payment.failure_reason ? ` (${verify.data!.payment.failure_reason})` : ''}. You have not been charged; please try again.</Alert>}
        {s === 'pending' && <Alert tone="amber">The provider has not confirmed the payment yet. We check again automatically every few minutes; you can close this page.</Alert>}
        <Link to="/billing" className="mt-4 inline-block text-sm underline">Back to Billing</Link>
      </Card>
    </>
  );
}

export function InvoicePage() {
  const { id } = useParams();
  const q = useQuery({ queryKey: ['invoice', id], queryFn: () => api<Invoice & { store: { name: string; subdomain: string; contact: { email: string; phone: string; address: string } }; platform: string }>(`/billing/invoices/${id}`) });
  if (q.isPending) return <p className="text-sm text-ink/60">Loading…</p>;
  if (q.isError) return <Alert>{errMsg(q.error)}</Alert>;
  const i = q.data;
  const vat = !!i.seller?.vat_registered && i.taxable_amount !== undefined;
  return (
    <>
      <PageTitle title={`Invoice #${i.number}`}><Button variant="secondary" className="print:hidden" onClick={() => print()}>Print / save as PDF</Button></PageTitle>
      <Link to="/billing" className="mb-4 inline-block text-sm underline print:hidden">← Billing</Link>
      <Card className="max-w-2xl p-8">
        <div className="flex justify-between gap-4">
          <div className="text-sm">
            <p className="text-lg font-semibold">{i.seller?.legal_name || i.platform}</p>
            {i.seller?.address && <p>{i.seller.address}</p>}
            {i.seller?.pan && <p>PAN {i.seller.pan}</p>}
            <p className="mt-1 text-ink/60">{vat ? 'Tax invoice' : 'Invoice'}, membership</p>
          </div>
          <div className="text-right text-sm"><p className="font-semibold">#{i.number}</p><p>Issued {date(i.created_at)}</p><Badge tone={i.status === 'paid' ? 'green' : i.status === 'open' ? 'amber' : 'neutral'}>{i.status}</Badge></div>
        </div>
        <div className="mt-6 text-sm">
          <p className="text-ink/60">Billed to</p>
          <p className="font-medium">{i.buyer?.legal_name || i.store.name}</p>
          <p>{i.buyer?.address || i.store.contact.address}</p>
          {i.buyer?.pan && <p>PAN {i.buyer.pan}</p>}
          <p>{i.store.contact.email}</p>
        </div>
        <table className="mt-6 w-full text-sm">
          <thead className="border-b border-line text-left text-ink/60"><tr><th className="py-2 font-medium">Description</th><th className="py-2 text-right font-medium">Amount</th></tr></thead>
          <tbody><tr className="border-b border-line"><td className="py-3">{i.plan_name} plan ({i.interval === 'annual' ? 'yearly' : 'monthly'}), {date(i.period_start)} – {date(i.period_end)}</td><td className="py-3 text-right tabular-nums">{npr(vat ? i.taxable_amount! : i.amount)}</td></tr></tbody>
          <tfoot>
            {vat && (
              <>
                <tr><td className="pt-3 text-ink/70">Taxable amount</td><td className="pt-3 text-right tabular-nums">{npr(i.taxable_amount!)}</td></tr>
                <tr><td className="py-1 text-ink/70">VAT {i.vat_rate}%</td><td className="py-1 text-right tabular-nums">{npr(i.vat_amount ?? 0)}</td></tr>
              </>
            )}
            <tr><td className="py-3 font-semibold">Total</td><td className="py-3 text-right font-semibold tabular-nums">{npr(i.amount)}</td></tr>
          </tfoot>
        </table>
        {i.paid_at && <p className="mt-4 text-sm">Paid on {date(i.paid_at)}.</p>}
      </Card>
    </>
  );
}

/** Name, PAN and address printed on membership invoices. */
function InvoiceDetails({ details, onSaved }: { details: BillingDetails; onSaved: (b: Billing) => void }) {
  const [form, setForm] = useState(details);
  const save = useMutation({ mutationFn: () => send<Billing>('PUT', '/billing/details', form), onSuccess: onSaved });
  const fe = save.error instanceof ApiError ? save.error.fields ?? {} : {};
  return (
    <Card className="mt-5 max-w-2xl p-5">
      <h2 className="font-semibold">Invoice details</h2>
      <p className="mt-1 text-sm text-ink/70">Printed on your membership invoices. Add your PAN if your business is registered, so you can claim the VAT.</p>
      <form className="mt-4 space-y-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        {save.isSuccess && <Alert tone="green">Invoice details saved</Alert>}
        {save.isError && !Object.keys(fe).length && <Alert>{errMsg(save.error)}</Alert>}
        <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
          <Field label="Business name" hint="Leave empty to use the store name" error={fe.legal_name}>{(id, h) => <Input id={id} aria-describedby={h} value={form.legal_name} onChange={(e) => setForm({ ...form, legal_name: e.target.value })} />}</Field>
          <Field label="PAN" hint="9 digits" error={fe.pan}>{(id, h) => <Input id={id} aria-describedby={h} inputMode="numeric" maxLength={9} value={form.pan} onChange={(e) => setForm({ ...form, pan: e.target.value.replace(/\D/g, '') })} />}</Field>
        </div>
        <Field label="Address" error={fe.address}>{(id) => <Input id={id} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />}</Field>
        <Button type="submit" variant="secondary" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save invoice details'}</Button>
      </form>
    </Card>
  );
}
