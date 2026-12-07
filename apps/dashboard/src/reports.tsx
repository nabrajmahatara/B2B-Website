import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { formatMoney } from '@platform/shared';
import { Alert, Button, Card, Field, Input, Select } from '@platform/ui';
import { api, download, send, type Job } from './api';
import { PageTitle, useAuth } from './main';
import { errMsg } from './sales';

type Summary = { from: string; to: string; revenue: number; cost: number; profit: number; orders: number; units: number; stock: { units: number; stock_value: number; low_stock: number } };
type SalesRow = { period_start: string; revenue: number; cost: number; profit: number; units: number; orders: number };
type BestRow = { variant_id: string; name: string; sku: string; units: number; revenue: number; profit: number };
type LowRow = { variant_id: string; product_id: string; name: string; option: string; sku: string; quantity: number; low_stock_level: number };

/** Polls a background job until it finishes. */
export function useJob(id: string | null) {
  return useQuery({
    queryKey: ['job', id], enabled: !!id,
    queryFn: () => api<Job>(`/jobs/${id}`),
    refetchInterval: (q) => (q.state.data && ['done', 'failed'].includes(q.state.data.status) ? false : 1000),
  });
}

/** Runs a report export in the background queue, then downloads the CSV. */
function ExportButton({ report, params }: { report: 'sales' | 'best_sellers' | 'low_stock'; params: Record<string, string> }) {
  const [jobId, setJobId] = useState<string | null>(null);
  const start = useMutation({ mutationFn: () => send<{ id: string }>('POST', '/reports/exports', { report, ...params }), onSuccess: (j) => setJobId(j.id) });
  const job = useJob(jobId);
  const status = job.data?.status;
  return (
    <span className="inline-flex items-center gap-2 print:hidden">
      {status === 'done' && job.data?.has_output
        ? <Button variant="secondary" onClick={() => download(`/jobs/${jobId}/download`)}>Download CSV</Button>
        : <Button variant="secondary" disabled={start.isPending || status === 'queued' || status === 'running'} onClick={() => start.mutate()}>
            {status === 'queued' || status === 'running' ? 'Preparing…' : 'Export CSV'}
          </Button>}
      {(status === 'failed' || start.isError) && <span role="alert" className="text-xs text-red-700">{job.data?.error ?? errMsg(start.error)}</span>}
    </span>
  );
}

export function Reports() {
  const { store } = useAuth();
  const today = new Date().toISOString().slice(0, 10);
  const monthAgo = new Date(Date.now() - 29 * 864e5).toISOString().slice(0, 10);
  const [from, setFrom] = useState(monthAgo);
  const [to, setTo] = useState(today);
  const [period, setPeriod] = useState<'day' | 'week' | 'month'>('day');
  const range = { from, to };
  const qs = new URLSearchParams({ from, to, period }).toString();
  const summary = useQuery({ queryKey: ['report', 'summary', qs], queryFn: () => api<Summary>(`/reports/summary?${qs}`) });
  const sales = useQuery({ queryKey: ['report', 'sales', qs], queryFn: () => api<{ items: SalesRow[] }>(`/reports/sales?${qs}`) });
  const best = useQuery({ queryKey: ['report', 'best', qs], queryFn: () => api<{ items: BestRow[] }>(`/reports/best-sellers?${qs}&limit=10`) });
  const low = useQuery({ queryKey: ['report', 'low'], queryFn: () => api<{ items: LowRow[] }>('/reports/low-stock') });
  const m = (n: number) => formatMoney(n, store.currency);
  const maxRevenue = Math.max(1, ...(sales.data?.items.map((r) => r.revenue) ?? []));
  const fmtPeriod = (iso: string) => new Date(iso).toLocaleDateString(undefined, period === 'month' ? { month: 'long', year: 'numeric', timeZone: store.timezone } : { day: 'numeric', month: 'short', year: 'numeric', timeZone: store.timezone });
  const error = summary.error ?? sales.error ?? best.error ?? low.error;

  return (
    <>
      <PageTitle title="Reports"><Button variant="secondary" className="print:hidden" onClick={() => print()}>Print / save as PDF</Button></PageTitle>
      <Card className="mb-5 flex flex-wrap items-end gap-3 p-4 print:hidden">
        <Field label="From">{(id) => <Input id={id} type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />}</Field>
        <Field label="To">{(id) => <Input id={id} type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />}</Field>
        <Field label="Group by">{(id) => (
          <Select id={id} value={period} onChange={(e) => setPeriod(e.target.value as 'day' | 'week' | 'month')}><option value="day">Day</option><option value="week">Week</option><option value="month">Month</option></Select>
        )}</Field>
      </Card>
      <p className="mb-4 hidden text-sm print:block">{store.name}, {from} to {to}</p>
      {error && <div className="mb-4"><Alert>{errMsg(error)}</Alert></div>}

      {summary.data && (
        <div className="mb-6 grid grid-cols-2 gap-4 lg:grid-cols-5">
          {[['Sales', m(summary.data.revenue)], ['Profit (estimate)', m(summary.data.profit)], ['Orders', String(summary.data.orders)], ['Units sold', String(summary.data.units)], ['Stock value (cost)', m(summary.data.stock.stock_value)]].map(([k, v]) => (
            <Card key={k} className="p-4"><p className="text-sm text-ink/60">{k}</p><p className="mt-1 text-xl font-semibold tabular-nums">{v}</p></Card>
          ))}
        </div>
      )}

      <Section title={`Sales by ${period}`} action={<ExportButton report="sales" params={{ ...range, period }} />}>
        {!sales.data?.items.length ? <p className="p-4 text-sm text-ink/60">No sales in this period.</p> : (
          <table className="stack w-full text-sm">
            <thead className="text-left text-xs text-ink/60"><tr><th className="p-3 font-medium">Period</th><th className="font-medium">Sales</th><th className="text-right font-medium">Orders</th><th className="text-right font-medium">Units</th><th className="p-3 text-right font-medium">Profit</th></tr></thead>
            <tbody>
              {sales.data.items.map((r) => (
                <tr key={r.period_start} className="border-t border-line">
                  <td className="p-3 whitespace-nowrap">{fmtPeriod(r.period_start)}</td>
                  <td className="w-1/2 pr-4" data-label="Sales">
                    <div className="flex flex-1 items-center justify-end gap-2">
                      <div className="h-2 rounded-full bg-accent" style={{ width: `${(r.revenue / maxRevenue) * 100}%` }} aria-hidden="true" />
                      <span className="shrink-0 tabular-nums">{m(r.revenue)}</span>
                    </div>
                  </td>
                  <td className="text-right tabular-nums" data-label="Orders">{r.orders}</td><td className="text-right tabular-nums" data-label="Units">{r.units}</td>
                  <td className="p-3 text-right tabular-nums" data-label="Profit">{m(r.profit)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title="Best sellers" action={<ExportButton report="best_sellers" params={range} />}>
          {!best.data?.items.length ? <p className="p-4 text-sm text-ink/60">No sales in this period.</p> : (
            <table className="stack w-full text-sm">
              <thead className="text-left text-xs text-ink/60"><tr><th className="p-3 font-medium">Item</th><th className="text-right font-medium">Units</th><th className="text-right font-medium">Sales</th><th className="p-3 text-right font-medium">Profit</th></tr></thead>
              <tbody>{best.data.items.map((r) => (
                <tr key={r.variant_id} className="border-t border-line"><td className="p-3">{r.name}<span className="block text-xs text-ink/50">{r.sku}</span></td><td className="text-right tabular-nums" data-label="Units">{r.units}</td><td className="text-right tabular-nums" data-label="Sales">{m(r.revenue)}</td><td className="p-3 text-right tabular-nums" data-label="Profit">{m(r.profit)}</td></tr>
              ))}</tbody>
            </table>
          )}
        </Section>
        <Section title="Low stock" action={<ExportButton report="low_stock" params={{}} />}>
          {!low.data?.items.length ? <p className="p-4 text-sm text-ink/60">Nothing is running low.</p> : (
            <table className="stack w-full text-sm">
              <thead className="text-left text-xs text-ink/60"><tr><th className="p-3 font-medium">Item</th><th className="text-right font-medium">In stock</th><th className="p-3 text-right font-medium">Alert at</th></tr></thead>
              <tbody>{low.data.items.map((r) => (
                <tr key={r.variant_id} className="border-t border-line">
                  <td className="p-3"><Link className="hover:underline" to={`/products/${r.product_id}`}>{r.name}</Link>{r.option && <span className="text-ink/60">, {r.option}</span>}<span className="block text-xs text-ink/50">{r.sku}</span></td>
                  <td className={`text-right tabular-nums ${r.quantity === 0 ? 'font-semibold text-red-700' : ''}`} data-label="In stock">{r.quantity}</td><td className="p-3 text-right tabular-nums" data-label="Alert at">{r.low_stock_level}</td>
                </tr>
              ))}</tbody>
            </table>
          )}
        </Section>
      </div>
    </>
  );
}

const Section = ({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) => (
  <Card className="mb-5 overflow-x-auto break-inside-avoid">
    <div className="flex items-center justify-between border-b border-line p-3"><h2 className="font-semibold">{title}</h2>{action}</div>
    {children}
  </Card>
);
