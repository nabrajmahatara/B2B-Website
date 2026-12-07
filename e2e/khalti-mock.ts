// A stand-in for Khalti's ePayment API (initiate, lookup) and its payment page, for the e2e suite only.
// The API reaches Khalti server to server, so the browser cannot stub it the way the eSewa test does;
// instead the API is pointed here with KHALTI_BASE_URL=http://127.0.0.1:4010/api/v2 (see README, e2e section).
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';

export const KHALTI_MOCK_PORT = 4010;
export const KHALTI_MOCK_URL = `http://127.0.0.1:${KHALTI_MOCK_PORT}`;

type Payment = { pidx: string; status: string; amount: number; return_url: string; purchase_order_id: string; authorization: string };

export function startKhaltiMock(): Promise<Server> {
  const payments = new Map<string, Payment>();
  const server = createServer((req, res) => {
    let text = '';
    req.on('data', (c) => (text += c));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', KHALTI_MOCK_URL);
      const send = (status: number, body: unknown, type = 'application/json') =>
        res.writeHead(status, { 'content-type': type }).end(type === 'application/json' ? JSON.stringify(body) : String(body));
      const body = (() => { try { return JSON.parse(text || '{}'); } catch { return {}; } })();

      if (req.method === 'POST' && url.pathname === '/api/v2/epayment/initiate/') {
        const pidx = randomUUID().replaceAll('-', '');
        payments.set(pidx, { pidx, status: 'Initiated', amount: body.amount, return_url: body.return_url, purchase_order_id: body.purchase_order_id, authorization: req.headers.authorization ?? '' });
        return send(200, { pidx, payment_url: `${KHALTI_MOCK_URL}/pay/${pidx}`, expires_in: 1800 });
      }
      if (req.method === 'POST' && url.pathname === '/api/v2/epayment/lookup/') {
        const p = payments.get(body.pidx);
        return p ? send(200, { pidx: p.pidx, status: p.status, total_amount: p.amount }) : send(404, { detail: 'Not found.' });
      }
      const page = url.pathname.match(/^\/pay\/(\w+)(?:\/(complete|cancel))?$/);
      const p = page && payments.get(page[1]);
      if (p && req.method === 'GET' && !page[2]) {
        return send(200, `<h1>Khalti test page</h1><p>NPR ${p.amount / 100}</p>
          <form method="post" action="/pay/${p.pidx}/complete"><button>Pay with Khalti</button></form>
          <form method="post" action="/pay/${p.pidx}/cancel"><button>Cancel payment</button></form>`, 'text/html');
      }
      if (p && req.method === 'POST' && page[2]) {
        p.status = page[2] === 'complete' ? 'Completed' : 'User canceled';
        const back = new URL(p.return_url);
        for (const [k, v] of Object.entries({ pidx: p.pidx, status: p.status, amount: p.amount, total_amount: p.amount, purchase_order_id: p.purchase_order_id })) back.searchParams.set(k, String(v));
        return res.writeHead(302, { location: back.toString() }).end();
      }
      // For the test's own checks: what the API sent us.
      if (req.method === 'GET' && url.pathname === '/_payments') return send(200, [...payments.values()]);
      send(404, { detail: 'Not found.' });
    });
  });
  return new Promise((resolve, reject) => server.once('error', reject).listen(KHALTI_MOCK_PORT, '127.0.0.1', () => resolve(server)));
}
