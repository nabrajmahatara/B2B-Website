import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { Alert, Badge, Button, Card, Field, Input, Select, Textarea } from '@platform/ui';
import { api, ApiError, send, setToken, type Session } from './api';
import { PageTitle, useAuth } from './main';
import { errMsg } from './sales';

type Member = { id: string; name: string; email: string; role: 'owner' | 'manager' | 'staff'; status: 'active' | 'invited' | 'disabled'; invite_expires_at: string | null };

export function Staff() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['staff'], queryFn: () => api<{ items: Member[] }>('/staff') });
  const [form, setForm] = useState({ name: '', email: '', role: 'staff' as 'staff' | 'manager' });
  const [link, setLink] = useState('');
  const invite = useMutation({
    mutationFn: () => send<Member & { invite_url: string }>('POST', '/staff', form),
    onSuccess: (m) => { setLink(m.invite_url); setForm({ name: '', email: '', role: 'staff' }); qc.invalidateQueries({ queryKey: ['staff'] }); qc.invalidateQueries({ queryKey: ['store-plan'] }); },
  });
  const change = useMutation({
    mutationFn: (v: { id: string; role?: string; status?: string }) => send('PATCH', `/staff/${v.id}`, { role: v.role, status: v.status }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['staff'] }); qc.invalidateQueries({ queryKey: ['store-plan'] }); },
  });
  const fe = invite.error instanceof ApiError ? invite.error.fields ?? {} : {};
  return (
    <>
      <PageTitle title="Staff" />
      <Card className="mb-5 p-5">
        <h2 className="mb-3 font-semibold">Invite someone</h2>
        <form className="grid gap-3 sm:grid-cols-[1fr_1fr_10rem_auto] sm:items-end" onSubmit={(e) => { e.preventDefault(); setLink(''); invite.mutate(); }}>
          <Field label="Name" error={fe.name}>{(id) => <Input id={id} required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />}</Field>
          <Field label="Email" error={fe.email}>{(id) => <Input id={id} type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />}</Field>
          <Field label="Role">{(id) => (
            <Select id={id} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as 'staff' | 'manager' })}>
              <option value="staff">Staff (sell, view stock)</option><option value="manager">Manager (inventory, orders)</option>
            </Select>
          )}</Field>
          <Button type="submit" disabled={invite.isPending}>{invite.isPending ? 'Inviting…' : 'Send invite'}</Button>
        </form>
        {invite.isError && <div className="mt-3"><Alert>{errMsg(invite.error)}</Alert></div>}
        {link && (
          <div className="mt-3"><Alert tone="green">
            Invite sent. You can also share this link (it works once, for 7 days):
            <span className="mt-1 block break-all font-mono text-xs">{link}</span>
            <Button variant="secondary" className="mt-2" onClick={() => navigator.clipboard.writeText(link)}>Copy link</Button>
          </Alert></div>
        )}
      </Card>
      {change.isError && <div className="mb-3"><Alert>{errMsg(change.error)}</Alert></div>}
      <Card className="overflow-x-auto">
        <table className="stack w-full text-sm">
          <thead className="border-b border-line text-left text-xs text-ink/60"><tr><th className="p-3 font-medium">Name</th><th className="font-medium">Role</th><th className="font-medium">Status</th><th className="p-3" /></tr></thead>
          <tbody>
            {q.data?.items.map((m) => (
              <tr key={m.id} className="border-b border-line last:border-0">
                <td className="p-3"><span className="font-medium">{m.name}</span><span className="block text-xs text-ink/60">{m.email}</span></td>
                <td>{m.role === 'owner' || m.id === user.id ? m.role : (
                  <Select aria-label={`Role for ${m.name}`} className="w-32" value={m.role} onChange={(e) => change.mutate({ id: m.id, role: e.target.value })}>
                    <option value="staff">staff</option><option value="manager">manager</option>
                  </Select>
                )}</td>
                <td><Badge tone={m.status === 'active' ? 'green' : m.status === 'invited' ? 'amber' : 'neutral'}>{m.status}</Badge></td>
                <td className="p-3 text-right">{m.role !== 'owner' && (m.status === 'disabled'
                  ? <Button variant="ghost" disabled={change.isPending} onClick={() => change.mutate({ id: m.id, status: 'active' })}>Enable</Button>
                  : <Button variant="ghost" disabled={change.isPending} onClick={() => confirm(`Remove ${m.name}'s access? They are signed out at once.`) && change.mutate({ id: m.id, status: 'disabled' })}>Remove access</Button>)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}

/** Public page from the invite link: set a password, then straight into the dashboard. */
export function AcceptInvite() {
  const [params] = useSearchParams();
  const [password, setPassword] = useState('');
  const navigate = useNavigate();
  const accept = useMutation({
    mutationFn: () => send<Session>('POST', '/auth/accept-invite', { token: params.get('token') ?? '', password }),
    onSuccess: (s) => { setToken(s.access_token); navigate('/', { replace: true }); },
  });
  const submit = (e: FormEvent) => { e.preventDefault(); accept.mutate(); };
  const fe = accept.error instanceof ApiError ? accept.error.fields ?? {} : {};
  return (
    <div className="grid min-h-screen place-items-center bg-paper p-4 font-sans text-ink">
      <Card className="w-full max-w-sm p-6">
        <h1 className="text-xl font-semibold">Join the team</h1>
        <p className="mt-1 text-sm text-ink/60">Choose a password for {location.hostname}.</p>
        <form onSubmit={submit} className="mt-6 space-y-4">
          {accept.isError && !fe.password && <Alert>{errMsg(accept.error)}</Alert>}
          <Field label="Password" hint="At least 10 characters" error={fe.password}>{(id) => <Input id={id} type="password" autoComplete="new-password" required minLength={10} value={password} onChange={(e) => setPassword(e.target.value)} />}</Field>
          <Button type="submit" className="w-full" disabled={accept.isPending}>{accept.isPending ? 'Saving…' : 'Set password and log in'}</Button>
        </form>
      </Card>
    </div>
  );
}

type Ticket = { id: string; subject: string; message: string; status: 'open' | 'closed'; created_at: string };
export function Support() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['support'], queryFn: () => api<{ items: Ticket[] }>('/support') });
  const [form, setForm] = useState({ subject: '', message: '' });
  const create = useMutation({ mutationFn: () => send('POST', '/support', form), onSuccess: () => { setForm({ subject: '', message: '' }); qc.invalidateQueries({ queryKey: ['support'] }); } });
  const fe = create.error instanceof ApiError ? create.error.fields ?? {} : {};
  return (
    <>
      <PageTitle title="Help and support" />
      <Card className="mb-5 max-w-2xl p-5">
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
          {create.isSuccess && <Alert tone="green">Request sent. We will reply by email.</Alert>}
          {create.isError && !Object.keys(fe).length && <Alert>{errMsg(create.error)}</Alert>}
          <Field label="Subject" error={fe.subject}>{(id) => <Input id={id} required value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} />}</Field>
          <Field label="How can we help?" error={fe.message}>{(id) => <Textarea id={id} rows={4} required value={form.message} onChange={(e) => setForm({ ...form, message: e.target.value })} />}</Field>
          <Button type="submit" disabled={create.isPending}>{create.isPending ? 'Sending…' : 'Send request'}</Button>
        </form>
      </Card>
      {!!q.data?.items.length && (
        <Card className="max-w-2xl">
          <h2 className="border-b border-line p-3 font-semibold">Your requests</h2>
          <ul>{q.data.items.map((t) => (
            <li key={t.id} className="border-b border-line p-3 last:border-0">
              <div className="flex justify-between gap-2"><span className="font-medium">{t.subject}</span><Badge tone={t.status === 'open' ? 'amber' : 'neutral'}>{t.status}</Badge></div>
              <p className="mt-1 whitespace-pre-line text-sm text-ink/70">{t.message}</p>
              <p className="mt-1 text-xs text-ink/50">{new Date(t.created_at).toLocaleString()}</p>
            </li>
          ))}</ul>
        </Card>
      )}
    </>
  );
}
