// Before the suite: the previous run's e2e-* stores deleted (apps/api e2e:cleanup), an e2e platform admin and cleared rate limits (apps/api e2e:prepare), then two fresh stores made
// through the API. "shop" sells two products and offers cash on delivery, bank transfer and eSewa (sandbox, as a
// store without keys gets outside production) and Khalti (answered by khalti-mock.ts). "held" is the store the admin test suspends.
import { execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { api, PASSWORD, STATE_FILE, type State, type StoreState } from './helpers';
import { startKhaltiMock } from './khalti-mock';

const root = new URL('..', import.meta.url);

export default async function globalSetup() {
  execSync('pnpm --filter @platform/api e2e:cleanup', { cwd: root, stdio: 'inherit' });
  execSync('pnpm --filter @platform/api e2e:prepare', { cwd: root, stdio: 'inherit' });
  const run = Date.now().toString(36);

  async function store(kind: string, name: string): Promise<{ s: StoreState; token: string }> {
    const subdomain = `e2e-${kind}-${run}`;
    const email = `owner@${subdomain}.test`;
    const signup = await api('localhost', 'POST', '/signup', { store_name: name, owner_name: 'E2E Owner', email, password: PASSWORD, subdomain, business_type: 'clothing' });
    if (signup.status !== 201) throw new Error(`signup ${subdomain}: ${signup.status} ${JSON.stringify(signup.body)}`);
    const login = await api(`${subdomain}.localhost`, 'POST', '/auth/login', { email, password: PASSWORD });
    if (login.status !== 200) throw new Error(`login ${subdomain}: ${login.status} ${JSON.stringify(login.body)}`);
    return { s: { subdomain, email, name, products: [] }, token: login.body.access_token };
  }

  const shop = await store('shop', 'E2E Shop');
  const host = `${shop.s.subdomain}.localhost`;
  // Prices are in paisa: 350000 is NPR 3,500.
  for (const [i, p] of [{ name: 'Pashmina Shawl', price: 350000 }, { name: 'Dhaka Topi', price: 80000 }].entries()) {
    const res = await api(host, 'POST', '/products', { name: p.name, online: true, variants: [{ sku: `E2E-${i}`, cost_price: p.price / 2, selling_price: p.price, quantity: 50 }] }, shop.token);
    if (res.status !== 201) throw new Error(`product: ${res.status} ${JSON.stringify(res.body)}`);
    shop.s.products.push(p);
  }
  const pay = await api(host, 'PUT', '/store/checkout', {
    cod: true, esewa: { enabled: true, product_code: '' }, khalti: { enabled: true, secret_key: 'e2e-khalti-test-key' }, // the key only reaches khalti-mock.ts
    bank: { enabled: true, bank_name: 'Nabil Bank', account_name: 'E2E Shop Pvt. Ltd.', account_number: '01234567890123', note: '' },
  }, shop.token);
  if (pay.status !== 200) throw new Error(`checkout settings: ${pay.status} ${JSON.stringify(pay.body)}`);

  const held = await store('held', 'E2E Held Store');
  mkdirSync(new URL('.', STATE_FILE), { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify({ shop: shop.s, held: held.s } satisfies State, null, 2));

  const khalti = await startKhaltiMock();
  return () => new Promise<void>((done) => khalti.close(() => done())); // teardown after the suite
}
