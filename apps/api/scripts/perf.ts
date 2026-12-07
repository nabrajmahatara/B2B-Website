// Load test against a running API. Creates its own store (perf-<time>), so it never touches real stores.
// Usage: pnpm --filter @platform/api perf            (API at http://127.0.0.1:4000, ROOT_DOMAIN=localhost)
//        PERF_BASE=http://10.0.0.5:4000 PERF_ROOT=example.com pnpm --filter @platform/api perf
// The store is picked by the Host header, which is sent explicitly, so no DNS is needed. Results: docs/performance.md
import { request } from 'node:http';
import autocannon from 'autocannon';

const BASE = process.env.PERF_BASE ?? 'http://127.0.0.1:4000';
const ROOT = process.env.PERF_ROOT ?? 'localhost';
const DURATION = Number(process.env.PERF_SECONDS ?? 10);
const sub = `perf-${Date.now().toString(36)}`;
const HOST = `${sub}.${ROOT}`;
const STOCK = 60;
const TILLS = Number(process.env.PERF_TILLS ?? 10); // sales at the same moment

function api<T>(method: string, path: string, body?: unknown, token?: string): Promise<T> {
  const data = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = request(`${BASE}/api/v1${path}`, {
      method, headers: { Host: HOST, 'Content-Type': 'application/json', ...(data && { 'Content-Length': Buffer.byteLength(data) }), ...(token && { Authorization: `Bearer ${token}` }) },
    }, (res) => {
      let text = '';
      res.on('data', (c) => (text += c)).on('end', () => (res.statusCode! < 300 ? resolve((text ? JSON.parse(text) : undefined) as T) : reject(new Error(`${method} ${path}: ${res.statusCode} ${text}`))));
    });
    req.on('error', reject);
    req.end(data);
  });
}

type Row = { scenario: string; 'req/s': number; 'p50 ms': number; 'p97.5 ms': number; 'p99 ms': number; non2xx: number; errors: number };
const rows: Row[] = [];
const row = (scenario: string, r: autocannon.Result) => rows.push({
  scenario, 'req/s': Math.round(r.requests.average), 'p50 ms': r.latency.p50, 'p97.5 ms': r.latency.p97_5, 'p99 ms': r.latency.p99, non2xx: r.non2xx, errors: r.errors,
});
const run = async (scenario: string, path: string, headers: Record<string, string> = {}) =>
  row(scenario, await autocannon({ url: `${BASE}${path}`, duration: DURATION, connections: 20, headers: { host: HOST, ...headers } }));

await api('POST', '/signup', { store_name: 'Perf test', owner_name: 'Perf', email: `o@${sub}.test`, password: 'perf-password-123', subdomain: sub, business_type: 'other' });
const { access_token: token } = await api<{ access_token: string }>('POST', '/auth/login', { email: `o@${sub}.test`, password: 'perf-password-123' });
const auth = { authorization: `Bearer ${token}` };
const productIds: string[] = [];
const variantIds: string[] = [];
for (let i = 0; i < 40; i++) {
  const p = await api<{ id: string }>('POST', '/products', { name: `Pashmina shawl ${i}`, category: ['Shawls', 'Caps', 'Bags'][i % 3], images: ['https://img.example/p.jpg'],
    variants: [{ sku: `PF-${i}-S`, size: 'S', cost_price: 150000, selling_price: 320000, quantity: 100 }, { sku: `PF-${i}-M`, size: 'M', cost_price: 150000, selling_price: 320000, quantity: 100 }] }, token);
  productIds.push(p.id);
  variantIds.push(...(p as unknown as { variants: { id: string }[] }).variants.map((v) => v.id));
}
const hot = await api<{ id: string; variants: { id: string }[] }>('POST', '/products', { name: 'Last-stock item', variants: [{ sku: 'HOT-1', cost_price: 1000, selling_price: 2000, quantity: STOCK }] }, token);
console.log(`Store ${HOST} ready: 41 products. ${DURATION}s per scenario; reads use 20 connections, sales ${TILLS}.`);

await run('Storefront: product list', '/api/v1/storefront/products?page=1');
await run('Storefront: product page', `/api/v1/storefront/products/${productIds[7]}`);
await run('Dashboard: inventory list', '/api/v1/products?status=active&page=1', auth);

// A busy store: TILLS sales at once, each of a different item (they still share the store's order-number counter).
let next = 0;
row(`Busy store: ${TILLS} sales at once, different items`, await autocannon({
  url: `${BASE}/api/v1/orders`, method: 'POST', connections: TILLS, duration: DURATION, headers: { host: HOST, ...auth, 'content-type': 'application/json' },
  requests: [{ setupRequest: (req) => ({ ...req, body: JSON.stringify({ items: [{ variant_id: variantIds[next++ % variantIds.length], quantity: 1 }] }) }) }],
}));

// Everyone wants the last stock: 3x more sales than stock of one item, TILLS at once. Exactly STOCK may succeed.
const race = await autocannon({
  url: `${BASE}/api/v1/orders`, method: 'POST', connections: TILLS, amount: STOCK * 3,
  headers: { host: HOST, ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ items: [{ variant_id: hot.variants[0].id, quantity: 1 }] }),
});
row(`Last stock: ${STOCK * 3} sales for ${STOCK} in stock, ${TILLS} at once`, race);
const left = (await api<{ variants: { quantity: number }[] }>('GET', `/products/${hot.id}`, undefined, token)).variants[0].quantity;
// Count sales from the stock ledger, not from responses: a request the client gave up on may still have gone through.
const ledger = (await api<{ items: { delta: number; quantity_after: number; reason: string }[] }>('GET', `/variants/${hot.variants[0].id}/movements?limit=100`, undefined, token)).items;
const sold = ledger.filter((m) => m.reason === 'sold');

console.table(rows);
console.log(`Stock check: ${sold.length} sales recorded (${race['2xx']} confirmed to the client), ${left} left of ${STOCK}.`);
const ok = left >= 0 && sold.length + left === STOCK && sold.every((m) => m.quantity_after >= 0);
console.log(ok ? 'PASS: no overselling, every sold unit accounted for.' : 'FAIL: sales and stock do not add up.');
process.exitCode = ok ? 0 : 1;
