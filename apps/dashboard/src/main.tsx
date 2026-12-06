import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, StrictMode, useContext, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, NavLink, Outlet, Route, Routes, useNavigate, useSearchParams } from 'react-router';
import { formatMoney } from '@platform/shared';
import { Alert, Badge, Button, Card, Field, Input, Select, Textarea } from '@platform/ui';
import { api, ApiError, refresh, send, setOnExpired, setToken, type Session, type Store, type User } from './api';
import { CustomerDetailPage, Customers } from './customers';
import { ProductEdit, Products } from './inventory';
import { NewPurchaseOrder, PurchaseOrderDetail, PurchaseOrders, Suppliers } from './purchasing';
import { Reports } from './reports';
import { OrderDetail, Orders, Pos } from './sales';
import { Themes } from './themes';
import './index.css';

// ---------- Session ----------
const AuthCtx = createContext<{ user: User; store: Store; setStore: (s: Store) => void; logout: () => void }>(null!);
export const useAuth = () => useContext(AuthCtx);
export const can = (u: User, ...roles: User['role'][]) => roles.includes(u.role);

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
  const logout = async () => {
    await send('POST', '/auth/logout').catch(() => {});
    setToken(null); qc.clear(); navigate('/login');
  };
  return (
    <AuthCtx.Provider value={{ user: session.user, store: session.store, setStore: (store) => setSession({ ...session, store }), logout }}>
      {children}
    </AuthCtx.Provider>
  );
}

function Login() {
  const [params] = useSearchParams();
  const [email, setEmail] = useState(params.get('email') ?? '');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const s = await send<Session>('POST', '/auth/login', { email, password });
      setToken(s.access_token);
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? (err.code === 'STORE_NOT_FOUND' ? 'There is no store at this address.' : err.message) : 'Could not reach the server');
    } finally { setBusy(false); }
  }
  return (
    <div className="grid min-h-screen place-items-center bg-paper p-4 font-sans text-ink">
      <Card className="w-full max-w-sm p-6">
        <h1 className="text-xl font-semibold">Store dashboard</h1>
        <p className="mt-1 text-sm text-ink/60">{location.hostname}</p>
        <form onSubmit={submit} className="mt-6 space-y-4">
          {error && <Alert>{error}</Alert>}
          <Field label="Email">{(id) => <Input id={id} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
          <Field label="Password">{(id) => <Input id={id} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
          <Button type="submit" className="w-full" disabled={busy}>{busy ? 'Logging in…' : 'Log in'}</Button>
        </form>
        <a href="/" className="mt-6 block text-center text-sm text-ink/60 underline">Back to the website</a>
      </Card>
    </div>
  );
}

// ---------- Layout ----------
function Layout() {
  const { user, store, logout } = useAuth();
  const link = ({ isActive }: { isActive: boolean }) => `block rounded-md px-3 py-2 text-sm ${isActive ? 'bg-ink text-paper' : 'text-ink/80 hover:bg-ink/5'}`;
  const nav = [
    ['/', 'Overview'], ['/sell', 'Sell'], ['/orders', 'Orders'], ['/products', 'Inventory'],
    ...(can(user, 'owner', 'manager') ? [['/purchase-orders', 'Purchasing']] : []),
    ['/customers', 'Customers'],
    ...(can(user, 'owner', 'manager') ? [['/reports', 'Reports']] : []),
    ...(can(user, 'owner') ? [['/themes', 'Theme editor'], ['/settings', 'Store settings']] : []),
  ];
  return (
    <div className="min-h-screen bg-paper font-sans text-ink md:grid md:grid-cols-[220px_1fr]">
      <aside className="border-b border-line bg-white md:min-h-screen md:border-b-0 md:border-r">
        <div className="flex items-center justify-between px-4 py-4 md:block">
          <div>
            <p className="font-semibold leading-tight">{store.name}</p>
            <a href="/" target="_blank" rel="noreferrer" className="text-xs text-ink/60 underline">View website ↗</a>
          </div>
          <Button variant="ghost" className="md:hidden" onClick={logout}>Log out</Button>
        </div>
        <nav aria-label="Dashboard" className="flex gap-1 overflow-x-auto px-3 pb-3 md:block md:space-y-1">
          {nav.map(([to, label]) => <NavLink key={to} to={to} end={to === '/'} className={link}>{label}</NavLink>)}
        </nav>
        <div className="hidden px-4 pt-6 md:block">
          <p className="text-xs text-ink/60">{user.name} · {user.role}</p>
          <button onClick={logout} className="mt-1 text-xs underline">Log out</button>
        </div>
      </aside>
      <main className="mx-auto w-full max-w-6xl p-4 md:p-8"><Outlet /></main>
    </div>
  );
}

export function PageTitle({ title, children }: { title: string; children?: ReactNode }) {
  useEffect(() => { document.title = `${title} · Dashboard`; }, [title]);
  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      <div className="flex gap-2">{children}</div>
    </div>
  );
}

// ---------- Overview ----------
function Overview() {
  const { store } = useAuth();
  const q = useQuery({ queryKey: ['overview'], queryFn: () => api<{ products: number; variants: number; units: number; stock_value: number; low_stock: number }>('/store/overview') });
  const trialDays = Math.max(0, Math.ceil((new Date(store.trial_ends_at).getTime() - Date.now()) / 864e5));
  const stat = (label: string, value: ReactNode, to?: string) => (
    <Card className="p-4">
      <p className="text-sm text-ink/60">{label}</p>
      <p className="mt-1 text-2xl font-semibold">{value}</p>
      {to && <Link to={to} className="mt-2 inline-block text-xs underline">View</Link>}
    </Card>
  );
  return (
    <>
      <PageTitle title="Overview" />
      {store.status === 'trialing' && <div className="mb-6"><Alert tone="amber">Free trial: {trialDays} days left.</Alert></div>}
      {q.data && (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          {stat('Active products', q.data.products, '/products')}
          {stat('Units in stock', q.data.units.toLocaleString())}
          {stat('Stock value (cost)', formatMoney(q.data.stock_value, store.currency))}
          {stat('Low-stock variants', q.data.low_stock, '/products?low_stock=1')}
        </div>
      )}
    </>
  );
}

// ---------- Settings ----------
function Settings() {
  const { store, setStore } = useAuth();
  const [form, setForm] = useState({ name: store.name, about: store.about, default_locale: store.default_locale, contact: store.contact });
  const save = useMutation({ mutationFn: () => send<Store>('PATCH', '/store', form), onSuccess: setStore });
  const err = save.error instanceof ApiError ? save.error : null;
  const contact = (k: keyof Store['contact']) => (e: { target: { value: string } }) => setForm({ ...form, contact: { ...form.contact, [k]: e.target.value } });
  return (
    <>
      <PageTitle title="Store settings" />
      <Card className="max-w-2xl p-6">
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
          {save.isSuccess && <Alert tone="green">Settings saved</Alert>}
          {err && <Alert>{err.message}</Alert>}
          <Field label="Store name" error={err?.fields?.name}>{(id) => <Input id={id} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}</Field>
          <Field label="About the store" hint="Shown on the About page">{(id) => <Textarea id={id} rows={5} value={form.about} onChange={(e) => setForm({ ...form, about: e.target.value })} />}</Field>
          <Field label="Default website language">{(id) => (
            <Select id={id} value={form.default_locale} onChange={(e) => setForm({ ...form, default_locale: e.target.value as 'en' | 'ne' })}>
              <option value="en">English</option><option value="ne">नेपाली (Nepali)</option>
            </Select>
          )}</Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Phone">{(id) => <Input id={id} type="tel" value={form.contact.phone} onChange={contact('phone')} />}</Field>
            <Field label="Email" error={err?.fields?.['contact.email']}>{(id) => <Input id={id} type="email" value={form.contact.email} onChange={contact('email')} />}</Field>
          </div>
          <Field label="Address">{(id) => <Input id={id} value={form.contact.address} onChange={contact('address')} />}</Field>
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : 'Save settings'}</Button>
        </form>
      </Card>
      <p className="mt-4 text-sm text-ink/60">Website address: {store.subdomain}.{location.host.split('.').slice(1).join('.')} · <Badge>{store.status}</Badge></p>
    </>
  );
}

// ---------- App ----------
const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 10_000, retry: (n, e) => !(e instanceof ApiError) && n < 2 } } });

function OwnerOnly({ children }: { children: ReactNode }) {
  return can(useAuth().user, 'owner') ? children : <Navigate to="/" replace />;
}
function ManagersOnly({ children }: { children: ReactNode }) {
  return can(useAuth().user, 'owner', 'manager') ? children : <Navigate to="/" replace />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter basename="/admin">
        <Routes>
          <Route path="login" element={<Login />} />
          <Route element={<RequireSession><Layout /></RequireSession>}>
            <Route index element={<Overview />} />
            <Route path="products" element={<Products />} />
            <Route path="products/new" element={<ProductEdit />} />
            <Route path="products/:id" element={<ProductEdit />} />
            <Route path="sell" element={<Pos />} />
            <Route path="orders" element={<Orders />} />
            <Route path="orders/:id" element={<OrderDetail />} />
            <Route path="customers" element={<Customers />} />
            <Route path="customers/:id" element={<CustomerDetailPage />} />
            <Route path="suppliers" element={<ManagersOnly><Suppliers /></ManagersOnly>} />
            <Route path="purchase-orders" element={<ManagersOnly><PurchaseOrders /></ManagersOnly>} />
            <Route path="purchase-orders/new" element={<ManagersOnly><NewPurchaseOrder /></ManagersOnly>} />
            <Route path="purchase-orders/:id" element={<ManagersOnly><PurchaseOrderDetail /></ManagersOnly>} />
            <Route path="reports" element={<ManagersOnly><Reports /></ManagersOnly>} />
            <Route path="themes" element={<OwnerOnly><Themes /></OwnerOnly>} />
            <Route path="settings" element={<OwnerOnly><Settings /></OwnerOnly>} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
