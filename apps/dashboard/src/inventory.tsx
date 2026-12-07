import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { ADJUST_REASONS, formatMoney, parseMoney } from '@platform/shared';
import { Alert, Badge, Button, Card, Field, Input, Select, Textarea } from '@platform/ui';
import { api, ApiError, download, send } from './api';
import { useJob } from './reports';
import { can, PageTitle, useAuth } from './main';

type Variant = {
  id: string; product_id: string; sku: string; barcode?: string; size?: string; color?: string;
  cost_price?: number; selling_price: number; quantity: number; low_stock_level: number; // cost_price is absent for staff
};
type Product = {
  id: string; name: string; description: string; category: string; images: string[]; online: boolean; status: 'active' | 'archived';
  variants: Variant[]; total_quantity: number; low_stock: boolean;
};
type Movement = { id: string; delta: number; quantity_before: number; quantity_after: number; reason: string; note: string; created_at: string };

const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : e ? 'Could not reach the server' : '');
const fieldErrs = (e: unknown) => (e instanceof ApiError ? e.fields ?? {} : {});
const variantLabel = (v: Pick<Variant, 'size' | 'color'>) => [v.size, v.color].filter(Boolean).join(' / ') || 'Default';

// ---------- List ----------
export function Products() {
  const { user, store } = useAuth();
  const [params, setParams] = useSearchParams();
  const status = params.get('status') ?? 'active';
  const lowStock = params.get('low_stock') === '1';
  const page = Number(params.get('page') ?? 1);
  const [draft, setDraft] = useState(params.get('search') ?? '');
  const qs = new URLSearchParams({ status, page: String(page), ...(lowStock && { low_stock: '1' }), ...(params.get('search') && { search: params.get('search')! }) });
  const q = useQuery({ queryKey: ['products', qs.toString()], queryFn: () => api<{ items: Product[]; total: number; limit: number }>(`/products?${qs}`), placeholderData: keepPreviousData });
  const update = (patch: Record<string, string>) => setParams((p) => { for (const [k, v] of Object.entries(patch)) v ? p.set(k, v) : p.delete(k); return p; });
  const pages = q.data ? Math.max(1, Math.ceil(q.data.total / q.data.limit)) : 1;
  const filter = lowStock ? 'low' : status;

  return (
    <>
      <PageTitle title="Inventory">
        {can(user, 'owner', 'manager') && <>
          <Button variant="secondary" onClick={() => download('/products/export')}>Export CSV</Button>
          <CsvImport />
          <Link to="/products/new"><Button>Add product</Button></Link>
        </>}
      </PageTitle>
      <div className="mb-4 flex flex-wrap gap-2">
        <form role="search" onSubmit={(e) => { e.preventDefault(); update({ search: draft.trim(), page: '' }); }} className="flex-1">
          <label htmlFor="psearch" className="sr-only">Search products</label>
          <Input id="psearch" type="search" placeholder="Search by name" value={draft} onChange={(e) => setDraft(e.target.value)} className="max-w-sm" />
        </form>
        <label htmlFor="pfilter" className="sr-only">Filter</label>
        <Select id="pfilter" className="w-auto" value={filter} onChange={(e) => {
          const v = e.target.value;
          update(v === 'low' ? { low_stock: '1', status: '', page: '' } : { status: v, low_stock: '', page: '' });
        }}>
          <option value="active">Active</option><option value="low">Low stock</option><option value="archived">Archived</option>
        </Select>
      </div>
      {q.isError && <Alert>{errMsg(q.error)}</Alert>}
      <Card className="overflow-hidden">
        {q.data && !q.data.items.length && <p className="p-6 text-sm text-ink/60">No products here yet.</p>}
        <ul className="divide-y divide-line">
          {q.data?.items.map((p) => (
            <li key={p.id}>
              <Link to={`/products/${p.id}`} className="flex items-center gap-4 p-3 hover:bg-paper">
                <div className="size-12 shrink-0 overflow-hidden rounded bg-paper">{p.images[0] && <img src={p.images[0]} alt="" className="size-full object-cover" />}</div>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{p.name}</p>
                  <p className="text-sm text-ink/60">{p.category || 'Uncategorised'}, {p.variants.length} variant{p.variants.length !== 1 && 's'}</p>
                </div>
                <p className="hidden w-28 text-right text-sm tabular-nums text-ink/75 sm:block">{formatMoney(Math.min(...p.variants.map((v) => v.selling_price)), store.currency)}</p>
                <div className="w-20 text-right">
                  <p className="font-semibold tabular-nums">{p.total_quantity}<span className="ml-1 text-xs font-normal text-ink/55">in stock</span></p>
                  <div className="mt-0.5 flex justify-end gap-1">
                    {p.low_stock && <Badge tone="amber">Low</Badge>}
                    {!p.online && <Badge>Hidden</Badge>}
                  </div>
                </div>
              </Link>
            </li>
          ))}
        </ul>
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

// ---------- Create / edit ----------
type VariantDraft = { sku: string; barcode: string; size: string; color: string; cost: string; price: string; quantity: string; low: string };
const emptyVariant: VariantDraft = { sku: '', barcode: '', size: '', color: '', cost: '', price: '', quantity: '0', low: '5' };

/** Draft strings -> API payload. Returns field errors instead when any amount is not valid money / a whole number. */
function toVariantPayload(d: VariantDraft) {
  const cost = parseMoney(d.cost || '0'), price = parseMoney(d.price), qty = Number(d.quantity), low = Number(d.low);
  const errors: Record<string, string> = {};
  if (cost === null) errors.cost = 'Enter an amount like 250 or 99.50';
  if (price === null) errors.price = 'Enter an amount like 250 or 99.50';
  if (!Number.isInteger(qty) || qty < 0) errors.quantity = 'Whole number, 0 or more';
  if (!Number.isInteger(low) || low < 0) errors.low = 'Whole number, 0 or more';
  return {
    errors,
    payload: { sku: d.sku.trim(), barcode: d.barcode.trim() || undefined, size: d.size.trim() || undefined, color: d.color.trim() || undefined, cost_price: cost ?? 0, selling_price: price ?? 0, quantity: qty, low_stock_level: low },
  };
}

export function ProductEdit() {
  const { id } = useParams();
  const { user } = useAuth();
  const editable = can(user, 'owner', 'manager');
  const q = useQuery({ queryKey: ['product', id], queryFn: () => api<Product>(`/products/${id}`), enabled: !!id });
  if (id && q.isPending) return <p className="text-sm text-ink/60">Loading…</p>;
  if (id && q.isError) return <Alert>{errMsg(q.error)}</Alert>;
  return <ProductForm key={q.data?.id ?? 'new'} product={q.data} editable={editable} />;
}

function ProductForm({ product, editable }: { product?: Product; editable: boolean }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [form, setForm] = useState({
    name: product?.name ?? '', category: product?.category ?? '', description: product?.description ?? '',
    images: product?.images ?? [], online: product?.online ?? true,
  });
  const [variants, setVariants] = useState<VariantDraft[]>([{ ...emptyVariant }]);
  const [variantErrors, setVariantErrors] = useState<Record<string, string>[]>([]);
  const payload = () => form;

  const save = useMutation({
    mutationFn: async () => {
      if (product) return send<Product>('PATCH', `/products/${product.id}`, payload());
      const parsed = variants.map(toVariantPayload);
      setVariantErrors(parsed.map((p) => p.errors));
      if (parsed.some((p) => Object.keys(p.errors).length)) throw new ApiError(400, 'VALIDATION_ERROR', 'Check the highlighted variant fields');
      return send<Product>('POST', '/products', { ...payload(), variants: parsed.map((p) => p.payload) });
    },
    onSuccess: (p) => {
      qc.invalidateQueries({ queryKey: ['products'] });
      qc.setQueryData(['product', p.id], p);
      if (!product) navigate(`/products/${p.id}`, { replace: true });
    },
  });
  const archive = useMutation({
    mutationFn: () => send<Product>('PATCH', `/products/${product!.id}`, { status: product!.status === 'active' ? 'archived' : 'active' }),
    onSuccess: (p) => { qc.setQueryData(['product', p.id], p); qc.invalidateQueries({ queryKey: ['products'] }); },
  });
  const fe = fieldErrs(save.error);
  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate(); };

  return (
    <>
      <PageTitle title={product ? product.name : 'New product'}>
        {product && editable && (
          <Button variant="secondary" onClick={() => archive.mutate()} disabled={archive.isPending}>{product.status === 'active' ? 'Archive' : 'Restore'}</Button>
        )}
      </PageTitle>
      <Link to="/products" className="mb-4 inline-block text-sm underline">← All products</Link>
      {product?.status === 'archived' && <div className="mb-4"><Alert tone="amber">Archived: hidden from the website and the active list.</Alert></div>}

      <form onSubmit={submit}>
        <fieldset disabled={!editable} className="space-y-6">
          <Card className="space-y-4 p-5">
            {save.isError && <Alert>{errMsg(save.error)}</Alert>}
            {save.isSuccess && product && <Alert tone="green">Product saved</Alert>}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Name" error={fe.name}>{(i) => <Input id={i} required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}</Field>
              <Field label="Category" error={fe.category}>{(i) => <Input id={i} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} />}</Field>
            </div>
            <Field label="Description">{(i) => <Textarea id={i} rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />}</Field>
            <Photos images={form.images} onChange={(images) => setForm({ ...form, images })} error={Object.entries(fe).find(([k]) => k.startsWith('images'))?.[1]} />
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={form.online} onChange={(e) => setForm({ ...form, online: e.target.checked })} className="size-4 accent-accent" />
              Show on the website
            </label>
          </Card>

          {!product && (
            <Card className="space-y-4 p-5">
              <h2 className="font-semibold">Variants</h2>
              {variants.map((v, i) => (
                <VariantFields key={i} value={v} errors={{ ...variantErrors[i], ...Object.fromEntries(Object.entries(fe).filter(([k]) => k.startsWith(`variants.${i}.`)).map(([k, m]) => [k.split('.')[2] === 'selling_price' ? 'price' : k.split('.')[2], m])) }}
                  onChange={(nv) => setVariants(variants.map((x, j) => (j === i ? nv : x)))}
                  onRemove={variants.length > 1 ? () => setVariants(variants.filter((_, j) => j !== i)) : undefined} withQuantity />
              ))}
              <Button type="button" variant="secondary" onClick={() => setVariants([...variants, { ...emptyVariant }])}>Add another variant</Button>
            </Card>
          )}
          {editable && <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : product ? 'Save product' : 'Create product'}</Button>}
        </fieldset>
      </form>

      {product && <VariantsPanel product={product} editable={editable} />}
    </>
  );
}

function VariantFields({ value: v, errors = {}, onChange, onRemove, withQuantity }: {
  value: VariantDraft; errors?: Record<string, string>; onChange: (v: VariantDraft) => void; onRemove?: () => void; withQuantity?: boolean;
}) {
  const f = (k: keyof VariantDraft, label: string, extra: { hint?: string; inputMode?: 'decimal' | 'numeric' } = {}) => (
    <Field label={label} error={errors[k]} hint={extra.hint}>
      {(i, d) => <Input id={i} aria-describedby={d} aria-invalid={!!errors[k]} inputMode={extra.inputMode} value={v[k]} onChange={(e) => onChange({ ...v, [k]: e.target.value })} />}
    </Field>
  );
  return (
    <div className="grid gap-3 rounded-md border border-line p-3 sm:grid-cols-4">
      {f('sku', 'SKU')}{f('size', 'Size')}{f('color', 'Colour')}{f('barcode', 'Barcode')}
      {f('cost', 'Cost price (रु)', { inputMode: 'decimal' })}{f('price', 'Selling price (रु)', { inputMode: 'decimal' })}
      {withQuantity && f('quantity', 'Opening stock', { inputMode: 'numeric' })}{f('low', 'Low-stock alert at', { inputMode: 'numeric' })}
      {onRemove && <div className="sm:col-span-4"><Button type="button" variant="ghost" onClick={onRemove}>Remove variant</Button></div>}
    </div>
  );
}

// ---------- Variants, stock adjustments, history ----------
function VariantsPanel({ product, editable }: { product: Product; editable: boolean }) {
  const { store } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState<{ id: string; mode: 'adjust' | 'edit' | 'history' } | null>(null);
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<VariantDraft>({ ...emptyVariant });
  const [draftErrors, setDraftErrors] = useState<Record<string, string>>({});
  const refresh = () => { qc.invalidateQueries({ queryKey: ['product', product.id] }); qc.invalidateQueries({ queryKey: ['products'] }); };
  const add = useMutation({
    mutationFn: () => {
      const { errors, payload } = toVariantPayload(draft);
      setDraftErrors(errors);
      if (Object.keys(errors).length) throw new ApiError(400, 'VALIDATION_ERROR', 'Check the highlighted fields');
      return send('POST', `/products/${product.id}/variants`, payload);
    },
    onSuccess: () => { setAdding(false); setDraft({ ...emptyVariant }); refresh(); },
  });
  const toggle = (id: string, mode: 'adjust' | 'edit' | 'history') => setOpen(open?.id === id && open.mode === mode ? null : { id, mode });

  return (
    <Card className="mt-6 overflow-hidden">
      <div className="flex items-center justify-between border-b border-line p-4">
        <h2 className="font-semibold">Variants and stock</h2>
        {editable && !adding && <Button variant="secondary" onClick={() => setAdding(true)}>Add variant</Button>}
      </div>
      {adding && (
        <div className="space-y-3 border-b border-line p-4">
          {add.isError && <Alert>{errMsg(add.error)}</Alert>}
          <VariantFields value={draft} errors={{ ...draftErrors, ...fieldErrs(add.error) }} onChange={setDraft} withQuantity />
          <div className="flex gap-2">
            <Button onClick={() => add.mutate()} disabled={add.isPending}>Save variant</Button>
            <Button variant="ghost" onClick={() => setAdding(false)}>Cancel</Button>
          </div>
        </div>
      )}
      <ul className="divide-y divide-line">
        {product.variants.map((v) => (
          <li key={v.id} className="p-4">
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
              <div className="min-w-40 flex-1">
                <p className="font-medium">{variantLabel(v)}</p>
                <p className="text-xs text-ink/60">SKU {v.sku}{v.barcode && `, ${v.barcode}`}, {formatMoney(v.selling_price, store.currency)}{v.cost_price !== undefined && ` (cost ${formatMoney(v.cost_price, store.currency)})`}</p>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-lg font-semibold tabular-nums">{v.quantity}</span>
                {v.quantity <= v.low_stock_level && <Badge tone={v.quantity === 0 ? 'red' : 'amber'}>{v.quantity === 0 ? 'Out' : 'Low'}</Badge>}
              </div>
              <div className="flex gap-1">
                {editable && <Button variant="secondary" onClick={() => toggle(v.id, 'adjust')} aria-expanded={open?.id === v.id && open.mode === 'adjust'}>Adjust stock</Button>}
                {editable && <Button variant="ghost" onClick={() => toggle(v.id, 'edit')}>Edit</Button>}
                <Button variant="ghost" onClick={() => toggle(v.id, 'history')}>History</Button>
              </div>
            </div>
            {open?.id === v.id && open.mode === 'adjust' && <AdjustForm variant={v} onDone={() => { setOpen({ id: v.id, mode: 'history' }); refresh(); }} />}
            {open?.id === v.id && open.mode === 'edit' && <EditVariant variant={v} onDone={() => { setOpen(null); refresh(); }} />}
            {open?.id === v.id && open.mode === 'history' && <History variantId={v.id} />}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function AdjustForm({ variant, onDone }: { variant: Variant; onDone: () => void }) {
  const [type, setType] = useState<'delta' | 'set'>('delta');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState<string>('received');
  const [note, setNote] = useState('');
  // One key per form instance: a double-click or a network retry applies the adjustment once.
  const [key] = useState(() => crypto.randomUUID());
  const n = Number(amount);
  const valid = amount !== '' && Number.isInteger(n) && (type === 'set' ? n >= 0 : n !== 0);
  const m = useMutation({
    mutationFn: () => send('POST', `/variants/${variant.id}/adjustments`, type === 'set' ? { type, amount: n, reason: 'recount', note } : { type, amount: n, reason, note }, { 'Idempotency-Key': key }),
    onSuccess: onDone,
  });
  return (
    <form className="mt-3 grid gap-3 rounded-md bg-paper p-3 sm:grid-cols-[auto_8rem_10rem_1fr_auto] sm:items-end" onSubmit={(e) => { e.preventDefault(); if (valid) m.mutate(); }}>
      <Field label="Change">{(i) => (
        <Select id={i} value={type} onChange={(e) => setType(e.target.value as 'delta' | 'set')}>
          <option value="delta">Add / remove</option><option value="set">Recount (set to)</option>
        </Select>
      )}</Field>
      <Field label={type === 'set' ? 'New count' : 'Amount (+/−)'} hint={type === 'delta' && valid ? `${variant.quantity} → ${variant.quantity + n}` : undefined}>
        {(i, d) => <Input id={i} aria-describedby={d} inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={type === 'set' ? '0' : '-2'} />}
      </Field>
      {type === 'delta' ? (
        <Field label="Reason">{(i) => (
          <Select id={i} value={reason} onChange={(e) => setReason(e.target.value)}>
            {ADJUST_REASONS.filter((r) => r !== 'recount').map((r) => <option key={r} value={r}>{r[0].toUpperCase() + r.slice(1)}</option>)}
          </Select>
        )}</Field>
      ) : <div />}
      <Field label="Note (optional)">{(i) => <Input id={i} value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />}</Field>
      <Button type="submit" disabled={!valid || m.isPending}>Save</Button>
      {m.isError && <div className="sm:col-span-5"><Alert>{errMsg(m.error)}</Alert></div>}
    </form>
  );
}

function EditVariant({ variant: v, onDone }: { variant: Variant; onDone: () => void }) {
  const [draft, setDraft] = useState<VariantDraft>({
    sku: v.sku, barcode: v.barcode ?? '', size: v.size ?? '', color: v.color ?? '',
    cost: v.cost_price === undefined ? '' : (v.cost_price / 100).toFixed(2), price: (v.selling_price / 100).toFixed(2), quantity: String(v.quantity), low: String(v.low_stock_level),
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const m = useMutation({
    mutationFn: () => {
      const { errors: e, payload } = toVariantPayload(draft);
      setErrors(e);
      if (Object.keys(e).length) throw new ApiError(400, 'VALIDATION_ERROR', 'Check the highlighted fields');
      const { quantity: _q, ...rest } = payload; // quantity only changes through adjustments
      return send('PATCH', `/variants/${v.id}`, rest);
    },
    onSuccess: onDone,
  });
  return (
    <div className="mt-3 space-y-3">
      {m.isError && <Alert>{errMsg(m.error)}</Alert>}
      <VariantFields value={draft} errors={{ ...errors, ...fieldErrs(m.error) }} onChange={setDraft} />
      <Button onClick={() => m.mutate()} disabled={m.isPending}>Save variant</Button>
    </div>
  );
}

function History({ variantId }: { variantId: string }) {
  const q = useQuery({ queryKey: ['movements', variantId], queryFn: () => api<{ items: Movement[] }>(`/variants/${variantId}/movements?limit=20`) });
  if (q.isPending) return <p className="mt-3 text-sm text-ink/60">Loading…</p>;
  if (!q.data?.items.length) return <p className="mt-3 text-sm text-ink/60">No stock changes yet.</p>;
  return (
    <table className="stack mt-3 w-full text-sm">
      <caption className="sr-only">Stock history</caption>
      <thead className="text-left text-xs text-ink/60"><tr><th className="py-1 font-medium">When</th><th className="font-medium">Reason</th><th className="text-right font-medium">Change</th><th className="text-right font-medium">Count</th><th className="pl-4 font-medium">Note</th></tr></thead>
      <tbody>
        {q.data.items.map((m) => (
          <tr key={m.id} className="border-t border-line">
            <td className="py-1.5">{new Date(m.created_at).toLocaleString()}</td>
            <td className="capitalize">{m.reason}</td>
            <td className={`text-right tabular-nums ${m.delta < 0 ? 'text-red-700' : 'text-emerald-700'}`} data-label="Change">{m.delta > 0 ? `+${m.delta}` : m.delta}</td>
            <td className="text-right tabular-nums" data-label="Count">{m.quantity_before} → {m.quantity_after}</td>
            <td className="pl-4 text-ink/70">{m.note}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Upload a product CSV; it is processed in the background and the result is shown when done. */
function CsvImport() {
  const qc = useQueryClient();
  const [jobId, setJobId] = useState<string | null>(null);
  const upload = useMutation({
    mutationFn: async (file: File) => api<{ id: string }>('/products/import', { method: 'POST', body: await file.text(), headers: { 'Content-Type': 'text/csv' } }),
    onSuccess: (j) => setJobId(j.id),
  });
  const job = useJob(jobId);
  const s = job.data?.summary as { created: number; updated: number; failed: number; errors: { row: number; message: string }[] } | undefined;
  const busy = upload.isPending || job.data?.status === 'queued' || job.data?.status === 'running';
  useEffect(() => { if (job.data?.status === 'done') qc.invalidateQueries({ queryKey: ['products'] }); }, [job.data?.status, qc]);
  return (
    <div className="relative">
      <label className={`inline-flex h-9 cursor-pointer items-center rounded-md bg-white px-3.5 text-sm font-medium ring-1 ring-line hover:bg-paper focus-within:outline-2 focus-within:outline-accent ${busy ? 'pointer-events-none opacity-50' : ''}`}>
        {busy ? 'Importing…' : 'Import CSV'}
        <input type="file" accept=".csv,text/csv" className="sr-only" disabled={busy}
          onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate(f); e.target.value = ''; }} />
      </label>
      {(upload.isError || job.data?.status === 'failed' || s) && (
        <div className="absolute right-0 z-10 mt-2 w-80 rounded-md border border-line bg-white p-3 text-sm shadow-lg" role="status">
          {upload.isError && <p className="text-red-700">{errMsg(upload.error)}</p>}
          {job.data?.status === 'failed' && <p className="text-red-700">{job.data.error}</p>}
          {s && <>
            <p><strong>{s.created}</strong> added, <strong>{s.updated}</strong> updated{s.failed > 0 && <>, <strong className="text-red-700">{s.failed}</strong> skipped</>}.</p>
            {s.errors.length > 0 && <ul className="mt-2 max-h-40 list-disc overflow-auto pl-4 text-xs text-ink/70">{s.errors.map((e) => <li key={e.row}>Row {e.row}: {e.message}</li>)}</ul>}
          </>}
          <button className="mt-2 text-xs underline" onClick={() => { setJobId(null); upload.reset(); }}>Close</button>
          <p className="mt-2 text-xs text-ink/50">Columns: name, sku, selling_price required; category, description, barcode, size, color, cost_price, quantity, low_stock_level, online, image_url optional.</p>
        </div>
      )}
    </div>
  );
}

// ---------- Photos ----------
const MAX_PHOTOS = 8;
const WEB_ADDRESS = /^https?:\/\/\S+$/;
/** Upload from the phone or computer (resized on the server), or paste a web address. The first photo is the main one. */
function Photos({ images, onChange, error }: { images: string[]; onChange: (v: string[]) => void; error?: string }) {
  const [busy, setBusy] = useState(0);
  const [failed, setFailed] = useState('');
  const [link, setLink] = useState('');
  // shortcut: a photo uploaded and then abandoned (form never saved) stays in storage; add a sweep if that ever adds up.
  async function add(files: FileList | null) {
    setFailed('');
    let next = images;
    for (const file of [...(files ?? [])].slice(0, MAX_PHOTOS - images.length)) {
      setBusy((n) => n + 1);
      try {
        const r = await api<{ url: string }>('/uploads', { method: 'POST', body: file, headers: { 'Content-Type': file.type } });
        next = [...next, r.url];
        onChange(next);
      } catch (e) {
        setFailed(`${file.name}: ${errMsg(e)}`);
      } finally { setBusy((n) => n - 1); }
    }
  }
  return (
    <div>
      <p className="mb-1.5 text-sm font-medium">Photos</p>
      {images.length > 0 && (
        <ul className="mb-3 flex flex-wrap gap-3">
          {images.map((u, i) => (
            <li key={u} className="w-24">
              <img src={u} alt={`Photo ${i + 1}`} className="size-24 rounded border border-line bg-paper object-cover" />
              <div className="mt-1 flex justify-between text-xs">
                {i === 0 ? <span className="text-ink/60">Main</span>
                  : <button type="button" className="text-accent hover:underline" onClick={() => onChange([u, ...images.filter((x) => x !== u)])}>Make main</button>}
                <button type="button" className="text-ink/60 hover:text-bad" aria-label={`Remove photo ${i + 1}`} onClick={() => onChange(images.filter((x) => x !== u))}>Remove</button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {images.length < MAX_PHOTOS && (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex h-10 cursor-pointer items-center rounded border border-line bg-white px-3 text-sm font-medium focus-within:outline-2 focus-within:outline-accent hover:bg-paper sm:h-9">
              {busy ? 'Uploading…' : 'Add photos'}
              <input type="file" accept="image/jpeg,image/png,image/webp" multiple className="sr-only" disabled={busy > 0} onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
            </label>
            <span className="text-xs text-ink/60">JPEG, PNG or WebP, up to {MAX_PHOTOS} photos</span>
          </div>
          <div className="mt-3 flex max-w-lg gap-2">
            <Input aria-label="Image web address" placeholder="Or paste an image address (https://…)" value={link} onChange={(e) => setLink(e.target.value)} />
            <Button type="button" variant="secondary" disabled={!WEB_ADDRESS.test(link.trim())} onClick={() => { onChange([...images, link.trim()]); setLink(''); }}>Add</Button>
          </div>
        </>
      )}
      {(failed || error) && <p className="mt-2 text-sm text-bad">{failed || error}</p>}
    </div>
  );
}
