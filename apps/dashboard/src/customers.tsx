import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { formatMoney } from '@platform/shared';
import { Alert, Button, Card, Field, Input, Textarea } from '@platform/ui';
import { api, ApiError, send } from './api';
import { can, PageTitle, useAuth } from './main';
import { errMsg, StatusBadge } from './sales';

type Customer = { id: string; name: string; phone?: string; email?: string; date_of_birth?: string; notes: string; created_at: string };
type CustomerDetail = Customer & {
  totals: { orders: number; spent: number; last_order_at: string | null };
  orders: { items: { id: string; number: number; total: number; status: string; channel: string; created_at: string }[]; total: number };
};
type Draft = { name: string; phone: string; email: string; date_of_birth: string; notes: string };
const toDraft = (c?: Customer): Draft => ({ name: c?.name ?? '', phone: c?.phone ?? '', email: c?.email ?? '', date_of_birth: c?.date_of_birth ?? '', notes: c?.notes ?? '' });

export function Customers() {
  const [params, setParams] = useSearchParams();
  const page = Number(params.get('page') ?? 1);
  const search = params.get('search') ?? '';
  const [draft, setDraft] = useState(search);
  const [adding, setAdding] = useState(false);
  const qs = new URLSearchParams({ page: String(page), ...(search && { search }) });
  const q = useQuery({ queryKey: ['customers', qs.toString()], queryFn: () => api<{ items: Customer[]; total: number; limit: number }>(`/customers?${qs}`), placeholderData: keepPreviousData });
  const pages = q.data ? Math.max(1, Math.ceil(q.data.total / q.data.limit)) : 1;
  const navigate = useNavigate();
  return (
    <>
      <PageTitle title="Customers">{!adding && <Button onClick={() => setAdding(true)}>Add customer</Button>}</PageTitle>
      {adding && <Card className="mb-5 p-5"><CustomerForm onCancel={() => setAdding(false)} onSaved={(c) => navigate(`/customers/${c.id}`)} /></Card>}
      <form role="search" className="mb-4" onSubmit={(e) => { e.preventDefault(); setParams(draft.trim() ? { search: draft.trim() } : {}); }}>
        <label htmlFor="csearch" className="sr-only">Search customers</label>
        <Input id="csearch" type="search" placeholder="Name, phone or email" value={draft} onChange={(e) => setDraft(e.target.value)} className="max-w-sm" />
      </form>
      <Card className="overflow-x-auto">
        {q.data && !q.data.items.length && <p className="p-6 text-sm text-ink/60">No customers found.</p>}
        {!!q.data?.items.length && (
          <table className="stack w-full text-sm">
            <thead className="border-b border-line text-left text-xs text-ink/60"><tr><th className="p-3 font-medium">Name</th><th className="font-medium">Phone</th><th className="font-medium">Email</th><th className="p-3 font-medium">Birthday</th></tr></thead>
            <tbody>
              {q.data.items.map((c) => (
                <tr key={c.id} className="border-b border-line last:border-0 hover:bg-paper">
                  <td className="p-3"><Link to={`/customers/${c.id}`} className="font-medium hover:underline">{c.name}</Link></td>
                  <td data-label="Phone">{c.phone ?? '—'}</td><td data-label="Email" className="break-all">{c.email ?? '—'}</td>
                  <td className="p-3" data-label="Birthday">{c.date_of_birth ? new Date(`${c.date_of_birth}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {pages > 1 && (
        <div className="mt-4 flex items-center justify-end gap-3 text-sm">
          <Button variant="secondary" disabled={page <= 1} onClick={() => setParams({ ...(search && { search }), page: String(page - 1) })}>Previous</Button>
          <span>{page} / {pages}</span>
          <Button variant="secondary" disabled={page >= pages} onClick={() => setParams({ ...(search && { search }), page: String(page + 1) })}>Next</Button>
        </div>
      )}
    </>
  );
}

function CustomerForm({ customer, onSaved, onCancel }: { customer?: Customer; onSaved: (c: Customer) => void; onCancel?: () => void }) {
  const qc = useQueryClient();
  const [d, setD] = useState(toDraft(customer));
  const save = useMutation({
    mutationFn: () => (customer ? send<Customer>('PATCH', `/customers/${customer.id}`, d) : send<Customer>('POST', '/customers', d)),
    onSuccess: (c) => { qc.invalidateQueries({ queryKey: ['customers'] }); qc.invalidateQueries({ queryKey: ['customer', c.id] }); onSaved(c); },
  });
  const fe = save.error instanceof ApiError ? save.error.fields ?? {} : {};
  const f = (k: keyof Draft, label: string, type = 'text') => (
    <Field label={label} error={fe[k]}>{(id, desc) => <Input id={id} type={type} aria-describedby={desc} aria-invalid={!!fe[k]} value={d[k]} onChange={(e) => setD({ ...d, [k]: e.target.value })} />}</Field>
  );
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      {save.isError && <Alert>{errMsg(save.error)}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">{f('name', 'Name')}{f('phone', 'Phone', 'tel')}{f('email', 'Email', 'email')}{f('date_of_birth', 'Date of birth', 'date')}</div>
      <Field label="Notes">{(id) => <Textarea id={id} rows={2} value={d.notes} onChange={(e) => setD({ ...d, notes: e.target.value })} />}</Field>
      <div className="flex gap-2">
        <Button type="submit" disabled={save.isPending || !d.name.trim()}>{save.isPending ? 'Saving…' : 'Save customer'}</Button>
        {onCancel && <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>}
      </div>
    </form>
  );
}

export function CustomerDetailPage() {
  const { id } = useParams();
  const { user, store } = useAuth();
  const [editing, setEditing] = useState(false);
  const q = useQuery({ queryKey: ['customer', id], queryFn: () => api<CustomerDetail>(`/customers/${id}`) });
  if (q.isPending) return <p className="text-sm text-ink/60">Loading…</p>;
  if (q.isError) return <Alert>{errMsg(q.error)}</Alert>;
  const c = q.data;
  const stat = (label: string, value: string) => <Card className="p-4"><p className="text-sm text-ink/60">{label}</p><p className="mt-1 text-xl font-semibold">{value}</p></Card>;
  return (
    <>
      <PageTitle title={c.name}>{can(user, 'owner', 'manager') && !editing && <Button variant="secondary" onClick={() => setEditing(true)}>Edit</Button>}</PageTitle>
      <Link to="/customers" className="mb-4 inline-block text-sm underline">← All customers</Link>
      {editing ? <Card className="mb-5 p-5"><CustomerForm customer={c} onSaved={() => { setEditing(false); q.refetch(); }} onCancel={() => setEditing(false)} /></Card> : (
        <Card className="mb-5 grid gap-3 p-4 text-sm sm:grid-cols-4">
          <div><p className="text-ink/60">Phone</p><p>{c.phone ?? '—'}</p></div>
          <div><p className="text-ink/60">Email</p><p>{c.email ?? '—'}</p></div>
          <div><p className="text-ink/60">Date of birth</p><p>{c.date_of_birth ? new Date(`${c.date_of_birth}T00:00:00`).toLocaleDateString() : '—'}</p></div>
          <div><p className="text-ink/60">Customer since</p><p>{new Date(c.created_at).toLocaleDateString()}</p></div>
          {c.notes && <div className="sm:col-span-4"><p className="text-ink/60">Notes</p><p className="whitespace-pre-line">{c.notes}</p></div>}
        </Card>
      )}
      <div className="mb-5 grid grid-cols-2 gap-4 sm:grid-cols-3">
        {stat('Orders', String(c.totals.orders))}
        {stat('Total spent', formatMoney(c.totals.spent, store.currency))}
        {stat('Last order', c.totals.last_order_at ? new Date(c.totals.last_order_at).toLocaleDateString() : '—')}
      </div>
      <Card className="overflow-x-auto">
        <h2 className="border-b border-line p-3 font-semibold">Purchase history</h2>
        {!c.orders.items.length ? <p className="p-4 text-sm text-ink/60">No orders yet.</p> : (
          <table className="stack w-full text-sm">
            <tbody>
              {c.orders.items.map((o) => (
                <tr key={o.id} className="border-b border-line last:border-0">
                  <td className="p-3"><Link className="font-medium hover:underline" to={`/orders/${o.id}`}>#{o.number}</Link></td>
                  <td>{new Date(o.created_at).toLocaleDateString()}</td><td>{o.channel === 'web' ? 'Website' : 'In shop'}</td>
                  <td className="text-right tabular-nums">{formatMoney(o.total, store.currency)}</td><td className="p-3 text-right"><StatusBadge status={o.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
