import { MutationCache, QueryCache, QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, StrictMode, useContext, useEffect, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, NavLink, Outlet, Route, Routes, useNavigate, useSearchParams } from 'react-router';
import { formatMoney } from '@platform/shared';
import { Alert, Badge, Button, Card, Field, Input, Select, Textarea } from '@platform/ui';
import { api, ApiError, refresh, send, setOnExpired, setToken, type Session, type Store, type StorePlan, type User } from './api';
import { BillingPage, BillingReturn, InvoicePage } from './billing';
import { CustomerDetailPage, Customers } from './customers';
import { ProductEdit, Products } from './inventory';
import { NewPurchaseOrder, PurchaseOrderDetail, PurchaseOrders, Suppliers } from './purchasing';
import { Reports } from './reports';
import { OrderDetail, Orders, Pos, StatusBadge } from './sales';
import { DomainCard } from './domain';
import { BirthdayCard, LayoutCard, PaymentsCard } from './storefront-settings';
import { Activity, ForgotPassword, ResetPassword, Security } from './security';
import { AcceptInvite, Staff, Support } from './team';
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
  const [code, setCode] = useState('');
  const [needCode, setNeedCode] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError('');
    try {
      const s = await send<Session>('POST', '/auth/login', { email, password, code: needCode ? code : undefined });
      setToken(s.access_token);
      navigate('/', { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'TWO_FACTOR_REQUIRED') { setNeedCode(true); return; }
      setError(err instanceof ApiError ? (err.code === 'STORE_NOT_FOUND' ? 'There is no store at this address.' : err.message) : 'Could not reach the server');
    } finally { setBusy(false); }
  }
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-paper px-4 py-10 font-sans text-ink">
      <div className="w-full max-w-sm border-t-[3px] border-mark bg-white px-6 pb-7 pt-6 shadow-[0_1px_0_var(--color-line)]">
        <h1 className="font-display text-2xl font-bold">Log in to your store</h1>
        <p className="mt-1 text-sm text-ink/60">{location.host}</p>
        <form onSubmit={submit} className="mt-6 space-y-4">
          {error && <Alert>{error}</Alert>}
          <Field label="Email">{(id) => <Input id={id} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
          <Field label="Password">{(id) => <Input id={id} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
          {needCode && (
            <Field label="Code from your authenticator app" hint="Lost your phone? Type one of your recovery codes.">
              {(id, d) => <Input id={id} aria-describedby={d} autoFocus inputMode="numeric" autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value)} />}
            </Field>
          )}
          <Button type="submit" className="w-full" disabled={busy}>{busy ? 'Logging in…' : 'Log in'}</Button>
        </form>
        <Link to="/forgot-password" className="mt-4 inline-block text-sm text-accent hover:underline">Forgot your password?</Link>
      </div>
      <a href="/" className="mt-5 text-sm text-accent hover:underline">Back to the website</a>
    </div>
  );
}

// ---------- Upgrade prompt ----------
// Any request refused for the plan (limit reached, feature not included) raises one prompt at the top of the page.
let upgradeNotice = '';
const noticeListeners = new Set<() => void>();
const setUpgradeNotice = (msg: string) => { upgradeNotice = msg; noticeListeners.forEach((l) => l()); };
const onPlanError = (e: unknown) => {
  if (e instanceof ApiError && (e.code === 'PLAN_LIMIT' || e.code === 'FEATURE_NOT_IN_PLAN')) setUpgradeNotice(e.message);
};
function UpgradePrompt() {
  const { user } = useAuth();
  const msg = useSyncExternalStore((l) => { noticeListeners.add(l); return () => noticeListeners.delete(l); }, () => upgradeNotice);
  if (!msg) return null;
  return (
    <div className="mb-5"><Alert tone="amber">
      {msg}{' '}
      {can(user, 'owner') ? <Link to="/billing" className="font-medium underline" onClick={() => setUpgradeNotice('')}>See plans</Link> : 'Ask the store owner to upgrade.'}
      <button className="ml-3 text-xs underline" onClick={() => setUpgradeNotice('')}>Dismiss</button>
    </Alert></div>
  );
}

function StatusBanner() {
  const { user, store } = useAuth();
  const text: Record<string, string> = {
    past_due: 'Your membership payment is overdue.',
    read_only: 'Your store is read-only because payment is overdue. You can look around but not make changes.',
    suspended: 'Your store is suspended.',
    cancelled: 'Your membership has ended.',
  };
  if (!text[store.status]) return null;
  return (
    <div className="mb-5"><Alert tone={store.status === 'past_due' ? 'amber' : 'red'}>
      {text[store.status]}{' '}
      {can(user, 'owner') ? <Link to="/billing" className="font-medium underline">Go to Billing</Link> : 'Please ask the store owner.'}
    </Alert></div>
  );
}

// ---------- Layout ----------
type NavItem = [to: string, label: string];
function Layout() {
  const { user, store, logout } = useAuth();
  const [more, setMore] = useState(false);
  const plan = useQuery({ queryKey: ['store-plan'], queryFn: () => api<StorePlan>('/store/plan'), enabled: !['suspended', 'cancelled'].includes(store.status) });
  const has = (f: string) => plan.data?.plan.features.includes(f) ?? false;
  const closed = ['suspended', 'cancelled'].includes(store.status);
  // Groups are separated by space, not headings: daily work, stock, running the store.
  const groups: NavItem[][] = closed ? [[
    ...(can(user, 'owner') ? [['/billing', 'Billing'] as NavItem] : []),
    ...(can(user, 'owner', 'manager') ? [['/support', 'Help'] as NavItem] : []),
  ]] : ([
    [['/', 'Overview'], ['/sell', 'Sell'], ['/orders', 'Orders'], ['/customers', 'Customers']],
    [['/products', 'Inventory'],
      ...(can(user, 'owner', 'manager') && has('purchasing') ? [['/purchase-orders', 'Purchasing'] as NavItem] : []),
      ...(can(user, 'owner', 'manager') && has('reports') ? [['/reports', 'Reports'] as NavItem] : [])],
    [...(can(user, 'owner') ? [['/themes', 'Theme editor'], ['/staff', 'Staff'], ['/billing', 'Billing'], ['/settings', 'Store settings'], ['/activity', 'Activity']] as NavItem[] : []),
      ['/security', 'Login security'],
      ...(can(user, 'owner', 'manager') ? [['/support', 'Help'] as NavItem] : [])],
  ] as NavItem[][]).filter((g) => g.length);
  const all = groups.flat();
  const tabs = closed ? all : all.filter(([to]) => ['/', '/sell', '/orders', '/products'].includes(to));
  const rest = all.filter((i) => !tabs.includes(i));
  // The crimson margin rule marks the current page, like the red margin line in a shop ledger.
  const side = ({ isActive }: { isActive: boolean }) =>
    `block border-l-[3px] py-1.5 pl-4 pr-3 text-[15px] ${isActive ? 'border-mark font-semibold text-ink' : 'border-transparent text-ink/70 hover:text-ink'}`;
  const tab = ({ isActive }: { isActive: boolean }) =>
    `flex h-14 flex-1 basis-0 items-center justify-center border-t-[3px] text-sm ${isActive ? 'border-mark font-semibold text-ink' : 'border-transparent text-ink/65'}`;
  return (
    <div className="min-h-screen bg-paper font-sans text-ink md:grid md:grid-cols-[236px_1fr]">
      <aside className="hidden border-r border-line bg-white md:flex md:min-h-screen md:flex-col">
        <div className="px-5 pb-6 pt-6">
          <p className="font-display text-lg font-bold leading-snug">{store.name}</p>
          <a href="/" target="_blank" rel="noreferrer" className="text-sm text-accent hover:underline">View website<span className="sr-only"> (opens in a new tab)</span></a>
        </div>
        <nav aria-label="Dashboard" className="space-y-5">
          {groups.map((g, i) => <div key={i}>{g.map(([to, label]) => <NavLink key={to} to={to} end={to === '/'} className={side}>{label}</NavLink>)}</div>)}
        </nav>
        <div className="mt-auto border-t border-line px-5 py-4 text-sm">
          <p className="font-medium">{user.name}</p>
          <p className="text-ink/60">{user.role[0].toUpperCase() + user.role.slice(1)}</p>
          <button onClick={logout} className="mt-2 text-accent hover:underline">Log out</button>
        </div>
      </aside>

      {/* Phone: a slim top bar, and the four daily screens in a bottom bar within thumb reach. */}
      <header className="flex items-center justify-between border-b border-line bg-white px-4 py-3 md:hidden">
        <p className="truncate font-display text-base font-bold">{store.name}</p>
        <a href="/" target="_blank" rel="noreferrer" className="shrink-0 text-sm text-accent">View website</a>
      </header>
      <nav aria-label="Dashboard" className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-white md:hidden">
        {tabs.map(([to, label]) => <NavLink key={to} to={to} end={to === '/'} className={tab} onClick={() => setMore(false)}>{label}</NavLink>)}
        {!closed && <button className={tab({ isActive: more })} aria-expanded={more} aria-controls="more-menu" onClick={() => setMore(!more)}>More</button>}
      </nav>
      {more && (
        <div className="fixed inset-0 z-20 bg-ink/30 md:hidden" onClick={() => setMore(false)}>
          <div id="more-menu" className="absolute inset-x-0 bottom-14 rounded-t-lg border-t border-line bg-white pb-2 pt-3" onClick={(e) => e.stopPropagation()}>
            {rest.map(([to, label]) => <NavLink key={to} to={to} className={side} onClick={() => setMore(false)}>{label}</NavLink>)}
            <div className="mt-2 flex items-center justify-between border-t border-line px-5 pt-3 text-sm">
              <span className="text-ink/70">{user.name}, {user.role}</span>
              <button onClick={logout} className="text-accent">Log out</button>
            </div>
          </div>
        </div>
      )}

      <main className="mx-auto w-full max-w-6xl px-4 pb-24 pt-5 md:px-10 md:pb-12 md:pt-9">
        <StatusBanner />
        <UpgradePrompt />
        {closed && !can(user, 'owner') ? <p className="text-sm text-ink/70">This store is closed right now. Please ask the store owner.</p> : <Outlet />}
      </main>
    </div>
  );
}

export function PageTitle({ title, children }: { title: string; children?: ReactNode }) {
  useEffect(() => { document.title = `${title} | Dashboard`; }, [title]);
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-x-4 gap-y-3 md:mb-8">
      <h1 className="font-display text-[26px] font-bold leading-tight md:text-[30px]">{title}</h1>
      <div className="flex flex-wrap gap-2">{children}</div>
    </div>
  );
}

// ---------- Overview ----------
type LowItem = { id: string; name: string; total_quantity: number; variants: { quantity: number; low_stock_level: number }[] };
type RecentOrder = { id: string; number: number; channel: 'web' | 'pos'; status: string; total: number; created_at: string; contact?: { name?: string }; customer?: { name: string } | null };
function Overview() {
  const { store, user } = useAuth();
  const q = useQuery({ queryKey: ['overview'], queryFn: () => api<{ products: number; variants: number; units: number; stock_value?: number; low_stock: number }>('/store/overview') });
  const low = useQuery({ queryKey: ['products', 'low-overview'], queryFn: () => api<{ items: LowItem[]; total: number }>('/products?low_stock=1&status=active&limit=6') });
  const orders = useQuery({ queryKey: ['orders', 'overview'], queryFn: () => api<{ items: RecentOrder[] }>('/orders?limit=6') });
  const trialDays = Math.max(0, Math.ceil((new Date(store.trial_ends_at).getTime() - Date.now()) / 864e5));
  const money = (n: number) => formatMoney(n, store.currency);
  const whole = (n: number) => money(n).replace(/\.00$/, '');
  const figures: [string, ReactNode, string?][] = q.data ? [
    ['Active products', q.data.products, '/products'],
    ['Units in stock', q.data.units.toLocaleString('en-IN')],
    ...(q.data.stock_value !== undefined ? [['Stock value at cost', whole(q.data.stock_value)] as [string, ReactNode]] : []),
    ['Variants running low', q.data.low_stock, '/products?low_stock=1'],
  ] : [];
  return (
    <>
      <PageTitle title="Overview">
        <Link to="/sell" className="inline-flex h-10 items-center rounded bg-ink px-4 text-sm font-medium text-white hover:bg-ink/88 sm:h-9">Record a sale</Link>
        {can(user, 'owner', 'manager') && <Link to="/products/new" className="inline-flex h-10 items-center rounded border border-line bg-white px-4 text-sm font-medium hover:border-ink/40 sm:h-9">Add product</Link>}
      </PageTitle>
      {store.status === 'trialing' && <div className="mb-6"><Alert tone="amber">Free trial: {trialDays} {trialDays === 1 ? 'day' : 'days'} left. <Link to="/billing" className="font-medium underline">Choose a plan</Link></Alert></div>}

      {/* One ruled strip, read left to right like a ledger row, instead of a grid of identical cards. */}
      <dl className="grid grid-cols-2 border-y border-line bg-white md:flex md:rounded-md md:border">
        {figures.map(([label, value, to], i) => (
          <div key={label} className={`flex-1 px-4 py-4 md:px-6 md:py-5 ${i % 2 ? 'border-l border-line' : ''} ${i > 1 ? 'border-t border-line md:border-t-0' : ''} ${i ? 'md:border-l' : ''}`}>
            <dt className="text-sm text-ink/65">{label}</dt>
            <dd className="mt-1 text-[22px] font-semibold leading-none tabular-nums sm:text-[26px] md:text-3xl">
              {to ? <Link to={to} className="hover:text-accent">{value}</Link> : value}
            </dd>
          </div>
        ))}
      </dl>

      <div className="mt-8 grid gap-8 lg:grid-cols-2 lg:gap-10">
        <section aria-labelledby="restock">
          <div className="mb-2 flex items-baseline justify-between">
            <h2 id="restock" className="font-display text-lg font-bold">Needs restocking</h2>
            {!!low.data?.total && <Link to="/products?low_stock=1" className="text-sm text-accent hover:underline">All {low.data.total}</Link>}
          </div>
          {low.data && !low.data.items.length && <p className="border-t border-line py-4 text-sm text-ink/65">Every variant is above its low-stock level.</p>}
          <ul className="divide-y divide-line border-t border-line">
            {low.data?.items.map((p) => {
              const out = p.variants.filter((v) => v.quantity === 0).length;
              return (
                <li key={p.id}>
                  <Link to={`/products/${p.id}`} className="flex items-center justify-between gap-3 py-3 hover:text-accent">
                    <span className="min-w-0 truncate font-medium">{p.name}</span>
                    <span className="shrink-0 text-sm tabular-nums text-ink/70">{out ? <span className="font-medium text-bad">{out} sold out, </span> : null}{p.total_quantity} left</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
        <section aria-labelledby="latest">
          <div className="mb-2 flex items-baseline justify-between">
            <h2 id="latest" className="font-display text-lg font-bold">Latest orders</h2>
            <Link to="/orders" className="text-sm text-accent hover:underline">All orders</Link>
          </div>
          {orders.data && !orders.data.items.length && <p className="border-t border-line py-4 text-sm text-ink/65">No orders yet. Sales you record and website orders appear here.</p>}
          <ul className="divide-y divide-line border-t border-line">
            {orders.data?.items.map((o) => (
              <li key={o.id}>
                <Link to={`/orders/${o.id}`} className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 py-3 hover:text-accent">
                  <span className="text-sm tabular-nums text-ink/60">#{o.number}</span>
                  <span className="min-w-0 truncate">
                    <span className="font-medium">{o.customer?.name || o.contact?.name || (o.channel === 'pos' ? 'Walk-in sale' : 'Website order')}</span>
                    <span className="ml-2 text-sm text-ink/55">{new Date(o.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</span>
                  </span>
                  <span className="text-right">
                    <span className="block font-medium tabular-nums">{money(o.total)}</span>
                    <StatusBadge status={o.status} />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      </div>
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
      <LayoutCard />
      <PaymentsCard />
      <BirthdayCard />
      <DomainCard />
      <p className="mt-4 text-sm text-ink/60">Website address: {store.subdomain}.{location.host.split('.').slice(1).join('.')}, <Badge>{store.status}</Badge></p>
    </>
  );
}

// ---------- App ----------
const queryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 10_000, retry: (n, e) => !(e instanceof ApiError) && n < 2 } },
  queryCache: new QueryCache({ onError: onPlanError }),
  mutationCache: new MutationCache({ onError: onPlanError }),
});

function OwnerOnly({ children }: { children: ReactNode }) {
  return can(useAuth().user, 'owner') ? children : <Navigate to="/" replace />;
}
function ManagersOnly({ children }: { children: ReactNode }) {
  return can(useAuth().user, 'owner', 'manager') ? children : <Navigate to="/" replace />;
}
/** A closed (suspended or cancelled) store opens on Billing. */
function Home() {
  const { store, user } = useAuth();
  if (['suspended', 'cancelled'].includes(store.status)) return can(user, 'owner') ? <Navigate to="/billing" replace /> : null;
  return <Overview />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter basename="/admin">
        <Routes>
          <Route path="login" element={<Login />} />
          <Route path="accept-invite" element={<AcceptInvite />} />
          <Route path="forgot-password" element={<ForgotPassword />} />
          <Route path="reset-password" element={<ResetPassword />} />
          <Route element={<RequireSession><Layout /></RequireSession>}>
            <Route index element={<Home />} />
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
            <Route path="billing" element={<OwnerOnly><BillingPage /></OwnerOnly>} />
            <Route path="billing/return/:provider/:id" element={<OwnerOnly><BillingReturn /></OwnerOnly>} />
            <Route path="billing/invoices/:id" element={<OwnerOnly><InvoicePage /></OwnerOnly>} />
            <Route path="staff" element={<OwnerOnly><Staff /></OwnerOnly>} />
            <Route path="support" element={<ManagersOnly><Support /></ManagersOnly>} />
            <Route path="security" element={<Security />} />
            <Route path="activity" element={<OwnerOnly><Activity /></OwnerOnly>} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
