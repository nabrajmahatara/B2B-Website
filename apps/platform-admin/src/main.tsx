import { keepPreviousData, QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, StrictMode, useContext, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, NavLink, Outlet, Route, Routes, useNavigate, useParams, useSearchParams } from 'react-router';
import { COLOR_KEYS, EFFECTS, FEATURES, FONTS, formatMoney, parseMoney, type ThemeInput } from '@platform/shared';
import { Alert, Badge, Button, Card, Field, Input, Select, Textarea } from '@platform/ui';
import { api, ApiError, errMsg, refresh, send, setOnExpired, setToken, type Admin, type Session } from './api';
import './index.css';

const npr = (paisa: number) => formatMoney(paisa, 'NPR');
const date = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const TONE: Record<string, 'neutral' | 'green' | 'amber' | 'red'> = { trialing: 'amber', active: 'green', past_due: 'red', read_only: 'red', suspended: 'red', cancelled: 'neutral' };
const StatusBadge = ({ status }: { status: string }) => <Badge tone={TONE[status] ?? 'neutral'}>{status.replace('_', ' ')}</Badge>;
function Title({ title, children }: { title: string; children?: ReactNode }) {
  useEffect(() => { document.title = `${title} · Platform admin`; }, [title]);
  return <div className="mb-6 flex flex-wrap items-center justify-between gap-3"><h1 className="text-2xl font-semibold tracking-tight">{title}</h1><div className="flex gap-2">{children}</div></div>;
}

// ---------- Session ----------
const AuthCtx = createContext<{ admin: Admin; logout: () => void }>(null!);
const useAuth = () => useContext(AuthCtx);

function RequireSession({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const navigate = useNavigate();
  const qc = useQueryClient();
  useEffect(() => {
    setOnExpired(() => { setSession(null); qc.clear(); });
    refresh().then(setSession);
  }, [qc]);
  if (session === undefined) return <div className="p-10 text-sm text-ink/60">Loading…</div>;
  if (!session) return <Navigate to="/login" replace />;
  const logout = async () => { await send('POST', '/auth/logout').catch(() => {}); setToken(null); qc.clear(); navigate('/login'); };
  return <AuthCtx.Provider value={{ admin: session.admin, logout }}>{children}</AuthCtx.Provider>;
}

function Login() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const navigate = useNavigate();
  const login = useMutation({ mutationFn: () => send<Session>('POST', '/auth/login', { email, password }), onSuccess: (s) => { setToken(s.access_token); navigate('/', { replace: true }); } });
  const submit = (e: FormEvent) => { e.preventDefault(); login.mutate(); };
  return (
    <div className="grid min-h-screen place-items-center bg-paper p-4 font-sans text-ink">
      <Card className="w-full max-w-sm p-6">
        <h1 className="text-xl font-semibold">Platform admin</h1>
        <form onSubmit={submit} className="mt-6 space-y-4">
          {login.isError && <Alert>{errMsg(login.error)}</Alert>}
          <Field label="Email">{(id) => <Input id={id} type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
          <Field label="Password">{(id) => <Input id={id} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
          <Button type="submit" className="w-full" disabled={login.isPending}>{login.isPending ? 'Logging in…' : 'Log in'}</Button>
        </form>
      </Card>
    </div>
  );
}

function Layout() {
  const { admin, logout } = useAuth();
  const link = ({ isActive }: { isActive: boolean }) => `block rounded-md px-3 py-2 text-sm ${isActive ? 'bg-ink text-paper' : 'text-ink/80 hover:bg-ink/5'}`;
  const nav = [['/', 'Overview'], ['/stores', 'Stores'], ['/plans', 'Plans'], ['/support', 'Support'], ['/templates', 'Starter themes']];
  return (
    <div className="min-h-screen bg-paper font-sans text-ink md:grid md:grid-cols-[200px_1fr]">
      <aside className="border-b border-line bg-white md:min-h-screen md:border-b-0 md:border-r">
        <div className="flex items-center justify-between px-4 py-4 md:block">
          <p className="font-semibold">Platform admin</p>
          <Button variant="ghost" className="md:hidden" onClick={logout}>Log out</Button>
        </div>
        <nav aria-label="Admin" className="flex gap-1 overflow-x-auto px-3 pb-3 md:block md:space-y-1">
          {nav.map(([to, label]) => <NavLink key={to} to={to} end={to === '/'} className={link}>{label}</NavLink>)}
        </nav>
        <div className="hidden px-4 pt-6 md:block"><p className="text-xs text-ink/60">{admin.email}</p><button onClick={logout} className="mt-1 text-xs underline">Log out</button></div>
      </aside>
      <main className="mx-auto w-full max-w-6xl p-4 md:p-8"><Outlet /></main>
    </div>
  );
}

// ---------- Overview ----------
type Revenue = {
  mrr: number; by_status: Record<string, number>; new_stores_this_month: number; cancelled_this_month: number; collected_this_month: number;
  payments_this_month: number; open_support_requests: number;
  failed_payments: { id: string; store: { id: string; name: string; subdomain: string } | null; provider: string; amount: number; reason?: string; created_at: string }[];
  overdue_stores: { id: string; name: string; subdomain: string; status: string }[];
};
function Overview() {
  const q = useQuery({ queryKey: ['revenue'], queryFn: () => api<Revenue>('/revenue') });
  if (q.isError) return <Alert>{errMsg(q.error)}</Alert>;
  const r = q.data;
  const stat = (label: string, value: ReactNode, to?: string) => (
    <Card className="p-4"><p className="text-sm text-ink/60">{label}</p><p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>{to && <Link to={to} className="text-xs underline">View</Link>}</Card>
  );
  return (
    <>
      <Title title="Overview" />
      {r && (
        <>
          <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
            {stat('Monthly recurring revenue', npr(r.mrr))}
            {stat('Collected this month', npr(r.collected_this_month))}
            {stat('New stores this month', r.new_stores_this_month, '/stores')}
            {stat('Cancelled this month', r.cancelled_this_month, '/stores?status=cancelled')}
          </div>
          <div className="mb-6 flex flex-wrap gap-2 text-sm">
            {Object.entries(r.by_status).map(([s, n]) => <Link key={s} to={`/stores?status=${s}`} className="rounded-md border border-line bg-white px-3 py-1.5 hover:bg-ink/5"><StatusBadge status={s} /> <span className="tabular-nums">{n}</span></Link>)}
            <Link to="/support" className="rounded-md border border-line bg-white px-3 py-1.5 hover:bg-ink/5">Open support requests: {r.open_support_requests}</Link>
          </div>
          <div className="grid gap-5 lg:grid-cols-2">
            <Card className="overflow-x-auto">
              <h2 className="border-b border-line p-3 font-semibold">Failed payments (30 days)</h2>
              {!r.failed_payments.length ? <p className="p-4 text-sm text-ink/60">None.</p> : (
                <table className="w-full text-sm"><tbody>{r.failed_payments.map((p) => (
                  <tr key={p.id} className="border-b border-line last:border-0">
                    <td className="p-3">{p.store ? <Link className="hover:underline" to={`/stores/${p.store.id}`}>{p.store.name}</Link> : '—'}</td>
                    <td>{p.provider}</td><td className="tabular-nums">{npr(p.amount)}</td><td className="text-xs text-ink/60">{p.reason}</td><td className="p-3 text-right">{date(p.created_at)}</td>
                  </tr>
                ))}</tbody></table>
              )}
            </Card>
            <Card className="overflow-x-auto">
              <h2 className="border-b border-line p-3 font-semibold">Overdue stores</h2>
              {!r.overdue_stores.length ? <p className="p-4 text-sm text-ink/60">None.</p> : (
                <ul>{r.overdue_stores.map((s) => (
                  <li key={s.id} className="flex justify-between border-b border-line p-3 text-sm last:border-0"><Link className="hover:underline" to={`/stores/${s.id}`}>{s.name}</Link><StatusBadge status={s.status} /></li>
                ))}</ul>
              )}
            </Card>
          </div>
        </>
      )}
    </>
  );
}

// ---------- Stores ----------
type StoreRow = { id: string; name: string; subdomain: string; status: string; suspended_by_admin: boolean; plan: string; interval?: string; paid_until: string | null; created_at: string; last_active_at: string | null; delete_after: string | null };
const STATUSES = ['trialing', 'active', 'past_due', 'read_only', 'suspended', 'cancelled'];
function Stores() {
  const [params, setParams] = useSearchParams();
  const page = Number(params.get('page') ?? 1);
  const status = params.get('status') ?? '';
  const search = params.get('search') ?? '';
  const [draft, setDraft] = useState(search);
  const qs = new URLSearchParams({ page: String(page), ...(status && { status }), ...(search && { search }) });
  const q = useQuery({ queryKey: ['stores', qs.toString()], queryFn: () => api<{ items: StoreRow[]; total: number; limit: number }>(`/stores?${qs}`), placeholderData: keepPreviousData });
  const pages = q.data ? Math.max(1, Math.ceil(q.data.total / q.data.limit)) : 1;
  const set = (p: Record<string, string>) => setParams(Object.fromEntries(Object.entries({ status, search, ...p }).filter(([, v]) => v)));
  return (
    <>
      <Title title="Stores" />
      <form role="search" className="mb-4 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); set({ search: draft.trim(), page: '' }); }}>
        <label htmlFor="ssearch" className="sr-only">Search stores</label>
        <Input id="ssearch" type="search" placeholder="Name or subdomain" value={draft} onChange={(e) => setDraft(e.target.value)} className="max-w-xs" />
        <label htmlFor="sstatus" className="sr-only">Status</label>
        <Select id="sstatus" className="w-44" value={status} onChange={(e) => set({ status: e.target.value, page: '' })}>
          <option value="">All statuses</option>{STATUSES.map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
        </Select>
      </form>
      {q.isError && <Alert>{errMsg(q.error)}</Alert>}
      <Card className="overflow-x-auto">
        {q.data && !q.data.items.length && <p className="p-6 text-sm text-ink/60">No stores found.</p>}
        {!!q.data?.items.length && (
          <table className="w-full text-sm">
            <thead className="border-b border-line text-left text-xs text-ink/60"><tr><th className="p-3 font-medium">Store</th><th className="font-medium">Plan</th><th className="font-medium">Status</th><th className="font-medium">Paid until</th><th className="font-medium">Signed up</th><th className="p-3 font-medium">Last active</th></tr></thead>
            <tbody>{q.data.items.map((s) => (
              <tr key={s.id} className="border-b border-line last:border-0 hover:bg-paper">
                <td className="p-3"><Link to={`/stores/${s.id}`} className="font-medium hover:underline">{s.name}</Link><span className="block text-xs text-ink/60">{s.subdomain}</span></td>
                <td>{s.plan}{s.interval === 'annual' && <span className="text-xs text-ink/60"> · yearly</span>}</td>
                <td><StatusBadge status={s.status} />{s.suspended_by_admin && <span className="block text-xs text-red-700">by admin</span>}</td>
                <td>{date(s.paid_until)}</td><td>{date(s.created_at)}</td><td className="p-3">{date(s.last_active_at)}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </Card>
      {pages > 1 && (
        <div className="mt-4 flex items-center justify-end gap-3 text-sm">
          <Button variant="secondary" disabled={page <= 1} onClick={() => set({ page: String(page - 1) })}>Previous</Button><span>{page} / {pages}</span>
          <Button variant="secondary" disabled={page >= pages} onClick={() => set({ page: String(page + 1) })}>Next</Button>
        </div>
      )}
    </>
  );
}

type Detail = {
  store: { id: string; name: string; subdomain: string; business_type: string; status: string; status_reason: string; suspended_by_admin: boolean; created_at: string; last_active_at: string | null; trial_ends_at: string; delete_after: string | null; contact: { email: string; phone: string; address: string } };
  owner: { name: string; email: string } | null;
  subscription: { plan: { id: string; name: string }; interval: string; current_period_end: string; past_due_since: string | null; cancel_at_period_end: boolean };
  usage: Record<string, number>; limits: Record<string, number | null>;
  invoices: { id: string; number: number; amount: number; status: string; period_start: string; paid_at?: string }[];
  payments: { id: string; provider: string; amount: number; status: string; failure_reason?: string; created_at: string }[];
};
function StoreDetail() {
  const { id } = useParams();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['store', id], queryFn: () => api<Detail>(`/stores/${id}`) });
  const act = useMutation({
    mutationFn: (v: { action: string; body?: unknown }) => send<Detail>('POST', `/stores/${id}/${v.action}`, v.body ?? {}),
    onSuccess: (d) => { qc.setQueryData(['store', id], d); qc.invalidateQueries({ queryKey: ['stores'] }); qc.invalidateQueries({ queryKey: ['revenue'] }); },
  });
  if (q.isPending) return <p className="text-sm text-ink/60">Loading…</p>;
  if (q.isError) return <Alert>{errMsg(q.error)}</Alert>;
  const { store: s, subscription: sub, owner } = q.data;
  const suspend = () => { const reason = prompt('Reason for suspending (shown in the log):'); if (reason?.trim()) act.mutate({ action: 'suspend', body: { reason } }); };
  const del = () => {
    const confirm = prompt(`This closes the store now and deletes all its data after 30 days. Type the subdomain (${s.subdomain}) to confirm:`);
    if (confirm) act.mutate({ action: 'delete', body: { confirm } });
  };
  return (
    <>
      <Title title={s.name}>
        {s.status !== 'suspended' && s.status !== 'cancelled' && <Button variant="secondary" disabled={act.isPending} onClick={suspend}>Suspend</Button>}
        {(['suspended', 'cancelled'].includes(s.status) || s.suspended_by_admin) && <Button disabled={act.isPending} onClick={() => act.mutate({ action: 'reactivate' })}>Reactivate</Button>}
        {!(s.status === 'cancelled' && s.delete_after) && <Button variant="ghost" disabled={act.isPending} onClick={del}>Delete…</Button>}
      </Title>
      <Link to="/stores" className="mb-4 inline-block text-sm underline">← All stores</Link>
      {act.isError && <div className="mb-4"><Alert>{errMsg(act.error)}</Alert></div>}
      {s.delete_after && <div className="mb-4"><Alert>Data will be deleted on {date(s.delete_after)} unless the store is reactivated or pays.</Alert></div>}
      <div className="mb-5 grid gap-4 lg:grid-cols-3">
        <Card className="p-4 text-sm">
          <p className="text-ink/60">Store</p>
          <p className="font-medium">{s.subdomain}</p>
          <p className="mt-2"><StatusBadge status={s.status} /> {s.status_reason && <span className="text-xs text-ink/60">{s.status_reason}</span>}</p>
          <p className="mt-2 text-ink/70">Signed up {date(s.created_at)} · last active {date(s.last_active_at)}</p>
          <p className="text-ink/70">{s.business_type}</p>
        </Card>
        <Card className="p-4 text-sm">
          <p className="text-ink/60">Owner</p>
          <p className="font-medium">{owner?.name ?? '—'}</p><p>{owner?.email}</p><p>{s.contact.phone}</p>
        </Card>
        <Card className="p-4 text-sm">
          <p className="text-ink/60">Subscription</p>
          <p className="font-medium">{sub.plan.name} · {sub.interval === 'annual' ? 'yearly' : 'monthly'}</p>
          <p>Period ends {date(sub.current_period_end)}{sub.cancel_at_period_end && ' (cancelling)'}</p>
          {sub.past_due_since && <p className="text-red-700">Overdue since {date(sub.past_due_since)}</p>}
          <p className="mt-2 text-ink/70">{Object.entries(q.data.usage).filter(([k]) => k !== 'storage_mb').map(([k, v]) => `${k}: ${v}/${q.data.limits[k] ?? '∞'}`).join(' · ')}</p>
        </Card>
      </div>
      <div className="grid gap-5 lg:grid-cols-2">
        <Card className="overflow-x-auto">
          <h2 className="border-b border-line p-3 font-semibold">Invoices</h2>
          <table className="w-full text-sm"><tbody>{q.data.invoices.map((i) => (
            <tr key={i.id} className="border-b border-line last:border-0"><td className="p-3">#{i.number}</td><td>{date(i.period_start)}</td><td className="tabular-nums">{npr(i.amount)}</td><td className="p-3 text-right"><Badge tone={i.status === 'paid' ? 'green' : i.status === 'open' ? 'amber' : 'neutral'}>{i.status}</Badge></td></tr>
          ))}</tbody></table>
          {!q.data.invoices.length && <p className="p-4 text-sm text-ink/60">None.</p>}
        </Card>
        <Card className="overflow-x-auto">
          <h2 className="border-b border-line p-3 font-semibold">Payments</h2>
          <table className="w-full text-sm"><tbody>{q.data.payments.map((p) => (
            <tr key={p.id} className="border-b border-line last:border-0"><td className="p-3">{date(p.created_at)}</td><td>{p.provider}</td><td className="tabular-nums">{npr(p.amount)}</td><td className="p-3 text-right"><Badge tone={p.status === 'paid' ? 'green' : p.status === 'failed' ? 'red' : 'amber'}>{p.status}</Badge>{p.failure_reason && <span className="block text-xs text-ink/60">{p.failure_reason}</span>}</td></tr>
          ))}</tbody></table>
          {!q.data.payments.length && <p className="p-4 text-sm text-ink/60">None.</p>}
        </Card>
      </div>
    </>
  );
}

// ---------- Plans ----------
type Limits = { products: number | null; staff: number | null; themes: number | null; storage_mb: number | null };
type Plan = { id: string; code: string; name: string; description: string; monthly_price: number; annual_price: number; limits: Limits; features: string[]; status: 'active' | 'archived'; sort: number; stores: number };
const LIMITS: [keyof Limits, string][] = [['products', 'Products'], ['staff', 'Staff accounts'], ['themes', 'Themes'], ['storage_mb', 'Storage (MB)']];
function Plans() {
  const q = useQuery({ queryKey: ['plans'], queryFn: () => api<{ items: Plan[] }>('/plans') });
  const [editing, setEditing] = useState<Plan | 'new' | null>(null);
  return (
    <>
      <Title title="Plans">{!editing && <Button onClick={() => setEditing('new')}>New plan</Button>}</Title>
      {editing && <Card className="mb-5 p-5"><PlanForm plan={editing === 'new' ? undefined : editing} onDone={() => setEditing(null)} /></Card>}
      <Card className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="border-b border-line text-left text-xs text-ink/60"><tr><th className="p-3 font-medium">Plan</th><th className="font-medium">Monthly</th><th className="font-medium">Yearly</th><th className="font-medium">Limits</th><th className="font-medium">Stores</th><th className="p-3" /></tr></thead>
          <tbody>{q.data?.items.map((p) => (
            <tr key={p.id} className="border-b border-line last:border-0">
              <td className="p-3"><span className="font-medium">{p.name}</span> {p.status === 'archived' && <Badge>archived</Badge>}<span className="block text-xs text-ink/60">{p.code} · {p.features.join(', ') || 'no extra features'}</span></td>
              <td className="tabular-nums">{npr(p.monthly_price)}</td><td className="tabular-nums">{npr(p.annual_price)}</td>
              <td className="text-xs">{LIMITS.map(([k]) => `${k} ${p.limits[k] ?? '∞'}`).join(' · ')}</td><td className="tabular-nums">{p.stores}</td>
              <td className="p-3 text-right"><Button variant="ghost" onClick={() => setEditing(p)}>Edit</Button></td>
            </tr>
          ))}</tbody>
        </table>
      </Card>
    </>
  );
}
function PlanForm({ plan, onDone }: { plan?: Plan; onDone: () => void }) {
  const qc = useQueryClient();
  const money = (n?: number) => (n === undefined ? '' : String(n / 100));
  const [f, setF] = useState({
    code: plan?.code ?? '', name: plan?.name ?? '', description: plan?.description ?? '', monthly: money(plan?.monthly_price), annual: money(plan?.annual_price),
    limits: Object.fromEntries(LIMITS.map(([k]) => [k, plan?.limits[k] == null ? '' : String(plan.limits[k])])) as Record<keyof Limits, string>,
    features: plan?.features ?? [], status: plan?.status ?? 'active', sort: String(plan?.sort ?? 0),
  });
  const [localError, setLocalError] = useState('');
  const save = useMutation({
    mutationFn: (body: unknown) => (plan ? send('PATCH', `/plans/${plan.id}`, body) : send('POST', '/plans', body)),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['plans'] }); onDone(); },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const monthly = parseMoney(f.monthly), annual = parseMoney(f.annual);
    if (monthly === null || annual === null) return setLocalError('Prices must be amounts like 999 or 999.50');
    setLocalError('');
    save.mutate({
      code: f.code, name: f.name, description: f.description, monthly_price: monthly, annual_price: annual, features: f.features, status: f.status, sort: Number(f.sort) || 0,
      limits: Object.fromEntries(LIMITS.map(([k]) => [k, f.limits[k].trim() === '' ? null : Number(f.limits[k])])),
    });
  };
  const fe = save.error instanceof ApiError ? save.error.fields ?? {} : {};
  return (
    <form className="space-y-4" onSubmit={submit}>
      {(localError || save.isError) && <Alert>{localError || errMsg(save.error)}</Alert>}
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Name" error={fe.name}>{(id) => <Input id={id} required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>
        <Field label="Code" hint="Lowercase, used in links and logs" error={fe.code}>{(id) => <Input id={id} required value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} />}</Field>
        <Field label="Order on pricing page">{(id) => <Input id={id} type="number" min={0} value={f.sort} onChange={(e) => setF({ ...f, sort: e.target.value })} />}</Field>
      </div>
      <Field label="Description">{(id) => <Textarea id={id} rows={2} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />}</Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Monthly price (Rs)" error={fe.monthly_price}>{(id) => <Input id={id} inputMode="decimal" required value={f.monthly} onChange={(e) => setF({ ...f, monthly: e.target.value })} />}</Field>
        <Field label="Yearly price (Rs)" hint="Set below 12 × monthly to give a discount" error={fe.annual_price}>{(id) => <Input id={id} inputMode="decimal" required value={f.annual} onChange={(e) => setF({ ...f, annual: e.target.value })} />}</Field>
      </div>
      <fieldset><legend className="mb-2 text-sm font-medium">Limits (leave empty for unlimited)</legend>
        <div className="grid gap-4 sm:grid-cols-4">{LIMITS.map(([k, label]) => (
          <Field key={k} label={label}>{(id) => <Input id={id} type="number" min={0} value={f.limits[k]} onChange={(e) => setF({ ...f, limits: { ...f.limits, [k]: e.target.value } })} />}</Field>
        ))}</div>
      </fieldset>
      <fieldset><legend className="mb-2 text-sm font-medium">Features</legend>
        <div className="flex flex-wrap gap-4 text-sm">{FEATURES.map((ft) => (
          <label key={ft} className="flex items-center gap-2"><input type="checkbox" checked={f.features.includes(ft)} onChange={(e) => setF({ ...f, features: e.target.checked ? [...f.features, ft] : f.features.filter((x) => x !== ft) })} />{ft.replace('_', ' ')}</label>
        ))}</div>
      </fieldset>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.status === 'archived'} onChange={(e) => setF({ ...f, status: e.target.checked ? 'archived' : 'active' })} />Archived (hidden from signup; stores on it keep it)</label>
      <div className="flex gap-2">
        <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save plan'}</Button>
        <Button type="button" variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
      {plan && <p className="text-xs text-ink/60">Price changes apply from each store's next invoice. Limit changes apply at once.</p>}
    </form>
  );
}

// ---------- Support ----------
type Ticket = { id: string; subject: string; message: string; status: 'open' | 'closed'; created_at: string; store: { id: string; name: string; subdomain: string } | null };
function Support() {
  const [status, setStatus] = useState<'open' | 'closed'>('open');
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['support', status], queryFn: () => api<{ items: Ticket[] }>(`/support?status=${status}`) });
  const toggle = useMutation({ mutationFn: (t: Ticket) => send('PATCH', `/support/${t.id}`, { status: t.status === 'open' ? 'closed' : 'open' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['support'] }) });
  return (
    <>
      <Title title="Support requests">
        <div role="radiogroup" aria-label="Status" className="inline-flex rounded-md border border-line bg-white p-0.5 text-sm">
          {(['open', 'closed'] as const).map((s) => <button key={s} role="radio" aria-checked={status === s} onClick={() => setStatus(s)} className={`rounded px-3 py-1 ${status === s ? 'bg-ink text-paper' : ''}`}>{s}</button>)}
        </div>
      </Title>
      {!q.data?.items.length && <p className="text-sm text-ink/60">No {status} requests.</p>}
      <div className="space-y-3">{q.data?.items.map((t) => (
        <Card key={t.id} className="p-4">
          <div className="flex flex-wrap justify-between gap-2">
            <div><p className="font-medium">{t.subject}</p><p className="text-xs text-ink/60">{t.store ? <Link className="underline" to={`/stores/${t.store.id}`}>{t.store.name}</Link> : 'Deleted store'} · {new Date(t.created_at).toLocaleString()}</p></div>
            <Button variant="secondary" disabled={toggle.isPending} onClick={() => toggle.mutate(t)}>{t.status === 'open' ? 'Mark closed' : 'Reopen'}</Button>
          </div>
          <p className="mt-2 whitespace-pre-line text-sm text-ink/80">{t.message}</p>
        </Card>
      ))}</div>
    </>
  );
}

// ---------- Starter theme templates ----------
type Template = ThemeInput & { id: string };
function Templates() {
  const q = useQuery({ queryKey: ['templates'], queryFn: () => api<{ items: Template[] }>('/theme-templates') });
  const [selected, setSelected] = useState<string | null>(null);
  const current = q.data?.items.find((t) => t.id === selected) ?? q.data?.items[0];
  return (
    <>
      <Title title="Starter themes" />
      <p className="mb-4 text-sm text-ink/70">Every new store gets a copy of these. Write <code>{'{store}'}</code> in a text field to insert the store's name. Changes apply to stores created from now on.</p>
      {q.isError && <Alert>{errMsg(q.error)}</Alert>}
      <div className="grid gap-5 md:grid-cols-[200px_1fr]">
        <nav aria-label="Templates"><ul className="space-y-1">{q.data?.items.map((t) => (
          <li key={t.id}><button onClick={() => setSelected(t.id)} className={`w-full rounded-md px-3 py-2 text-left text-sm ${current?.id === t.id ? 'bg-ink text-paper' : 'hover:bg-ink/5'}`}>{t.name}</button></li>
        ))}</ul></nav>
        {current && <TemplateForm key={current.id} template={current} />}
      </div>
    </>
  );
}
function TemplateForm({ template }: { template: Template }) {
  const qc = useQueryClient();
  const { id: _id, ...initial } = template;
  const [t, setT] = useState<ThemeInput>({ ...initial, schedule: initial.schedule ?? null });
  const save = useMutation({ mutationFn: () => send('PATCH', `/theme-templates/${template.id}`, t), onSuccess: () => qc.invalidateQueries({ queryKey: ['templates'] }) });
  const del = useMutation({ mutationFn: () => send('DELETE', `/theme-templates/${template.id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['templates'] }) });
  const fe = save.error instanceof ApiError ? save.error.fields ?? {} : {};
  const textField = (k: keyof ThemeInput['text'], label: string) => (
    <Field label={label} error={fe[`text.${k}`]}>{(id) => <Input id={id} value={t.text[k]} onChange={(e) => setT({ ...t, text: { ...t.text, [k]: e.target.value } })} />}</Field>
  );
  return (
    <Card className="p-5">
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
        {save.isSuccess && <Alert tone="green">Saved. New stores get this version.</Alert>}
        {(save.isError || del.isError) && <Alert>{errMsg(save.error ?? del.error)}</Alert>}
        <Field label="Name" error={fe.name}>{(id) => <Input id={id} value={t.name} onChange={(e) => setT({ ...t, name: e.target.value })} />}</Field>
        <div className="grid gap-4 sm:grid-cols-2">{textField('headline', 'Headline')}{textField('button', 'Button text')}{textField('banner', 'Banner message')}{textField('subtext', 'Subtext')}</div>
        <fieldset><legend className="mb-2 text-sm font-medium">Colours</legend>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{COLOR_KEYS.map((k) => (
            <label key={k} className="flex items-center gap-2 text-sm"><input type="color" value={t.colors[k]} onChange={(e) => setT({ ...t, colors: { ...t.colors, [k]: e.target.value } })} className="h-8 w-10 rounded border border-line" />{k.replace('_', ' ')}</label>
          ))}</div>
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-4">
          <Field label="Heading font">{(id) => <Select id={id} value={t.fonts.heading} onChange={(e) => setT({ ...t, fonts: { ...t.fonts, heading: e.target.value as ThemeInput['fonts']['heading'] } })}>{FONTS.map((f) => <option key={f}>{f}</option>)}</Select>}</Field>
          <Field label="Body font">{(id) => <Select id={id} value={t.fonts.body} onChange={(e) => setT({ ...t, fonts: { ...t.fonts, body: e.target.value as ThemeInput['fonts']['body'] } })}>{FONTS.map((f) => <option key={f}>{f}</option>)}</Select>}</Field>
          <Field label="Roundness (px)">{(id) => <Input id={id} type="number" min={0} max={32} value={t.radius} onChange={(e) => setT({ ...t, radius: Number(e.target.value) })} />}</Field>
          <Field label="Effect">{(id) => <Select id={id} value={t.effect} onChange={(e) => setT({ ...t, effect: e.target.value as ThemeInput['effect'] })}>{EFFECTS.map((f) => <option key={f}>{f}</option>)}</Select>}</Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Shows from (MM-DD)" hint="Empty: not scheduled" error={fe['schedule.start']}>{(id) => <Input id={id} placeholder="10-20" value={t.schedule?.start ?? ''} onChange={(e) => setT({ ...t, schedule: e.target.value || t.schedule?.end ? { start: e.target.value, end: t.schedule?.end ?? '' } : null })} />}</Field>
          <Field label="Until (MM-DD)" error={fe['schedule.end']}>{(id) => <Input id={id} placeholder="11-05" value={t.schedule?.end ?? ''} onChange={(e) => setT({ ...t, schedule: e.target.value || t.schedule?.start ? { start: t.schedule?.start ?? '', end: e.target.value } : null })} />}</Field>
        </div>
        <div className="flex gap-2">
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save template'}</Button>
          <Button type="button" variant="ghost" disabled={del.isPending} onClick={() => confirm(`Delete the ${template.name} starter theme? Existing stores keep their copy.`) && del.mutate()}>Delete</Button>
        </div>
      </form>
    </Card>
  );
}

// ---------- App ----------
const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 10_000, retry: (n, e) => !(e instanceof ApiError) && n < 2 } } });
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="login" element={<Login />} />
          <Route element={<RequireSession><Layout /></RequireSession>}>
            <Route index element={<Overview />} />
            <Route path="stores" element={<Stores />} />
            <Route path="stores/:id" element={<StoreDetail />} />
            <Route path="plans" element={<Plans />} />
            <Route path="support" element={<Support />} />
            <Route path="templates" element={<Templates />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
