import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { Alert, Badge, Button, Card, Field, Input } from '@platform/ui';
import { api, ApiError, send, type StorePlan } from './api';
import { errMsg } from './sales';

type DomainView = { domain: string | null; verified: boolean; dns: { type: 'TXT' | 'CNAME'; name: string; value: string }[] };

/** The store's own web address (shop.example.com), on plans that include it. */
export function DomainCard() {
  const qc = useQueryClient();
  const plan = useQuery({ queryKey: ['store-plan'], queryFn: () => api<StorePlan>('/store/plan') });
  const included = plan.data?.plan.features.includes('custom_domain');
  const q = useQuery({ queryKey: ['domain'], queryFn: () => api<DomainView>('/store/domain'), enabled: !!included });
  const [domain, setDomain] = useState('');
  const done = (d?: DomainView) => (d ? qc.setQueryData(['domain'], d) : qc.invalidateQueries({ queryKey: ['domain'] }));
  const add = useMutation({ mutationFn: () => send<DomainView>('PUT', '/store/domain', { domain }), onSuccess: (d) => { setDomain(''); done(d); } });
  const verify = useMutation({ mutationFn: () => send<DomainView>('POST', '/store/domain/verify'), onSuccess: done });
  const remove = useMutation({ mutationFn: () => send('DELETE', '/store/domain'), onSuccess: () => done() });
  const d = q.data;

  return (
    <Card className="mt-5 max-w-2xl p-6">
      <h2 className="font-semibold">Your own web address</h2>
      {plan.data && !included && (
        <p className="mt-1 text-sm text-ink/70">Use an address like shop.yourname.com instead of the platform address. <Link to="/billing" className="text-accent underline">Available on the Pro plan</Link>.</p>
      )}
      {included && d && !d.domain && (
        <form className="mt-3 flex max-w-lg flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
          <Field label="Domain" error={add.error instanceof ApiError ? add.error.fields?.domain : undefined}>
            {(id) => <Input id={id} aria-describedby="domain-hint" className="w-72" required placeholder="shop.yourname.com" value={domain} onChange={(e) => setDomain(e.target.value)} />}
          </Field>
          <Button type="submit" disabled={add.isPending}>Add domain</Button>
          <p id="domain-hint" className="w-full text-xs text-ink/60">A domain you own. You will add two DNS records where you bought it.</p>
        </form>
      )}
      {add.isError && !(add.error instanceof ApiError && add.error.fields?.domain) && <div className="mt-3"><Alert>{errMsg(add.error)}</Alert></div>}
      {d?.domain && (
        <div className="mt-3 space-y-3 text-sm">
          <p className="flex flex-wrap items-center gap-2"><span className="font-medium">{d.domain}</span>{d.verified ? <Badge tone="green">Connected</Badge> : <Badge tone="amber">Waiting for DNS</Badge>}</p>
          {d.verified ? (
            <p className="text-ink/70">Your website opens at <a className="text-accent underline" href={`https://${d.domain}`} target="_blank" rel="noreferrer">https://{d.domain}</a>. The platform address keeps working too.</p>
          ) : (
            <>
              <p className="text-ink/70">Log in where you bought the domain, add these two DNS records, then press Check. It can take up to an hour for DNS changes to show.</p>
              <div className="overflow-x-auto rounded border border-line">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-line text-ink/60"><tr><th className="p-2 font-medium">Type</th><th className="p-2 font-medium">Name</th><th className="p-2 font-medium">Value</th></tr></thead>
                  <tbody>{d.dns.map((r) => (
                    <tr key={r.type} className="border-b border-line last:border-0"><td className="p-2">{r.type}</td><td className="break-all p-2 font-mono">{r.name}</td><td className="break-all p-2 font-mono">{r.value}</td></tr>
                  ))}</tbody>
                </table>
              </div>
              {verify.isError && <Alert tone="amber">{errMsg(verify.error)}</Alert>}
              <Button onClick={() => verify.mutate()} disabled={verify.isPending}>{verify.isPending ? 'Checking…' : 'Check'}</Button>
            </>
          )}
          <button className="block text-ink/60 underline hover:text-bad" disabled={remove.isPending} onClick={() => confirm(`Stop using ${d.domain}? Your website stays at the platform address.`) && remove.mutate()}>Remove domain</button>
        </div>
      )}
    </Card>
  );
}
