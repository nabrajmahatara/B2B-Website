// Customer accounts: log in, sign up, password reset, My account, wishlist, and the birthday greeting.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';
import { formatMoney } from '@platform/shared';
import { ThemeEffect } from '@platform/ui';
import { api, ApiError } from './api';
import { button, link, Picture, useStore, wrap, type PublicProduct } from './shop';

export type Account = {
  customer: { name: string; email: string; date_of_birth: string };
  birthday: { offer: { code: string; percent: number } | null } | null;
  orders: { id: string; number: number; created_at: string; status: string; total: number; channel: 'web' | 'pos' }[];
  wishlist: string[];
};

/** The logged-in customer, or undefined (the API answers 204 when nobody is logged in). */
export const useAccount = () => useQuery({ queryKey: ['account'], queryFn: () => api<Account | undefined>('/storefront/account'), staleTime: 60_000 });

const input = 'mt-1 h-11 w-full rounded-t border border-t-border bg-t-card px-3 text-t-text';

function Page({ title, children }: { title: string; children: ReactNode }) {
  return <div className={`${wrap} max-w-md pt-12`}><h1 className="font-t-heading text-4xl font-bold">{title}</h1>{children}</div>;
}

/** A small form posting to the account API; on success it refreshes the account and runs `done`. */
function useAccountForm<R>(path: string, done: (r: R) => void) {
  const qc = useQueryClient();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const m = useMutation({
    mutationFn: (body: unknown) => api<R>(`/storefront/account/${path}`, { method: 'POST', body: JSON.stringify(body) }),
    onMutate: () => setErrors({}),
    onSuccess: async (r) => { await qc.invalidateQueries({ queryKey: ['account'] }); done(r); },
    onError: (e) => setErrors(e instanceof ApiError && e.fields ? e.fields : {}),
  });
  return { m, errors };
}

function Field({ label, error, ...props }: { label: string; error?: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="block text-sm">
      <span className="font-medium">{label}</span>
      <input {...props} aria-invalid={!!error} className={input} />
      {error && <span className="mt-1 block text-xs text-red-700">{error}</span>}
    </label>
  );
}

function Problem({ error }: { error: unknown }) {
  const { t } = useStore();
  if (!error) return null;
  return <p role="alert" className="rounded-t border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error instanceof ApiError ? error.message : t.error}</p>;
}

export function LoginPage() {
  const { t } = useStore();
  const nav = useNavigate();
  const [f, setF] = useState({ email: '', password: '' });
  const { m } = useAccountForm('login', () => nav('/account'));
  const submit = (e: FormEvent) => { e.preventDefault(); m.mutate(f); };
  return (
    <Page title={t.logIn}>
      <form onSubmit={submit} className="mt-8 space-y-4">
        <Problem error={m.error} />
        <Field label={t.email} type="email" autoComplete="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
        <Field label={t.password} type="password" autoComplete="current-password" required value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
        <button type="submit" disabled={m.isPending} className={`${button} w-full`}>{t.logIn}</button>
      </form>
      <p className="mt-6 flex flex-wrap justify-between gap-3 text-[15px]">
        <Link to="/account/signup" className={link}>{t.createAccount}</Link>
        <Link to="/account/forgot" className={link}>{t.forgotPassword}</Link>
      </p>
    </Page>
  );
}

export function SignupPage() {
  const { t } = useStore();
  const nav = useNavigate();
  const [f, setF] = useState({ name: '', email: '', password: '', date_of_birth: '' });
  const [checkEmail, setCheckEmail] = useState(false);
  const { m, errors } = useAccountForm<{ status?: string }>('signup', (r) => (r?.status === 'check_email' ? setCheckEmail(true) : nav('/account')));
  if (checkEmail) return <Page title={t.checkEmail}><p className="mt-4 text-lg text-t-soft">{t.knownEmail}</p></Page>;
  return (
    <Page title={t.createAccount}>
      <form onSubmit={(e) => { e.preventDefault(); m.mutate(f); }} className="mt-8 space-y-4" noValidate>
        <Problem error={Object.keys(errors).length ? null : m.error} />
        <Field label={t.name} autoComplete="name" value={f.name} error={errors.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        <Field label={t.email} type="email" autoComplete="email" value={f.email} error={errors.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
        <Field label={t.newPassword} type="password" autoComplete="new-password" value={f.password} error={errors.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
        <div>
          <Field label={t.birthdayOptional} type="date" autoComplete="bday" value={f.date_of_birth} error={errors.date_of_birth} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setF({ ...f, date_of_birth: e.target.value })} />
          <p className="mt-1 text-xs text-t-soft">{t.birthdayWhy}</p>
        </div>
        <button type="submit" disabled={m.isPending} className={`${button} w-full`}>{t.createAccount}</button>
      </form>
      <p className="mt-6 text-[15px]">{t.haveAccount} <Link to="/account/login" className={link}>{t.logIn}</Link></p>
    </Page>
  );
}

export function ForgotPage() {
  const { t } = useStore();
  const [email, setEmail] = useState('');
  const { m } = useAccountForm('forgot-password', () => {});
  if (m.isSuccess) return <Page title={t.checkEmail}><p className="mt-4 text-lg text-t-soft">{t.resetSent}</p></Page>;
  return (
    <Page title={t.forgotPassword}>
      <form onSubmit={(e) => { e.preventDefault(); m.mutate({ email }); }} className="mt-8 space-y-4">
        <Problem error={m.error} />
        <Field label={t.email} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <button type="submit" disabled={m.isPending} className={`${button} w-full`}>{t.sendLink}</button>
      </form>
    </Page>
  );
}

export function ResetPage() {
  const { t } = useStore();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [password, setPassword] = useState('');
  const { m, errors } = useAccountForm('reset-password', () => nav('/account'));
  return (
    <Page title={t.choosePassword}>
      <form onSubmit={(e) => { e.preventDefault(); m.mutate({ token: params.get('token') ?? '', password }); }} className="mt-8 space-y-4" noValidate>
        <Problem error={errors.password ? null : m.error} />
        <Field label={t.newPassword} type="password" autoComplete="new-password" value={password} error={errors.password} onChange={(e) => setPassword(e.target.value)} />
        <button type="submit" disabled={m.isPending} className={`${button} w-full`}>{t.savePassword}</button>
      </form>
    </Page>
  );
}

export function AccountPage() {
  const { t, store } = useStore();
  const q = useAccount();
  const qc = useQueryClient();
  const logout = useMutation({ mutationFn: () => api('/storefront/account/logout', { method: 'POST' }), onSuccess: () => qc.setQueryData(['account'], undefined) });
  if (q.isPending) return <Page title={t.myAccount}><p className="mt-4 text-t-soft">{t.loading}</p></Page>;
  if (!q.data) return <Navigate to="/account/login" replace />;
  const { customer, orders, wishlist } = q.data;
  return (
    <div className={`${wrap} max-w-2xl pt-12`}>
      <h1 className="font-t-heading text-4xl font-bold">{customer.name}</h1>
      <p className="mt-2 text-t-soft">{customer.email}</p>
      <h2 className="mt-10 font-t-heading text-2xl font-bold">{t.yourOrders}</h2>
      {orders.length ? (
        <ul className="mt-4 divide-y divide-t-border border-y border-t-border">
          {orders.map((o) => (
            <li key={o.id} className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 py-4">
              <span className="font-semibold tabular-nums">#{o.number}</span>
              <span className="text-t-soft">{new Date(o.created_at).toLocaleDateString()}{o.channel === 'pos' && ` · ${t.inStore}`}</span>
              <span className="text-sm">{t.statuses[o.status as keyof T['statuses']] ?? o.status}</span>
              <span className="ml-auto font-semibold tabular-nums">{formatMoney(o.total, store.currency)}</span>
            </li>
          ))}
        </ul>
      ) : <p className="mt-4 text-t-soft">{t.noOrders}</p>}
      <Wishlist ids={wishlist} />
      <button type="button" onClick={() => logout.mutate()} disabled={logout.isPending} className={`${link} mt-10`}>{t.logOut}</button>
    </div>
  );
}
type T = ReturnType<typeof useStore>['t'];

/** Saves or removes a product for the logged-in customer; logged out, it leads to login. */
function useWishlist(productId: string) {
  const qc = useQueryClient();
  const account = useAccount();
  const saved = !!account.data?.wishlist.includes(productId);
  const m = useMutation({
    mutationFn: (save: boolean) => api(`/storefront/account/wishlist/${productId}`, { method: save ? 'PUT' : 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['account'] }),
  });
  return { account, saved, m };
}

/** The heart on a product page. */
export function WishlistButton({ productId }: { productId: string }) {
  const { t } = useStore();
  const { account, saved, m } = useWishlist(productId);
  if (account.isPending) return null;
  if (!account.data) return <Link to="/account/login" className={`${link} mt-4 inline-block`}>♡ {t.logInToSave}</Link>;
  return (
    <div className="mt-4">
      <button type="button" aria-pressed={saved} onClick={() => m.mutate(!saved)} disabled={m.isPending}
        className="inline-flex items-center gap-2 text-[15px] font-medium disabled:opacity-60">
        <span aria-hidden="true" className={`text-xl leading-none ${saved ? 'text-t-accent' : ''}`}>{saved ? '♥' : '♡'}</span>
        {saved ? t.savedWish : t.saveWish}
      </button>
      <Problem error={m.error} />
    </div>
  );
}

function WishlistRow({ p }: { p: PublicProduct }) {
  const { t, store } = useStore();
  const { m } = useWishlist(p.id);
  return (
    <li className="flex items-center gap-4 py-3">
      <Link to={`/products/${p.id}`} className="size-16 shrink-0 overflow-hidden rounded-t bg-t-card"><Picture src={p.images[0]} name={p.name} /></Link>
      <div className="min-w-0 flex-1">
        <Link to={`/products/${p.id}`} className="font-medium hover:underline">{p.name}</Link>
        <p className="text-sm tabular-nums text-t-soft">{formatMoney(p.price_from, store.currency)}{!p.in_stock && ` · ${t.outOfStock}`}</p>
      </div>
      <button type="button" onClick={() => m.mutate(false)} disabled={m.isPending} className={link}>{t.remove}</button>
    </li>
  );
}

/** My account's saved products. Products taken off the website simply drop out of the list. */
function Wishlist({ ids }: { ids: string[] }) {
  const { t } = useStore();
  const q = useQuery({
    queryKey: ['wishlist', ids],
    queryFn: () => api<{ items: PublicProduct[] }>(`/storefront/products?limit=48&ids=${ids.map(encodeURIComponent).join(',')}`),
    enabled: ids.length > 0,
  });
  // Newest saved first; the product list returns them in its own order.
  const items = [...(q.data?.items ?? [])].sort((a, b) => ids.indexOf(b.id) - ids.indexOf(a.id));
  return (
    <>
      <h2 className="mt-10 font-t-heading text-2xl font-bold">{t.wishlist}</h2>
      {ids.length && (q.isPending || items.length) ? (
        <ul className="mt-4 divide-y divide-t-border border-y border-t-border">{items.map((p) => <WishlistRow key={p.id} p={p} />)}</ul>
      ) : <p className="mt-4 text-t-soft">{t.emptyWishlist}</p>}
    </>
  );
}

/** Only the logged-in customer sees this, only on their birthday: a greeting, the store's code if it gives one, and a short burst of confetti once a day. */
export function BirthdayBanner() {
  const { t } = useStore();
  const q = useAccount();
  const b = q.data?.birthday;
  const today = new Date().toDateString();
  const [confetti, setConfetti] = useState(false);
  useEffect(() => {
    if (!b || localStorage.getItem('birthday-confetti') === today) return;
    localStorage.setItem('birthday-confetti', today);
    setConfetti(true);
    const stop = setTimeout(() => setConfetti(false), 7000);
    return () => clearTimeout(stop);
  }, [!!b]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!b || !q.data) return null;
  const first = q.data.customer.name.split(' ')[0];
  return (
    <>
      {confetti && <div className="pointer-events-none fixed inset-0 z-50"><ThemeEffect effect="confetti" density={60} /></div>}
      <div role="status" className="border-b border-t-border bg-t-card">
        <p className={`${wrap} py-3 text-center text-[15px]`}>
          <span className="font-t-heading font-bold">{t.happyBirthday.replace('{name}', first)}</span>
          {b.offer && <> {t.birthdayOffer.replace('{percent}', String(b.offer.percent))} <span className="rounded-t bg-t-accent px-2 py-0.5 font-semibold tracking-wide text-t-on-accent">{b.offer.code}</span></>}
        </p>
      </div>
    </>
  );
}
