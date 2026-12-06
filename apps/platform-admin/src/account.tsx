import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Alert, Button, Card, Field, Input } from '@platform/ui';
import { api, errMsg, send, type Admin } from './api';
import { Title } from './main';

type Setup = { secret: string; qr_svg: string };

export function Account() {
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<{ admin: Admin }>('/auth/me') });
  const [setup, setSetup] = useState<Setup | null>(null);
  const [codes, setCodes] = useState<string[]>([]);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const done = () => { setCode(''); setPassword(''); qc.invalidateQueries({ queryKey: ['me'] }); };
  const start = useMutation({ mutationFn: () => send<Setup>('POST', '/auth/2fa/setup'), onSuccess: setSetup });
  const enable = useMutation({ mutationFn: () => send<{ recovery_codes: string[] }>('POST', '/auth/2fa/enable', { code }), onSuccess: (r) => { setCodes(r.recovery_codes); setSetup(null); done(); } });
  const disable = useMutation({ mutationFn: () => send('POST', '/auth/2fa/disable', { password, code }), onSuccess: () => { setCodes([]); done(); } });
  const on = me.data?.admin.two_factor;
  return (
    <>
      <Title title="My account" />
      <Card className="max-w-2xl p-5">
        <p className="text-sm text-ink/60">{me.data?.admin.email}</p>
        <h2 className="mt-3 font-semibold">Two-factor login {on ? 'is on' : 'is off'}</h2>
        {!on && <p className="mt-1 text-sm text-ink/70">This account can act on every store. Turn on two-factor login so a leaked password is not enough to log in.</p>}
        {codes.length > 0 && (
          <div className="mt-4"><Alert tone="green">
            Save these recovery codes now; each works once and they are not shown again.
            <ul className="mt-2 grid grid-cols-2 gap-1 font-mono text-sm">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
            <Button variant="secondary" className="mt-3" onClick={() => navigator.clipboard.writeText(codes.join('\n'))}>Copy codes</Button>
          </Alert></div>
        )}
        {!on && !setup && <Button className="mt-4" disabled={start.isPending || me.isLoading} onClick={() => start.mutate()}>Turn on two-factor login</Button>}
        {start.isError && <div className="mt-3"><Alert>{errMsg(start.error)}</Alert></div>}
        {setup && (
          <form className="mt-5 grid gap-5 sm:grid-cols-[180px_1fr]" onSubmit={(e) => { e.preventDefault(); enable.mutate(); }}>
            <div className="w-[180px] border border-line bg-white p-2" role="img" aria-label="QR code for your authenticator app" dangerouslySetInnerHTML={{ __html: setup.qr_svg }} />
            <div className="space-y-3 text-sm">
              <p>Scan with your authenticator app, or enter the key: <span className="block break-all font-mono text-xs">{setup.secret}</span></p>
              {enable.isError && <Alert>{errMsg(enable.error)}</Alert>}
              <Field label="6-digit code">{(id) => <Input id={id} className="w-36" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value.trim())} />}</Field>
              <div className="flex gap-2"><Button type="submit" disabled={enable.isPending}>Turn on</Button><Button type="button" variant="secondary" onClick={() => setSetup(null)}>Cancel</Button></div>
            </div>
          </form>
        )}
        {on && (
          <form className="mt-5 space-y-3 border-t border-line pt-4" onSubmit={(e) => { e.preventDefault(); disable.mutate(); }}>
            {disable.isError && <Alert>{errMsg(disable.error)}</Alert>}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Password">{(id) => <Input id={id} type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
              <Field label="Code or recovery code">{(id) => <Input id={id} autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value)} />}</Field>
            </div>
            <Button type="submit" variant="secondary" disabled={disable.isPending}>Turn off two-factor login</Button>
          </form>
        )}
      </Card>
    </>
  );
}

type Entry = { id: string; store_id?: string; actor_type: 'user' | 'admin' | 'system'; actor_name: string; action: string; summary: string; ip?: string; created_at: string };

/** Admin actions across the platform, or every action in one store when storeId is given. */
export function AuditTable({ storeId }: { storeId?: string }) {
  const [page, setPage] = useState(1);
  const q = useQuery({
    queryKey: ['audit', storeId ?? 'admins', page], placeholderData: keepPreviousData,
    queryFn: () => api<{ items: Entry[]; total: number; limit: number }>(`/audit?page=${page}${storeId ? `&store_id=${storeId}` : ''}`),
  });
  const pages = q.data ? Math.max(1, Math.ceil(q.data.total / q.data.limit)) : 1;
  return (
    <>
      {q.isError && <Alert>{errMsg(q.error)}</Alert>}
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="border-b border-line text-left text-xs text-ink/60"><tr><th className="p-3 font-medium">When</th><th className="font-medium">Who</th><th className="p-3 font-medium">What</th><th className="p-3 font-medium">IP</th></tr></thead>
          <tbody>{q.data?.items.map((e) => (
            <tr key={e.id} className="border-b border-line align-top last:border-0">
              <td className="whitespace-nowrap p-3 text-ink/70">{new Date(e.created_at).toLocaleString()}</td>
              <td className="whitespace-nowrap py-3 pr-3">{e.actor_name || 'System'}{e.actor_type === 'admin' && storeId && <span className="text-ink/50"> (admin)</span>}</td>
              <td className="p-3">{e.summary}</td>
              <td className="whitespace-nowrap p-3 text-xs text-ink/50">{e.ip}</td>
            </tr>
          ))}</tbody>
        </table>
        {q.data?.items.length === 0 && <p className="p-4 text-sm text-ink/60">Nothing recorded yet.</p>}
      </div>
      {pages > 1 && (
        <div className="flex items-center gap-3 border-t border-line p-3 text-sm">
          <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Newer</Button>
          <span className="text-ink/60">Page {page} of {pages}</span>
          <Button variant="secondary" disabled={page >= pages} onClick={() => setPage(page + 1)}>Older</Button>
        </div>
      )}
    </>
  );
}

export function AuditLog() {
  return (
    <>
      <Title title="Admin activity" />
      <p className="-mt-2 mb-4 text-sm text-ink/70">Everything platform admins have done: suspensions, deletions, plan and theme changes, two-factor resets.</p>
      <Card><AuditTable /></Card>
    </>
  );
}
