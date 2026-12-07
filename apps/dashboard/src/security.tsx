import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Alert, Button, Card, Field, Input } from '@platform/ui';
import { api, ApiError, send, type User } from './api';
import { PageTitle } from './main';
import { errMsg } from './sales';

/** The same narrow card the login page uses, for pages a logged-out person reaches from an email. */
export function AuthCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-paper px-4 py-10 font-sans text-ink">
      <div className="w-full max-w-sm border-t-[3px] border-mark bg-white px-6 pb-7 pt-6 shadow-[0_1px_0_var(--color-line)]">
        <h1 className="font-display text-2xl font-bold">{title}</h1>
        <p className="mt-1 text-sm text-ink/60">{location.host}</p>
        <div className="mt-6">{children}</div>
      </div>
      <Link to="/login" className="mt-5 text-sm text-accent hover:underline">Back to log in</Link>
    </div>
  );
}

export function ForgotPassword() {
  const [email, setEmail] = useState('');
  const ask = useMutation({ mutationFn: () => send('POST', '/auth/forgot-password', { email }) });
  return (
    <AuthCard title="Reset your password">
      {ask.isSuccess ? (
        <Alert tone="green">If {email} has an account at this store, we have sent it a link. The link works for one hour.</Alert>
      ) : (
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); ask.mutate(); }}>
          <p className="text-sm text-ink/70">Enter the email you log in with. We will send you a link to choose a new password.</p>
          {ask.isError && <Alert>{errMsg(ask.error)}</Alert>}
          <Field label="Email">{(id) => <Input id={id} type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />}</Field>
          <Button type="submit" className="w-full" disabled={ask.isPending}>{ask.isPending ? 'Sending…' : 'Send reset link'}</Button>
        </form>
      )}
    </AuthCard>
  );
}

export function ResetPassword() {
  const [params] = useSearchParams();
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const reset = useMutation({ mutationFn: () => send('POST', '/auth/reset-password', { token: params.get('token') ?? '', password }) });
  const mismatch = again !== '' && again !== password;
  const fe = reset.error instanceof ApiError ? reset.error.fields ?? {} : {};
  return (
    <AuthCard title="Choose a new password">
      {reset.isSuccess ? (
        <div className="space-y-4">
          <Alert tone="green">Your password is changed. You have been logged out on every device.</Alert>
          <Link to="/login"><Button className="w-full">Log in</Button></Link>
        </div>
      ) : (
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (!mismatch) reset.mutate(); }}>
          {reset.isError && !fe.password && (
            <Alert>{errMsg(reset.error)}{' '}{reset.error instanceof ApiError && reset.error.code === 'RESET_INVALID' && <Link to="/forgot-password" className="underline">Get a new link</Link>}</Alert>
          )}
          <Field label="New password" hint="At least 10 characters" error={fe.password}>{(id, d) => <Input id={id} aria-describedby={d} type="password" autoComplete="new-password" required minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
          <Field label="Type it again" error={mismatch ? 'The two passwords are different' : undefined}>{(id, d) => <Input id={id} aria-describedby={d} type="password" autoComplete="new-password" required value={again} onChange={(e) => setAgain(e.target.value)} />}</Field>
          <Button type="submit" className="w-full" disabled={reset.isPending || mismatch}>{reset.isPending ? 'Saving…' : 'Save new password'}</Button>
        </form>
      )}
    </AuthCard>
  );
}

// ---------- Two-factor login ----------
type Setup = { secret: string; qr_svg: string };

export function Security() {
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<{ user: User }>('/auth/me') });
  const [setup, setSetup] = useState<Setup | null>(null);
  const [codes, setCodes] = useState<string[]>([]);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const done = () => { setCode(''); setPassword(''); qc.invalidateQueries({ queryKey: ['me'] }); };
  const start = useMutation({ mutationFn: () => send<Setup>('POST', '/auth/2fa/setup'), onSuccess: setSetup });
  const enable = useMutation({
    mutationFn: () => send<{ recovery_codes: string[] }>('POST', '/auth/2fa/enable', { code }),
    onSuccess: (r) => { setCodes(r.recovery_codes); setSetup(null); done(); },
  });
  const disable = useMutation({ mutationFn: () => send('POST', '/auth/2fa/disable', { password, code }), onSuccess: () => { setCodes([]); done(); } });
  const on = me.data?.user.two_factor;

  return (
    <>
      <PageTitle title="Login security" />
      <Card className="max-w-2xl p-5">
        <h2 className="font-semibold">Two-factor login</h2>
        <p className="mt-1 text-sm text-ink/70">
          {on ? 'On. When you log in, you also type a 6-digit code from the app on your phone.'
            : 'Off. Turn it on so a stolen password alone cannot open your store. You will need an authenticator app such as Google Authenticator or Microsoft Authenticator.'}
        </p>

        {codes.length > 0 && (
          <div className="mt-4"><Alert tone="green">
            Two-factor login is on. Write down these recovery codes and keep them somewhere safe. Each one logs you in once if you lose your phone. They are shown only now.
            <ul className="mt-2 grid grid-cols-2 gap-1 font-mono text-sm">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
            <Button variant="secondary" className="mt-3" onClick={() => navigator.clipboard.writeText(codes.join('\n'))}>Copy codes</Button>
          </Alert></div>
        )}

        {!on && !setup && (
          <Button className="mt-4" onClick={() => start.mutate()} disabled={start.isPending || me.isLoading}>{start.isPending ? 'Starting…' : 'Turn on two-factor login'}</Button>
        )}
        {start.isError && <div className="mt-3"><Alert>{errMsg(start.error)}</Alert></div>}

        {setup && (
          <form className="mt-5 grid gap-5 sm:grid-cols-[180px_1fr]" onSubmit={(e) => { e.preventDefault(); enable.mutate(); }}>
            <div className="w-[180px] border border-line bg-white p-2" role="img" aria-label="QR code to scan with your authenticator app" dangerouslySetInnerHTML={{ __html: setup.qr_svg }} />
            <div className="space-y-3 text-sm">
              <p>1. Open your authenticator app and scan this code.</p>
              <p>Can't scan? Type this key instead: <span className="block break-all font-mono text-xs">{setup.secret}</span></p>
              <p>2. Type the 6-digit code the app shows.</p>
              {enable.isError && <Alert>{errMsg(enable.error)}</Alert>}
              <Field label="Code from the app">{(id) => <Input id={id} className="w-36" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value.trim())} />}</Field>
              <div className="flex gap-2">
                <Button type="submit" disabled={enable.isPending}>{enable.isPending ? 'Checking…' : 'Turn on'}</Button>
                <Button type="button" variant="secondary" onClick={() => setSetup(null)}>Cancel</Button>
              </div>
            </div>
          </form>
        )}

        {on && (
          <form className="mt-5 space-y-3 border-t border-line pt-4" onSubmit={(e) => { e.preventDefault(); disable.mutate(); }}>
            <h3 className="text-sm font-semibold">Turn off</h3>
            {disable.isError && <Alert>{errMsg(disable.error)}</Alert>}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Your password">{(id) => <Input id={id} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
              <Field label="Code from the app" hint="Or a recovery code">{(id, d) => <Input id={id} aria-describedby={d} autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value)} />}</Field>
            </div>
            <Button type="submit" variant="secondary" disabled={disable.isPending}>{disable.isPending ? 'Turning off…' : 'Turn off two-factor login'}</Button>
          </form>
        )}
      </Card>
      <p className="mt-4 max-w-2xl text-sm text-ink/60">Lost your phone and your recovery codes? Contact platform support from the Help page; they can turn two-factor login off for the store owner.</p>
    </>
  );
}

// ---------- Activity (audit log) ----------
type Entry = { id: string; actor_type: 'user' | 'admin' | 'system'; actor_name: string; action: string; summary: string; created_at: string };

export function Activity() {
  const [page, setPage] = useState(1);
  const q = useQuery({ queryKey: ['audit', page], queryFn: () => api<{ items: Entry[]; total: number; limit: number }>(`/store/audit?page=${page}`) });
  const pages = q.data ? Math.max(1, Math.ceil(q.data.total / q.data.limit)) : 1;
  const who = (e: Entry) => (e.actor_type === 'admin' ? `${e.actor_name} (platform support)` : e.actor_type === 'system' ? 'Automatic' : e.actor_name);
  return (
    <>
      <PageTitle title="Activity" />
      <p className="-mt-3 mb-5 max-w-2xl text-sm text-ink/70">Price changes, stock adjustments, staff, theme, settings and billing changes, and who made them.</p>
      {q.isError && <Alert>{errMsg(q.error)}</Alert>}
      <Card className="overflow-x-auto">
        <table className="stack w-full text-sm">
          <thead className="border-b border-line text-left text-xs text-ink/60"><tr><th className="p-3 font-medium">When</th><th className="font-medium">Who</th><th className="p-3 font-medium">What</th></tr></thead>
          <tbody>
            {q.data?.items.map((e) => (
              <tr key={e.id} className="border-b border-line align-top last:border-0">
                <td className="whitespace-nowrap p-3 text-ink/70">{new Date(e.created_at).toLocaleString()}</td>
                <td className="whitespace-nowrap py-3 pr-3">{who(e)}</td>
                <td className="p-3">{e.summary}</td>
              </tr>
            ))}
            {q.data?.items.length === 0 && <tr><td colSpan={3} className="p-6 text-center text-ink/60">Nothing yet. Changes to prices, stock, staff and settings will show up here.</td></tr>}
          </tbody>
        </table>
      </Card>
      {pages > 1 && (
        <div className="mt-4 flex items-center gap-3 text-sm">
          <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Newer</Button>
          <span className="text-ink/60">Page {page} of {pages}</span>
          <Button variant="secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>Older</Button>
        </div>
      )}
    </>
  );
}
