import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { BUSINESS_TYPES, layoutFor, ORDER_TYPES, STOREFRONT_LAYOUTS, type BirthdayOffer, type CheckoutSettingsInput, type OrderType, type StorefrontLayout } from '@platform/shared';
import { Alert, Button, Card, Field, Input, Select } from '@platform/ui';
import { api, ApiError, send, type Store } from './api';
import { useAuth } from './main';
import { errMsg } from './sales';

const LAYOUT_INFO: Record<StorefrontLayout, [string, string]> = {
  gallery: ['Gallery', 'Big photos and a page per product with size and colour choices. Suits clothing, beauty and gifts.'],
  shelf: ['Shelf', 'A dense list where customers add items straight from the list. Suits grocery and hardware.'],
  catalogue: ['Catalogue', 'Rows with details and a specifications table. Suits electronics and books.'],
  menu: ['Menu', 'One page of menu sections with options and a note per item. Suits cafes and restaurants.'],
};
const TYPE_LABEL: Record<OrderType, [string, string]> = {
  delivery: ['Delivery', 'Customer gives an address'],
  takeaway: ['Takeaway', 'Customer picks the order up'],
  dine_in: ['Dine-in', 'Customer orders from a table and gives its number'],
};
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const box = 'size-4 accent-accent';

/** Business type, storefront layout and the kinds of order the store takes. */
export function LayoutCard() {
  const { store, setStore } = useAuth();
  const [form, setForm] = useState({ business_type: store.business_type, storefront_layout: store.storefront_layout, order_types: store.order_types });
  const save = useMutation({ mutationFn: () => send<Store>('PATCH', '/store', form), onSuccess: setStore });
  const auto = layoutFor({ business_type: form.business_type });
  const shown = form.storefront_layout ?? auto;
  const toggle = (t: OrderType) => setForm({ ...form, order_types: form.order_types.includes(t) ? form.order_types.filter((x) => x !== t) : [...form.order_types, t] });
  return (
    <Card className="mt-5 max-w-2xl p-6">
      <h2 className="font-semibold">Website layout and orders</h2>
      <form className="mt-4 space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        {save.isSuccess && <Alert tone="green">Saved. Your website uses the {LAYOUT_INFO[shown][0]} layout.</Alert>}
        {save.isError && <Alert>{errMsg(save.error)}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Business type">{(id) => (
            <Select id={id} value={form.business_type} onChange={(e) => setForm({ ...form, business_type: e.target.value })}>
              {BUSINESS_TYPES.map((b) => <option key={b} value={b}>{cap(b)}</option>)}
            </Select>
          )}</Field>
          <Field label="Layout">{(id) => (
            <Select id={id} value={form.storefront_layout ?? ''} onChange={(e) => setForm({ ...form, storefront_layout: (e.target.value || null) as StorefrontLayout | null })}>
              <option value="">Automatic ({LAYOUT_INFO[auto][0]})</option>
              {STOREFRONT_LAYOUTS.map((l) => <option key={l} value={l}>{LAYOUT_INFO[l][0]}</option>)}
            </Select>
          )}</Field>
        </div>
        <p className="text-sm text-ink/70">{LAYOUT_INFO[shown][1]} Colours and fonts still come from your theme.</p>
        <fieldset>
          <legend className="text-sm font-medium">Customers can order for</legend>
          <div className="mt-2 space-y-2">
            {ORDER_TYPES.map((t) => (
              <label key={t} className="flex items-start gap-2 text-sm">
                <input type="checkbox" className={`${box} mt-0.5`} checked={form.order_types.includes(t)} onChange={() => toggle(t)} />
                <span><span className="font-medium">{TYPE_LABEL[t][0]}</span> <span className="text-ink/60">{TYPE_LABEL[t][1]}</span></span>
              </label>
            ))}
          </div>
          {save.error instanceof ApiError && save.error.fields?.order_types && <p className="mt-1 text-xs text-red-700">{save.error.fields.order_types}</p>}
        </fieldset>
        <Button type="submit" disabled={save.isPending || !form.order_types.length}>{save.isPending ? 'Saving…' : 'Save layout and orders'}</Button>
      </form>
    </Card>
  );
}

type CheckoutView = {
  cod: boolean; offered: string[];
  esewa: { enabled: boolean; product_code: string; has_secret: boolean; qr: string };
  khalti: { enabled: boolean; has_secret: boolean; qr: string };
  bank: { enabled: boolean; bank_name: string; account_name: string; account_number: string; note: string; qr: string };
};

/**
 * The store's own scan-to-pay QR (from the bank or the eSewa/Khalti app), uploaded like a product photo, with a
 * preview of what customers see at checkout.
 */
function QrField({ label, value, onChange, caption = 'Scan to pay, or use the details below.', children }: { label: string; value: string; onChange: (url: string) => void; caption?: string; children?: React.ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  async function upload(file?: File) {
    if (!file) return;
    setBusy(true); setFailed('');
    try { onChange((await api<{ url: string }>('/uploads', { method: 'POST', body: file, headers: { 'Content-Type': file.type } })).url); }
    catch (e) { setFailed(errMsg(e)); }
    finally { setBusy(false); }
  }
  return (
    <div className="text-sm">
      <p className="font-medium">{label} QR code (optional)</p>
      <p className="text-xs text-ink/60">The QR you already have from your {label === 'Bank transfer' ? 'bank' : `${label} app`}. Customers can scan it to pay.</p>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <label className="inline-flex h-9 cursor-pointer items-center rounded-md border border-line bg-white px-3 font-medium hover:bg-paper">
          {busy ? 'Uploading…' : value ? 'Replace QR' : 'Upload QR'}
          <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" disabled={busy} onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ''; }} />
        </label>
        {value && <button type="button" className="text-ink/60 underline hover:text-bad" onClick={() => onChange('')}>Remove QR</button>}
      </div>
      {failed && <p className="mt-1 text-xs text-red-700">{failed}</p>}
      {value && (
        <div className="mt-3 rounded-md border border-dashed border-line p-3">
          <p className="mb-2 text-xs text-ink/60">Customers see this at checkout. Check that it scans:</p>
          <div className="flex flex-wrap items-start gap-4">
            <img src={value} alt={`${label} QR code`} className="size-36 rounded border border-line bg-white object-contain p-1" />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="font-medium">{caption}</p>
              {children}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** How website customers pay. Gateway keys are write-only: once saved they are never shown again. */
export function PaymentsCard() {
  const q = useQuery({ queryKey: ['checkout-settings'], queryFn: () => api<CheckoutView>('/store/checkout') });
  return (
    <Card className="mt-5 max-w-2xl p-6">
      <h2 className="font-semibold">How customers pay</h2>
      <p className="mt-1 text-sm text-ink/70">Online payments go straight to your own eSewa or Khalti merchant account. An order paid online is marked paid only after the payment company confirms it.</p>
      {q.isError && <div className="mt-3"><Alert>{errMsg(q.error)}</Alert></div>}
      {q.data && <PaymentsForm view={q.data} />}
    </Card>
  );
}

function PaymentsForm({ view }: { view: CheckoutView }) {
  const qc = useQueryClient();
  const [f, setF] = useState<CheckoutSettingsInput>({
    cod: view.cod, esewa: { enabled: view.esewa.enabled, product_code: view.esewa.product_code, secret_key: '', qr: view.esewa.qr },
    khalti: { enabled: view.khalti.enabled, secret_key: '', qr: view.khalti.qr }, bank: view.bank,
  });
  const save = useMutation({
    // An empty key field means "keep the saved key".
    mutationFn: () => send<CheckoutView>('PUT', '/store/checkout', {
      ...f, esewa: { ...f.esewa, secret_key: f.esewa.secret_key || undefined }, khalti: { ...f.khalti, secret_key: f.khalti.secret_key || undefined },
    }),
    onSuccess: (v) => { qc.setQueryData(['checkout-settings'], v); setF({ ...f, esewa: { ...f.esewa, secret_key: '' }, khalti: { ...f.khalti, secret_key: '' } }); },
  });
  const fields = save.error instanceof ApiError ? save.error.fields ?? {} : {};
  const current = save.data ?? view;
  const keyHint = (saved: boolean) => (saved ? 'A key is saved. Leave empty to keep it.' : 'From your merchant dashboard. Stored encrypted.');
  const toggle = (label: string, checked: boolean, on: (v: boolean) => void) => (
    <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" className={box} checked={checked} onChange={(e) => on(e.target.checked)} />{label}</label>
  );
  return (
    <form className="mt-4 space-y-5" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      {save.isSuccess && <Alert tone="green">Saved. Customers can pay by: {current.offered.map((m) => ({ cod: 'cash on delivery', esewa: 'eSewa', khalti: 'Khalti', bank_transfer: 'bank transfer' })[m]).join(', ')}.</Alert>}
      {save.isError && <Alert>{errMsg(save.error)}</Alert>}

      <div>{toggle('Cash on delivery', f.cod, (cod) => setF({ ...f, cod }))}<p className="ml-6 text-xs text-ink/60">Orders come in as new and wait for you. They never expire.</p></div>

      <div className="space-y-3 border-t border-line pt-4">
        {toggle('eSewa', f.esewa.enabled, (enabled) => setF({ ...f, esewa: { ...f.esewa, enabled } }))}
        {f.esewa.enabled && current.esewa.enabled && !(current.esewa.product_code && current.esewa.has_secret) && (
          <p className="ml-6 text-xs text-ink/70">{current.offered.includes('esewa')
            ? 'No keys saved yet, so eSewa runs in its test sandbox (development only). Add your live keys before launch.'
            : 'Not shown to customers until your merchant code and secret key are saved.'}</p>
        )}
        {f.esewa.enabled && (
          <div className="ml-6 grid gap-3 sm:grid-cols-2">
            <Field label="Merchant (product) code" error={fields['esewa.product_code']}>{(id) => <Input id={id} value={f.esewa.product_code} onChange={(e) => setF({ ...f, esewa: { ...f.esewa, product_code: e.target.value } })} />}</Field>
            <Field label="Secret key" hint={keyHint(current.esewa.has_secret)} error={fields['esewa.secret_key']}>{(id, d) => <Input id={id} aria-describedby={d} type="password" autoComplete="off" value={f.esewa.secret_key} onChange={(e) => setF({ ...f, esewa: { ...f.esewa, secret_key: e.target.value } })} />}</Field>
          </div>
        )}
        {f.esewa.enabled && <div className="ml-6"><QrField label="eSewa" caption="Scan with your app to pay now, or use the button below to pay on their page." value={f.esewa.qr} onChange={(qr) => setF({ ...f, esewa: { ...f.esewa, qr } })}><p className="text-ink/70">Below it: “Pay with eSewa” and “I have paid by scanning the QR”. A payment by QR waits until you press Payment received.</p></QrField></div>}
      </div>

      <div className="space-y-3 border-t border-line pt-4">
        {toggle('Khalti', f.khalti.enabled, (enabled) => setF({ ...f, khalti: { ...f.khalti, enabled } }))}
        {f.khalti.enabled && (
          <div className="ml-6 max-w-sm">
            <Field label="Live secret key" hint={keyHint(current.khalti.has_secret)} error={fields['khalti.secret_key']}>{(id, d) => <Input id={id} aria-describedby={d} type="password" autoComplete="off" value={f.khalti.secret_key} onChange={(e) => setF({ ...f, khalti: { ...f.khalti, secret_key: e.target.value } })} />}</Field>
          </div>
        )}
        {f.khalti.enabled && <div className="ml-6"><QrField label="Khalti" caption="Scan with your app to pay now, or use the button below to pay on their page." value={f.khalti.qr} onChange={(qr) => setF({ ...f, khalti: { ...f.khalti, qr } })}><p className="text-ink/70">Below it: “Pay with Khalti” and “I have paid by scanning the QR”. A payment by QR waits until you press Payment received.</p></QrField></div>}
      </div>

      <div className="space-y-3 border-t border-line pt-4">
        {toggle('Bank transfer', f.bank.enabled, (enabled) => setF({ ...f, bank: { ...f.bank, enabled } }))}
        {f.bank.enabled && (
          <div className="ml-6 space-y-3">
            <p className="text-xs text-ink/60">Customers see these details after ordering. The order waits until you press Payment received; unpaid ones are cancelled after two days.</p>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Bank">{(id) => <Input id={id} value={f.bank.bank_name} onChange={(e) => setF({ ...f, bank: { ...f.bank, bank_name: e.target.value } })} />}</Field>
              <Field label="Account name">{(id) => <Input id={id} value={f.bank.account_name} onChange={(e) => setF({ ...f, bank: { ...f.bank, account_name: e.target.value } })} />}</Field>
              <Field label="Account number" error={fields['bank.account_number']}>{(id) => <Input id={id} inputMode="numeric" value={f.bank.account_number} onChange={(e) => setF({ ...f, bank: { ...f.bank, account_number: e.target.value } })} />}</Field>
              <Field label="Note for customers (optional)">{(id) => <Input id={id} placeholder="Write your order number as the remark" value={f.bank.note} onChange={(e) => setF({ ...f, bank: { ...f.bank, note: e.target.value } })} />}</Field>
            </div>
            <QrField label="Bank transfer" value={f.bank.qr} onChange={(qr) => setF({ ...f, bank: { ...f.bank, qr } })}>
              <p>{f.bank.bank_name || 'Bank'}, {f.bank.account_name || 'account name'}</p>
              <p className="font-semibold tabular-nums">{f.bank.account_number || 'Account number'}</p>
            </QrField>
          </div>
        )}
      </div>
      <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save payment options'}</Button>
    </form>
  );
}

/** Birthday offer: a discount code shown only to a logged-in customer on their birthday. */
export function BirthdayCard() {
  const q = useQuery({ queryKey: ['birthday-offer'], queryFn: () => api<BirthdayOffer>('/store/birthday') });
  return (
    <Card className="mt-5 max-w-2xl p-6">
      <h2 className="font-semibold">Birthday offer</h2>
      <p className="mt-1 text-sm text-ink/70">
        Customers with a website account see a birthday greeting on their birthday. With the offer on, the greeting includes a discount code
        that works only for them, once a year. Accounts newer than 30 days get the greeting but not the code.
      </p>
      {q.isError && <div className="mt-3"><Alert>{errMsg(q.error)}</Alert></div>}
      {q.data && <BirthdayForm view={q.data} />}
    </Card>
  );
}

function BirthdayForm({ view }: { view: BirthdayOffer }) {
  const qc = useQueryClient();
  const [f, setF] = useState(view);
  const save = useMutation({ mutationFn: () => send<BirthdayOffer>('PUT', '/store/birthday', f), onSuccess: (v) => { qc.setQueryData(['birthday-offer'], v); setF(v); } });
  const fields = save.error instanceof ApiError ? save.error.fields ?? {} : {};
  return (
    <form className="mt-4 space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      {save.isSuccess && <Alert tone="green">{save.data.enabled ? `Saved. Birthday customers get ${save.data.percent}% off with ${save.data.code}.` : 'Saved. Birthday customers get the greeting without a code.'}</Alert>}
      {save.isError && <Alert>{errMsg(save.error)}</Alert>}
      <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" className={box} checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} />Give a birthday discount</label>
      {f.enabled && (
        <div className="ml-6 grid gap-3 sm:grid-cols-2">
          <Field label="Code" error={fields.code}>{(id) => <Input id={id} value={f.code} maxLength={20} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} />}</Field>
          <Field label="Discount (%)" error={fields.percent}>{(id) => <Input id={id} type="number" min={1} max={50} value={f.percent} onChange={(e) => setF({ ...f, percent: Number(e.target.value) })} />}</Field>
        </div>
      )}
      <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save birthday offer'}</Button>
    </form>
  );
}
