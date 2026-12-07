import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { formatMoney, parseMoney } from '@platform/shared';
import { Alert, Badge, Button, Card, Field, Input, Select, Textarea } from '@platform/ui';
import { api, ApiError, send } from './api';
import { PageTitle, useAuth } from './main';
import { errMsg, optionLabel, VariantSearch, type FoundVariant } from './sales';

type Supplier = { id: string; name: string; contact_name: string; phone: string; email: string; notes: string };
type PoItem = { id: string; name: string; sku: string; quantity_ordered: number; quantity_received: number; unit_cost: number };
type Po = { id: string; number: number; status: string; supplier_id: string; supplier_name?: string; supplier?: Supplier | null; total_cost: number; notes: string; created_at: string; items?: PoItem[] };

const PO_TONE: Record<string, 'neutral' | 'green' | 'amber' | 'red'> = { draft: 'neutral', ordered: 'amber', partially_received: 'amber', received: 'green', cancelled: 'red' };
const PoBadge = ({ status }: { status: string }) => <Badge tone={PO_TONE[status]}>{status.replace('_', ' ')}</Badge>;
const useSuppliers = () => useQuery({ queryKey: ['suppliers'], queryFn: () => api<{ items: Supplier[] }>('/suppliers') });

// ---------- Suppliers ----------
export function Suppliers() {
  const q = useSuppliers();
  const [editing, setEditing] = useState<Supplier | 'new' | null>(null);
  return (
    <>
      <PageTitle title="Suppliers">
        <Link to="/purchase-orders"><Button variant="secondary">Purchase orders</Button></Link>
        {!editing && <Button onClick={() => setEditing('new')}>Add supplier</Button>}
      </PageTitle>
      {editing && <Card className="mb-5 p-5"><SupplierForm supplier={editing === 'new' ? undefined : editing} onDone={() => setEditing(null)} /></Card>}
      <Card className="overflow-x-auto">
        {q.data && !q.data.items.length && <p className="p-6 text-sm text-ink/60">No suppliers yet.</p>}
        {!!q.data?.items.length && (
          <table className="stack w-full text-sm">
            <thead className="border-b border-line text-left text-xs text-ink/60"><tr><th className="p-3 font-medium">Name</th><th className="font-medium">Contact</th><th className="font-medium">Phone</th><th className="font-medium">Email</th><th /></tr></thead>
            <tbody>
              {q.data.items.map((s) => (
                <tr key={s.id} className="border-b border-line last:border-0">
                  <td className="p-3 font-medium">{s.name}</td><td data-label="Contact">{s.contact_name || '—'}</td><td data-label="Phone">{s.phone || '—'}</td><td data-label="Email" className="break-all">{s.email || '—'}</td>
                  <td className="p-2 text-right"><Button variant="ghost" onClick={() => setEditing(s)}>Edit</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}

function SupplierForm({ supplier, onDone }: { supplier?: Supplier; onDone: () => void }) {
  const qc = useQueryClient();
  const [d, setD] = useState({ name: supplier?.name ?? '', contact_name: supplier?.contact_name ?? '', phone: supplier?.phone ?? '', email: supplier?.email ?? '', notes: supplier?.notes ?? '' });
  const save = useMutation({
    mutationFn: () => (supplier ? send('PATCH', `/suppliers/${supplier.id}`, d) : send('POST', '/suppliers', d)),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['suppliers'] }); onDone(); },
  });
  const fe = save.error instanceof ApiError ? save.error.fields ?? {} : {};
  const f = (k: keyof typeof d, label: string, type = 'text') => <Field label={label} error={fe[k]}>{(id) => <Input id={id} type={type} value={d[k]} onChange={(e) => setD({ ...d, [k]: e.target.value })} />}</Field>;
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      {save.isError && !Object.keys(fe).length && <Alert>{errMsg(save.error)}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">{f('name', 'Supplier name')}{f('contact_name', 'Contact person')}{f('phone', 'Phone', 'tel')}{f('email', 'Email', 'email')}</div>
      <Field label="Notes">{(id) => <Textarea id={id} rows={2} value={d.notes} onChange={(e) => setD({ ...d, notes: e.target.value })} />}</Field>
      <div className="flex gap-2"><Button type="submit" disabled={save.isPending || !d.name.trim()}>Save supplier</Button><Button type="button" variant="ghost" onClick={onDone}>Cancel</Button></div>
    </form>
  );
}

// ---------- Purchase orders ----------
export function PurchaseOrders() {
  const { store } = useAuth();
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? '';
  const page = Number(params.get('page') ?? 1);
  const qs = new URLSearchParams({ page: String(page), ...(status && { status }) });
  const q = useQuery({ queryKey: ['purchase-orders', qs.toString()], queryFn: () => api<{ items: Po[]; total: number; limit: number }>(`/purchase-orders?${qs}`), placeholderData: keepPreviousData });
  const pages = q.data ? Math.max(1, Math.ceil(q.data.total / q.data.limit)) : 1;
  return (
    <>
      <PageTitle title="Purchase orders">
        <Link to="/suppliers"><Button variant="secondary">Suppliers</Button></Link>
        <Link to="/purchase-orders/new"><Button>New purchase order</Button></Link>
      </PageTitle>
      <label htmlFor="postatus" className="sr-only">Status</label>
      <Select id="postatus" className="mb-4 w-auto" value={status} onChange={(e) => setParams(e.target.value ? { status: e.target.value } : {})}>
        <option value="">All</option>{['draft', 'ordered', 'partially_received', 'received', 'cancelled'].map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
      </Select>
      <Card className="overflow-x-auto">
        {q.data && !q.data.items.length && <p className="p-6 text-sm text-ink/60">No purchase orders yet.</p>}
        {!!q.data?.items.length && (
          <table className="stack w-full text-sm">
            <thead className="border-b border-line text-left text-xs text-ink/60"><tr><th className="p-3 font-medium">PO</th><th className="font-medium">Supplier</th><th className="font-medium">Date</th><th className="text-right font-medium">Cost</th><th className="p-3 font-medium">Status</th></tr></thead>
            <tbody>
              {q.data.items.map((po) => (
                <tr key={po.id} className="border-b border-line last:border-0 hover:bg-paper">
                  <td className="p-3"><Link to={`/purchase-orders/${po.id}`} className="font-medium hover:underline">PO #{po.number}</Link></td>
                  <td>{po.supplier_name}</td><td>{new Date(po.created_at).toLocaleDateString()}</td>
                  <td className="text-right tabular-nums" data-label="Cost">{formatMoney(po.total_cost, store.currency)}</td><td className="p-3"><PoBadge status={po.status} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      {pages > 1 && (
        <div className="mt-4 flex items-center justify-end gap-3 text-sm">
          <Button variant="secondary" disabled={page <= 1} onClick={() => setParams({ ...(status && { status }), page: String(page - 1) })}>Previous</Button>
          <span>{page} / {pages}</span>
          <Button variant="secondary" disabled={page >= pages} onClick={() => setParams({ ...(status && { status }), page: String(page + 1) })}>Next</Button>
        </div>
      )}
    </>
  );
}

type Line = { variant: FoundVariant; quantity: string; cost: string };

export function NewPurchaseOrder() {
  const suppliers = useSuppliers();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [supplierId, setSupplierId] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [lineError, setLineError] = useState('');
  const add = (v: FoundVariant) => setLines((ls) => (ls.some((l) => l.variant.id === v.id) ? ls : [...ls, { variant: v, quantity: '1', cost: ((v.cost_price ?? 0) / 100).toFixed(2) }]));
  const create = useMutation({
    mutationFn: () => {
      const items = lines.map((l) => ({ variant_id: l.variant.id, quantity: Number(l.quantity), unit_cost: parseMoney(l.cost) }));
      if (items.some((i) => !Number.isInteger(i.quantity) || i.quantity < 1 || i.unit_cost === null)) {
        setLineError('Each line needs a whole quantity of at least 1 and a cost like 250 or 99.50');
        throw new ApiError(400, 'VALIDATION_ERROR', 'Check the item lines');
      }
      setLineError('');
      return send<Po>('POST', '/purchase-orders', { supplier_id: supplierId, notes, items });
    },
    onSuccess: (po) => { qc.invalidateQueries({ queryKey: ['purchase-orders'] }); navigate(`/purchase-orders/${po.id}`); },
  });
  const total = lines.reduce((n, l) => n + (Number(l.quantity) || 0) * (parseMoney(l.cost) ?? 0), 0);
  return (
    <>
      <PageTitle title="New purchase order" />
      <Link to="/purchase-orders" className="mb-4 inline-block text-sm underline">← All purchase orders</Link>
      <Card className="space-y-4 p-5">
        {create.isError && <Alert>{lineError || errMsg(create.error)}</Alert>}
        {suppliers.data && !suppliers.data.items.length ? <Alert tone="amber">Add a supplier first. <Link className="underline" to="/suppliers">Go to suppliers</Link></Alert> : (
          <Field label="Supplier">{(id) => (
            <Select id={id} value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
              <option value="">Choose a supplier</option>{suppliers.data?.items.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          )}</Field>
        )}
        <VariantSearch onPick={add} label="Add items" />
        {lines.length > 0 && (
          <table className="w-full text-sm">
            <caption className="sr-only">Items to order</caption>
            <thead className="text-left text-xs text-ink/60"><tr><th className="py-1 font-medium">Item</th><th className="font-medium">Quantity</th><th className="font-medium">Unit cost (रु)</th><th /></tr></thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={l.variant.id} className="border-t border-line">
                  <td className="py-2 pr-2">{l.variant.product_name}{optionLabel(l.variant) && <span className="text-ink/60">, {optionLabel(l.variant)}</span>}<span className="block text-xs text-ink/50">{l.variant.sku}, {l.variant.quantity} in stock</span></td>
                  <td className="pr-2"><Input aria-label="Quantity" inputMode="numeric" className="w-20" value={l.quantity} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, quantity: e.target.value } : x)))} /></td>
                  <td className="pr-2"><Input aria-label="Unit cost" inputMode="decimal" className="w-28" value={l.cost} onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, cost: e.target.value } : x)))} /></td>
                  <td className="text-right"><Button variant="ghost" onClick={() => setLines(lines.filter((_, j) => j !== i))}>Remove</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <Field label="Notes">{(id) => <Textarea id={id} rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />}</Field>
        <div className="flex items-center justify-between">
          <span className="text-sm">Total cost: <strong className="tabular-nums">{formatMoney(total)}</strong></span>
          <Button disabled={!supplierId || !lines.length || create.isPending} onClick={() => create.mutate()}>Save as draft</Button>
        </div>
      </Card>
    </>
  );
}

export function PurchaseOrderDetail() {
  const { id } = useParams();
  const { store } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['purchase-order', id], queryFn: () => api<Po>(`/purchase-orders/${id}`) });
  const [receiving, setReceiving] = useState<Record<string, string>>({});
  const [key, setKey] = useState(() => crypto.randomUUID()); // one key per receipt: a double click receives once
  const onPo = (po: Po) => { qc.setQueryData(['purchase-order', id], po); qc.invalidateQueries({ queryKey: ['purchase-orders'] }); qc.invalidateQueries({ queryKey: ['products'] }); };
  const act = useMutation({ mutationFn: (action: 'order' | 'cancel') => send<Po>('POST', `/purchase-orders/${id}/${action}`), onSuccess: onPo });
  const receive = useMutation({
    mutationFn: () => send<Po>('POST', `/purchase-orders/${id}/receive`, {
      lines: Object.entries(receiving).filter(([, v]) => Number(v) > 0).map(([item_id, v]) => ({ item_id, quantity: Number(v) })),
    }, { 'Idempotency-Key': key }),
    onSuccess: (po) => { onPo(po); setReceiving({}); setKey(crypto.randomUUID()); },
  });
  if (q.isPending) return <p className="text-sm text-ink/60">Loading…</p>;
  if (q.isError) return <Alert>{errMsg(q.error)}</Alert>;
  const po = q.data;
  const canReceive = po.status === 'ordered' || po.status === 'partially_received';
  const anyReceiving = Object.values(receiving).some((v) => Number(v) > 0);
  const invalid = po.items?.some((i) => {
    const v = receiving[i.id];
    return v !== undefined && v !== '' && (!/^\d+$/.test(v) || Number(v) > i.quantity_ordered - i.quantity_received);
  });
  return (
    <>
      <PageTitle title={`PO #${po.number}`}><PoBadge status={po.status} /></PageTitle>
      <Link to="/purchase-orders" className="mb-4 inline-block text-sm underline">← All purchase orders</Link>
      {(act.isError || receive.isError) && <div className="mb-4"><Alert>{errMsg(act.error ?? receive.error)}</Alert></div>}
      {receive.isSuccess && <div className="mb-4"><Alert tone="green">Stock received and added to inventory</Alert></div>}
      <Card className="mb-4 p-4 text-sm">
        <p className="font-medium">{po.supplier?.name}</p>
        <p className="text-ink/60">{[po.supplier?.contact_name, po.supplier?.phone, po.supplier?.email].filter(Boolean).join(', ')}</p>
        {po.notes && <p className="mt-2 whitespace-pre-line">{po.notes}</p>}
      </Card>
      <Card className="overflow-x-auto p-4">
        <table className="stack w-full text-sm">
          <caption className="sr-only">Items</caption>
          <thead className="text-left text-xs text-ink/60"><tr><th className="py-1 font-medium">Item</th><th className="text-right font-medium">Ordered</th><th className="text-right font-medium">Received</th><th className="text-right font-medium">Unit cost</th>{canReceive && <th className="pl-4 font-medium">Receive now</th>}</tr></thead>
          <tbody>
            {po.items?.map((i) => {
              const left = i.quantity_ordered - i.quantity_received;
              return (
                <tr key={i.id} className="border-t border-line">
                  <td className="py-2">{i.name}<span className="block text-xs text-ink/50">{i.sku}</span></td>
                  <td className="text-right tabular-nums" data-label="Ordered">{i.quantity_ordered}</td>
                  <td className="text-right tabular-nums" data-label="Received">{i.quantity_received}</td>
                  <td className="text-right tabular-nums" data-label="Unit cost">{formatMoney(i.unit_cost, store.currency)}</td>
                  {canReceive && <td className="pl-4" data-label="Receive now">{left > 0 ? (
                    <div className="flex items-center gap-2">
                      <Input aria-label={`Receive ${i.name}`} inputMode="numeric" className="w-20" placeholder="0" value={receiving[i.id] ?? ''} onChange={(e) => setReceiving({ ...receiving, [i.id]: e.target.value })} />
                      <button type="button" className="text-xs underline" onClick={() => setReceiving({ ...receiving, [i.id]: String(left) })}>All {left}</button>
                    </div>
                  ) : <span className="text-xs text-ink/50">Complete</span>}</td>}
                </tr>
              );
            })}
          </tbody>
          <tfoot><tr className="border-t border-line font-semibold"><td className="pt-2" colSpan={3}>Total cost</td><td className="pt-2 text-right tabular-nums">{formatMoney(po.total_cost, store.currency)}</td>{canReceive && <td />}</tr></tfoot>
        </table>
        {invalid && <p className="mt-2 text-sm text-red-700">Enter whole numbers no larger than what is still to come.</p>}
        <div className="mt-5 flex flex-wrap gap-2">
          {po.status === 'draft' && <Button onClick={() => act.mutate('order')} disabled={act.isPending}>Mark as ordered</Button>}
          {canReceive && <Button onClick={() => receive.mutate()} disabled={!anyReceiving || invalid || receive.isPending}>{receive.isPending ? 'Receiving…' : 'Receive stock'}</Button>}
          {(po.status === 'draft' || po.status === 'ordered') && (
            <Button variant="danger" disabled={act.isPending} onClick={() => confirm('Cancel this purchase order?') && act.mutate('cancel')}>Cancel PO</Button>
          )}
        </div>
      </Card>
    </>
  );
}
