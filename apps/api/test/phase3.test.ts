import { hash } from '@node-rs/argon2';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { runBillingSweep } from '../src/billing.js';
import { config } from '../src/config.js';
import { connect, disconnect, models, plans, platformAdmins, repos, stores, subscriptions } from '../src/db.js';
import { sent } from '../src/email.js';
import { esewaSign } from '../src/payments.js';
import { createStore } from '../src/routes/signup.js';

const app = createApp();
let rs: MongoMemoryReplSet;
const PASSWORD = 'correct-horse-battery';
const HOUR = 3600e3, DAY = 864e5;

const call = (sub: string, method: 'get' | 'post' | 'patch' | 'delete', url: string, token?: string) => {
  const r = request(app)[method](url).set('Host', `${sub}.shop.test`);
  return token ? r.set('Authorization', `Bearer ${token}`) : r;
};
async function login(sub: string, email: string, password = PASSWORD) {
  const res = await call(sub, 'post', '/api/v1/auth/login').send({ email, password });
  expect(res.status).toBe(200);
  return res.body.access_token as string;
}
const ids: Record<string, string> = {};
async function newStore(sub: string, planCode = 'starter') {
  const plan = (await plans.all()).find((p) => p.code === planCode);
  await createStore({ store_name: `Store ${sub}`, owner_name: 'O', email: `o@${sub}.test`, password: PASSWORD, subdomain: sub, business_type: 'other', plan_id: plan?.id });
  ids[sub] = (await stores.bySubdomain(sub))!.id;
  return login(sub, `o@${sub}.test`);
}
const product = (sub: string, token: string, n: string | number) =>
  call(sub, 'post', '/api/v1/products', token).send({ name: `P ${n}`, variants: [{ sku: `S-${sub}-${n}-${Math.random().toString(36).slice(2, 6)}`, cost_price: 100, selling_price: 200, quantity: 5 }] });
const status = async (sub: string) => (await stores.bySubdomain(sub))!.status;
const tick = () => new Promise((r) => setTimeout(r, 30)); // queued emails run on the next tick without Redis

let adminToken: string;
async function adminLogin() {
  const res = await request(app).post('/api/admin/v1/auth/login').set('Host', 'admin.shop.test').send({ email: 'root@platform.test', password: 'admin-password-long' });
  expect(res.status).toBe(200);
  return res;
}
const admin = (method: 'get' | 'post' | 'patch' | 'delete', url: string, token = adminToken) =>
  request(app)[method](`/api/admin/v1${url}`).set('Host', 'admin.shop.test').set('Authorization', `Bearer ${token}`);

beforeAll(async () => {
  rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await connect(rs.getUri('p3'));
  await platformAdmins.insert({ email: 'root@platform.test', name: 'Root', password_hash: await hash('admin-password-long') });
  adminToken = (await adminLogin()).body.access_token;
}, 120_000);
afterAll(async () => {
  await disconnect();
  await rs?.stop();
});
afterEach(() => { vi.restoreAllMocks(); });

describe('signup and plans', () => {
  it('lists plans publicly and starts a 14-day trial on the chosen plan', async () => {
    const res = await request(app).get('/api/v1/plans').set('Host', 'shop.test');
    expect(res.body.items.map((p: { code: string }) => p.code)).toEqual(['starter', 'growth', 'pro']);
    expect(res.body.items[0]).not.toHaveProperty('status');
    await newStore('trial1', 'growth');
    const sub = (await subscriptions.forStore(ids.trial1))!;
    expect((await plans.byId(sub.plan_id))!.code).toBe('growth');
    expect(Math.round((sub.current_period_end.getTime() - Date.now()) / DAY)).toBe(14);
    expect(await status('trial1')).toBe('trialing');
  });
});

describe('plan limits and features', () => {
  let token: string;
  beforeAll(async () => {
    const tiny = await admin('post', '/plans').send({
      code: 'tiny', name: 'Tiny', monthly_price: 10000, annual_price: 100000, limits: { products: 2, staff: 1, themes: 10, storage_mb: 10 }, features: [],
    });
    expect(tiny.status).toBe(201);
    token = await newStore('limits');
    await subscriptions.update(ids.limits, { plan_id: tiny.body.id });
  });

  it('refuses the product past the limit, with an upgrade message', async () => {
    expect((await product('limits', token, 1)).status).toBe(201);
    expect((await product('limits', token, 2)).status).toBe(201);
    const third = await product('limits', token, 3);
    expect(third.status).toBe(402);
    expect(third.body.error).toMatchObject({ code: 'PLAN_LIMIT', details: { limit: 'products', max: 2, used: 2 } });
    expect(third.body.error.message).toMatch(/Upgrade/);
  });

  it('only one of several concurrent creates gets the last slot', async () => {
    const r = repos(ids.limits);
    const [first] = (await r.products.list({ status: 'active' }, { page: 1, limit: 5 })).items;
    await call('limits', 'patch', `/api/v1/products/${first.id}`, token).send({ status: 'archived' }); // 1 slot free
    const results = await Promise.all([1, 2, 3, 4].map((n) => product('limits', token, `c${n}`)));
    expect(results.filter((x) => x.status === 201)).toHaveLength(1);
    expect(await r.products.countActive()).toBe(2);
    // un-archiving counts too
    expect((await call('limits', 'patch', `/api/v1/products/${first.id}`, token).send({ status: 'active' })).status).toBe(402);
  });

  it('limits themes (create and duplicate) and staff invites', async () => {
    const themes = await call('limits', 'get', '/api/v1/themes', token);
    const src = themes.body.themes[0].id;
    expect((await call('limits', 'post', `/api/v1/themes/${src}/duplicate`, token)).status).toBe(201); // 10 of 10
    expect((await call('limits', 'post', `/api/v1/themes/${src}/duplicate`, token)).status).toBe(402);
    const invite = await call('limits', 'post', '/api/v1/staff', token).send({ name: 'A', email: 'a@limits.test', role: 'staff' });
    expect(invite.status).toBe(201);
    expect((await call('limits', 'post', '/api/v1/staff', token).send({ name: 'B', email: 'b@limits.test', role: 'staff' })).status).toBe(402);
    await call('limits', 'patch', `/api/v1/staff/${invite.body.id}`, token).send({ status: 'disabled' });
    expect((await call('limits', 'post', '/api/v1/staff', token).send({ name: 'B', email: 'b@limits.test', role: 'staff' })).status).toBe(201);
  });

  it('gates features by plan and refuses a downgrade below current usage', async () => {
    const res = await call('limits', 'get', '/api/v1/suppliers', token);
    expect(res.status).toBe(402);
    expect(res.body.error.code).toBe('FEATURE_NOT_IN_PLAN');
    const pro = (await plans.all()).find((p) => p.code === 'pro')!;
    expect((await call('limits', 'post', '/api/v1/billing/plan', token).send({ plan_id: pro.id, interval: 'monthly' })).status).toBe(200);
    expect((await call('limits', 'get', '/api/v1/suppliers', token)).status).toBe(200);
    const tiny = (await plans.all()).find((p) => p.code === 'tiny')!;
    for (let i = 0; i < 2; i++) await product('limits', token, `more${i}`); // now above tiny's limit
    const down = await call('limits', 'post', '/api/v1/billing/plan', token).send({ plan_id: tiny.id, interval: 'monthly' });
    expect(down.status).toBe(409);
    expect(down.body.error.code).toBe('PLAN_TOO_SMALL');
  });
});

describe('billing lifecycle', () => {
  let token: string, staffToken: string;
  beforeAll(async () => {
    token = await newStore('life');
    await repos(ids.life).users.insert({ email: 's@life.test', name: 'S', role: 'staff', password_hash: await hash(PASSWORD) });
    staffToken = await login('life', 's@life.test');
  });
  const setSub = (set: Parameters<typeof subscriptions.update>[1]) => subscriptions.update(ids.life, set);

  it('invoices ahead of the trial end once, with a reminder email', async () => {
    sent.length = 0;
    await setSub({ current_period_end: new Date(Date.now() + 2 * DAY) });
    await Promise.all([runBillingSweep(), runBillingSweep()]);
    await tick();
    expect(await models.Invoice.countDocuments({ store_id: ids.life, status: 'open' })).toBe(1);
    expect(sent.some((e) => e.to === 'o@life.test' && /trial ends/.test(e.subject))).toBe(true);
  });

  it('past due at period end, read-only after 7 days, suspended after 14, then reactivated by paying', async () => {
    await setSub({ current_period_end: new Date(Date.now() - HOUR) });
    await runBillingSweep();
    expect(await status('life')).toBe('past_due');
    expect((await product('life', token, 'pd')).status).toBe(201); // past due still works

    await setSub({ past_due_since: new Date(Date.now() - 7 * DAY - HOUR) });
    await runBillingSweep();
    expect(await status('life')).toBe('read_only');
    const blocked = await product('life', token, 'ro');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('STORE_READ_ONLY');
    expect((await call('life', 'get', '/api/v1/products', token)).status).toBe(200);
    expect((await call('life', 'post', '/api/v1/storefront/orders').send({ items: [{ variant_id: 'x', quantity: 1 }], customer: { name: 'A', phone: '9800000000', address: 'Kathmandu' } })).body.error.code).toBe('ORDERS_PAUSED');

    await setSub({ past_due_since: new Date(Date.now() - 14 * DAY - HOUR) });
    await runBillingSweep();
    expect(await status('life')).toBe('suspended');
    expect((await stores.bySubdomain('life'))!.delete_after!.getTime()).toBeGreaterThan(Date.now() + 29 * DAY);
    expect((await call('life', 'get', '/api/v1/storefront')).body.error.code).toBe('STORE_UNAVAILABLE');
    expect((await call('life', 'get', '/api/v1/products', staffToken)).body.error.code).toBe('STORE_SUSPENDED');
    expect((await call('life', 'get', '/api/v1/billing', token)).status).toBe(200);

    const pay = await call('life', 'post', '/api/v1/billing/pay', token).send({ provider: 'fake' });
    expect(pay.status).toBe(200);
    const ref = new URL(pay.body.redirect.url).searchParams.get('ref')!;
    const verified = await call('life', 'post', `/api/v1/billing/payments/${pay.body.payment_id}/verify`, token).send({ query: { ref } });
    expect(verified.body.payment.status).toBe('paid');
    expect(verified.body.billing.status).toBe('active');
    const sub = (await subscriptions.forStore(ids.life))!;
    expect(sub.past_due_since).toBeUndefined();
    expect(Math.round((sub.current_period_end.getTime() - Date.now()) / DAY)).toBeGreaterThanOrEqual(28); // a month from today
    expect((await stores.bySubdomain('life'))!.delete_after).toBeUndefined();
    expect((await product('life', token, 'back')).status).toBe(201);
  });

  it('a cancelled plan ends at the period end and the data is purged after retention (invoices kept)', async () => {
    const t = await newStore('bye');
    await product('bye', t, 1);
    await call('bye', 'post', '/api/v1/billing/pay', t).send({ provider: 'fake' }); // leaves an invoice on record
    expect((await call('bye', 'post', '/api/v1/billing/cancel', t)).body.cancel_at_period_end).toBe(true);
    await subscriptions.update(ids.bye, { current_period_end: new Date(Date.now() - HOUR) });
    await runBillingSweep();
    const s = (await stores.bySubdomain('bye'))!;
    expect(s.status).toBe('cancelled');
    await models.Store.updateOne({ _id: s.id }, { $set: { delete_after: new Date(Date.now() - 1000) } });
    expect((await runBillingSweep()).purged).toBe(1);
    expect(await stores.bySubdomain('bye')).toBeNull();
    expect(await models.Product.countDocuments({ store_id: s.id })).toBe(0);
    expect(await models.User.countDocuments({ store_id: s.id })).toBe(0);
    expect(await models.Invoice.countDocuments({ store_id: s.id })).toBe(1);
  });
});

describe('payment providers', () => {
  let token: string;
  beforeAll(async () => { token = await newStore('pay'); });
  const startEsewa = async () => {
    const res = await call('pay', 'post', '/api/v1/billing/pay', token).send({ provider: 'esewa' });
    expect(res.status).toBe(200);
    return res.body as { payment_id: string; redirect: { method: string; url: string; fields: Record<string, string> } };
  };
  const esewaCallback = (fields: Record<string, string>, override: Record<string, string> = {}) => {
    const data: Record<string, string> = { transaction_code: '000AWEO', status: 'COMPLETE', total_amount: fields.total_amount, transaction_uuid: fields.transaction_uuid, product_code: fields.product_code, signed_field_names: 'transaction_code,status,total_amount,transaction_uuid,product_code,signed_field_names', ...override };
    data.signature = esewaSign(data.signed_field_names.split(',').map((n) => `${n}=${data[n]}`).join(','));
    return Buffer.from(JSON.stringify(data)).toString('base64');
  };
  const mockFetch = (body: unknown) => vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(body), { status: 200 }));

  it('eSewa: signed form out, signed callback in, confirmed by the status API, applied once under duplicate callbacks', async () => {
    const { payment_id, redirect } = await startEsewa();
    expect(redirect.method).toBe('POST');
    const f = redirect.fields;
    expect(f.total_amount).toBe('999.00');
    expect(f.signature).toBe(esewaSign(`total_amount=${f.total_amount},transaction_uuid=${f.transaction_uuid},product_code=${f.product_code}`));
    const fetchMock = mockFetch({ status: 'COMPLETE', total_amount: 999, transaction_uuid: f.transaction_uuid });
    const data = esewaCallback(f);
    const before = (await subscriptions.forStore(ids.pay))!.current_period_end;
    const [a, b] = await Promise.all([1, 2].map(() => call('pay', 'post', `/api/v1/billing/payments/${payment_id}/verify`, token).send({ query: { data } })));
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(fetchMock.mock.calls[0][0]).toContain('transaction_uuid=' + f.transaction_uuid);
    const after = (await subscriptions.forStore(ids.pay))!.current_period_end;
    expect(Math.round((after.getTime() - before.getTime()) / DAY)).toBeGreaterThanOrEqual(28); // extended by one period, not two
    expect(Math.round((after.getTime() - before.getTime()) / DAY)).toBeLessThanOrEqual(31);
    expect(await status('pay')).toBe('active');
  });

  it('eSewa: a tampered callback is refused; an amount mismatch marks the payment failed', async () => {
    const { payment_id, redirect } = await startEsewa();
    const good = JSON.parse(Buffer.from(esewaCallback(redirect.fields), 'base64').toString());
    const tampered = Buffer.from(JSON.stringify({ ...good, total_amount: '1.00' })).toString('base64');
    const bad = await call('pay', 'post', `/api/v1/billing/payments/${payment_id}/verify`, token).send({ query: { data: tampered } });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('INVALID_SIGNATURE');
    mockFetch({ status: 'COMPLETE', total_amount: 1, transaction_uuid: redirect.fields.transaction_uuid });
    const res = await call('pay', 'post', `/api/v1/billing/payments/${payment_id}/verify`, token).send({ query: { data: esewaCallback(redirect.fields) } });
    expect(res.body.payment).toMatchObject({ status: 'failed', failure_reason: 'AMOUNT_MISMATCH' });
  });

  it('Khalti: initiate returns the payment page; the lookup decides; a callback for another payment is refused', async () => {
    const original = config.KHALTI_SECRET_KEY;
    (config as { KHALTI_SECRET_KEY?: string }).KHALTI_SECRET_KEY = 'test_secret_key';
    try {
      mockFetch({ pidx: 'PIDX123', payment_url: 'https://test-pay.khalti.com/?pidx=PIDX123' });
      const start = await call('pay', 'post', '/api/v1/billing/pay', token).send({ provider: 'khalti' });
      expect(start.body.redirect).toEqual({ method: 'GET', url: 'https://test-pay.khalti.com/?pidx=PIDX123' });
      const wrong = await call('pay', 'post', `/api/v1/billing/payments/${start.body.payment_id}/verify`, token).send({ query: { pidx: 'OTHER' } });
      expect(wrong.body.error.code).toBe('CALLBACK_MISMATCH');
      vi.restoreAllMocks();
      mockFetch({ pidx: 'PIDX123', status: 'User canceled', total_amount: 99900 });
      const res = await call('pay', 'post', `/api/v1/billing/payments/${start.body.payment_id}/verify`, token).send({ query: { pidx: 'PIDX123', status: 'User canceled' } });
      expect(res.body.payment).toMatchObject({ status: 'failed', failure_reason: 'User canceled' });
    } finally {
      (config as { KHALTI_SECRET_KEY?: string }).KHALTI_SECRET_KEY = original;
    }
  });

  it('the sweep reconciles a payment whose payer never came back', async () => {
    const { payment_id, redirect } = await startEsewa();
    await models.Payment.collection.updateOne({ _id: payment_id as never }, { $set: { created_at: new Date(Date.now() - HOUR) } });
    mockFetch({ status: 'COMPLETE', total_amount: 999, transaction_uuid: redirect.fields.transaction_uuid });
    expect((await runBillingSweep()).reconciled).toBe(1);
    expect((await models.Payment.findById(payment_id).lean())!.status).toBe('paid');
  });

  it("another store cannot see or verify this store's payments and invoices", async () => {
    const other = await newStore('nosy');
    const mine = (await models.Payment.findOne({ store_id: ids.pay }).lean())!;
    const inv = (await models.Invoice.findOne({ store_id: ids.pay }).lean())!;
    expect((await call('nosy', 'post', `/api/v1/billing/payments/${mine._id}/verify`, other).send({})).status).toBe(404);
    expect((await call('nosy', 'get', `/api/v1/billing/invoices/${inv._id}`, other)).status).toBe(404);
    expect((await call('pay', 'get', '/api/v1/billing', other)).status).toBe(401); // token audience is the other store
  });
});

describe('staff invites', () => {
  it('an invite link sets a password once, then the person can log in', async () => {
    const t = await newStore('team');
    const inv = await call('team', 'post', '/api/v1/staff', t).send({ name: 'Maya', email: 'maya@team.test', role: 'manager' });
    const token = new URL(inv.body.invite_url).searchParams.get('token')!;
    expect((await call('team', 'post', '/api/v1/auth/login').send({ email: 'maya@team.test', password: 'whatever-123' })).status).toBe(401);
    const ok = await call('team', 'post', '/api/v1/auth/accept-invite').send({ token, password: 'maya-password-1' });
    expect(ok.status).toBe(200);
    expect(ok.body.user.role).toBe('manager');
    expect((await call('team', 'post', '/api/v1/auth/accept-invite').send({ token, password: 'other-password-1' })).body.error.code).toBe('INVITE_INVALID');
    await login('team', 'maya@team.test', 'maya-password-1');
    expect((await call('team', 'get', '/api/v1/billing', ok.body.access_token)).status).toBe(403); // managers never see billing
  });
});

describe('platform admin', () => {
  it('lives on its own host and realm: store tokens fail there, admin tokens fail on stores', async () => {
    const owner = await newStore('realm');
    expect((await request(app).post('/api/admin/v1/auth/login').set('Host', 'realm.shop.test').send({ email: 'root@platform.test', password: 'admin-password-long' })).status).toBe(404);
    expect((await admin('get', '/stores', owner)).status).toBe(401);
    expect((await call('realm', 'get', '/api/v1/products', adminToken)).status).toBe(401);
    expect((await admin('get', '/auth/me')).body.admin.email).toBe('root@platform.test');
  });

  it('rotates refresh tokens and ends every session when a used one comes back', async () => {
    const res = await adminLogin();
    const cookie = res.headers['set-cookie'][0].split(';')[0];
    const refresh = () => request(app).post('/api/admin/v1/auth/refresh').set('Host', 'admin.shop.test').set('Cookie', cookie);
    const first = await refresh();
    expect(first.status).toBe(200);
    expect((await refresh()).status).toBe(401); // reuse
    const next = first.headers['set-cookie'][0].split(';')[0];
    expect((await request(app).post('/api/admin/v1/auth/refresh').set('Host', 'admin.shop.test').set('Cookie', next)).status).toBe(401); // family revoked
  });

  it('suspends a store (payment does not lift it), reactivates it, and schedules deletion only with confirmation', async () => {
    const owner = await newStore('ctl');
    const id = ids.ctl;
    expect((await admin('post', `/stores/${id}/suspend`).send({ reason: 'Fraud report' })).body.store.status).toBe('suspended');
    expect((await call('ctl', 'get', '/api/v1/storefront')).body.error.code).toBe('STORE_UNAVAILABLE');
    const pay = await call('ctl', 'post', '/api/v1/billing/pay', owner).send({ provider: 'fake' });
    const ref = new URL(pay.body.redirect.url).searchParams.get('ref')!;
    await call('ctl', 'post', `/api/v1/billing/payments/${pay.body.payment_id}/verify`, owner).send({ query: { ref } });
    expect(await status('ctl')).toBe('suspended');
    expect((await admin('post', `/stores/${id}/reactivate`)).body.store.status).toBe('active'); // paid period running
    expect((await call('ctl', 'get', '/api/v1/storefront')).status).toBe(200);
    expect((await admin('post', `/stores/${id}/delete`).send({ confirm: 'wrong' })).status).toBe(400);
    const del = await admin('post', `/stores/${id}/delete`).send({ confirm: 'ctl' });
    expect(del.body.store).toMatchObject({ status: 'cancelled', status_reason: 'deleted_by_admin' });
    expect(new Date(del.body.store.delete_after).getTime()).toBeGreaterThan(Date.now() + 29 * DAY);
  });

  it('lists stores and revenue, manages support requests and starter templates', async () => {
    const list = await admin('get', '/stores?search=ctl');
    expect(list.body.items[0]).toMatchObject({ subdomain: 'ctl', plan: 'Starter' });
    const rev = await admin('get', '/revenue');
    expect(rev.status).toBe(200);
    expect(typeof rev.body.mrr).toBe('number');
    expect(rev.body.mrr).toBeGreaterThan(0); // "pay" and "life" are active on Starter
    const owner = await login('trial1', 'o@trial1.test');
    const req1 = await call('trial1', 'post', '/api/v1/support', owner).send({ subject: 'Help', message: 'How do I add a logo?' });
    expect(req1.status).toBe(201);
    expect((await call('limits', 'get', '/api/v1/support', await login('limits', 'o@limits.test'))).body.items).toHaveLength(0);
    const open = await admin('get', '/support?status=open');
    expect(open.body.items[0]).toMatchObject({ subject: 'Help', store: { subdomain: 'trial1' } });
    expect((await admin('patch', `/support/${req1.body.id}`).send({ status: 'closed' })).body.status).toBe('closed');

    const templates = await admin('get', '/theme-templates');
    expect(templates.body.items.length).toBe(9);
    const def = templates.body.items[0];
    await admin('patch', `/theme-templates/${def.id}`).send({ text: { ...def.text, subtext: 'Welcome to {store}!' } });
    await newStore('fromtpl');
    const themes = await call('fromtpl', 'get', '/api/v1/themes', await login('fromtpl', 'o@fromtpl.test'));
    expect(themes.body.themes.find((t: { id: string }) => t.id === themes.body.selected_theme_id).text.subtext).toBe('Welcome to Store fromtpl!');
  });
});
