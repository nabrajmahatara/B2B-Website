// Website customer accounts and the birthday offer.
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { monthDayIn } from '@platform/shared';
import { createApp } from '../src/app.js';
import { cache } from '../src/cache.js';
import { connect, disconnect, models } from '../src/db.js';
import { sent } from '../src/email.js';
import { splitDiscount } from '../src/routes/orders.js';
import { createStore } from '../src/routes/signup.js';

const app = createApp();
let rs: MongoMemoryReplSet;
let storeId = '';
let owner = '';
const PASSWORD = 'correct-horse-battery';
const today = `2000-${monthDayIn('Asia/Kathmandu')}`; // 2000 is a leap year, so 29 Feb works too

const call = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, auth?: { token?: string; cookie?: string }) => {
  let r = request(app)[method](url).set('Host', 'acct.shop.test');
  if (auth?.token) r = r.set('Authorization', `Bearer ${auth.token}`);
  if (auth?.cookie) r = r.set('Cookie', auth.cookie);
  return r;
};
const cookieOf = (res: request.Response) => {
  const c = ([] as string[]).concat(res.headers['set-cookie'] ?? []).find((x) => x.startsWith('cs='));
  return c?.split(';')[0];
};
const signup = (email: string, date_of_birth = '') => call('post', '/api/v1/storefront/account/signup').send({ name: 'Asha', email, password: PASSWORD, date_of_birth });
const account = (cookie?: string) => call('get', '/api/v1/storefront/account', { cookie });
const backdate = (email: string, days: number) =>
  models.Customer.collection.updateOne({ store_id: storeId, email }, { $set: { created_at: new Date(Date.now() - days * 86400e3) } });
let variant = '';
let product = '';
const order = (cookie: string | undefined, extra: Record<string, unknown> = {}) => call('post', '/api/v1/storefront/orders', { cookie })
  .send({ customer: { name: 'Asha', phone: '9800000077', address: 'Thamel, Kathmandu' }, items: [{ variant_id: variant, quantity: 3 }], ...extra });

beforeAll(async () => {
  rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await connect(rs.getUri('account'));
  await createStore({ store_name: 'Acct', owner_name: 'O', email: 'o@acct.test', password: PASSWORD, subdomain: 'acct', business_type: 'clothing' });
  storeId = (await models.Store.findOne({ subdomain: 'acct' }).lean())!._id as string;
  owner = (await call('post', '/api/v1/auth/login').send({ email: 'o@acct.test', password: PASSWORD })).body.access_token;
  const p = await call('post', '/api/v1/products', { token: owner }).send({ name: 'Kurta', online: true, variants: [{ sku: 'K-1', cost_price: 500, selling_price: 1999, quantity: 100 }] });
  variant = p.body.variants[0].id;
  product = p.body.id;
});
afterEach(async () => {
  const ips = ['::ffff:127.0.0.1', '127.0.0.1', '::1'];
  await cache.del(...ips.flatMap((ip) => [`rl:checkout:${storeId}:${ip}`, `rl:csignup:ip:${ip}`, `rl:clogin:ip:${ip}`]));
});
afterAll(async () => {
  await disconnect();
  await rs?.stop();
});

describe('customer accounts', () => {
  it('signs up, stays logged in with a cookie, logs out, and never exposes the password hash', async () => {
    const res = await signup('asha@example.com');
    expect(res.status).toBe(201);
    const cookie = cookieOf(res)!;
    expect(cookie).toBeTruthy();
    expect((await account(cookie)).body.customer).toEqual({ name: 'Asha', email: 'asha@example.com', date_of_birth: '' });
    expect((await account()).status).toBe(204);

    const list = await call('get', '/api/v1/customers', { token: owner });
    expect(JSON.stringify(list.body)).not.toMatch(/password_hash|reset_token/);
    // A staff token does not work as a customer session, and a customer cookie does not open the dashboard API.
    expect((await call('get', '/api/v1/customers', { cookie })).status).toBe(401);

    expect((await signup('asha@example.com')).body.error.code).toBe('ACCOUNT_EXISTS');
    expect((await call('post', '/api/v1/storefront/account/login').send({ email: 'asha@example.com', password: 'wrong-password-1' })).status).toBe(401);
    const login = await call('post', '/api/v1/storefront/account/login').send({ email: 'ASHA@example.com', password: PASSWORD });
    expect(login.status).toBe(200);

    expect((await call('post', '/api/v1/storefront/account/logout', { cookie })).status).toBe(204);
    expect((await account(cookie)).status).toBe(204);
  });

  it('an email the store already knows gets a set-password link instead of an account, then sees its past orders', async () => {
    const staffMade = await call('post', '/api/v1/customers', { token: owner }).send({ name: 'Bikash', email: 'bikash@example.com', phone: '9811111111' });
    expect(staffMade.status).toBe(201);
    const pos = await call('post', '/api/v1/orders', { token: owner }).send({ items: [{ variant_id: variant, quantity: 1 }], customer_id: staffMade.body.id });
    expect(pos.status).toBe(201);

    const res = await signup('bikash@example.com');
    expect(res.status).toBe(202);
    expect(cookieOf(res)).toBeUndefined();
    const token = /token=([\w-]+)/.exec(sent.at(-1)!.text)![1];
    expect(sent.at(-1)!.to).toBe('bikash@example.com');

    const set = await call('post', '/api/v1/storefront/account/reset-password').send({ token, password: 'a-brand-new-password' });
    expect(set.status).toBe(200);
    const mine = await account(cookieOf(set));
    expect(mine.body.orders).toEqual([expect.objectContaining({ number: pos.body.number, channel: 'pos' })]);
    // The link works once.
    expect((await call('post', '/api/v1/storefront/account/reset-password').send({ token, password: 'another-password-1' })).status).toBe(400);
  });

  it('forgot password answers the same whether or not the email has an account', async () => {
    const before = sent.length;
    expect((await call('post', '/api/v1/storefront/account/forgot-password').send({ email: 'nobody@example.com' })).status).toBe(204);
    expect(sent.length).toBe(before);
    expect((await call('post', '/api/v1/storefront/account/forgot-password').send({ email: 'asha@example.com' })).status).toBe(204);
    expect(sent.length).toBe(before + 1);
  });
});

describe('birthday offer', () => {
  it('splits a discount over the lines without losing a rupee', () => {
    expect(splitDiscount([1000, 333, 667], 200)).toEqual([900, 300, 600]);
    const out = splitDiscount([999, 1, 1], 100);
    expect(out.reduce((a, b) => a + b, 0)).toBe(901);
    expect(splitDiscount([500], 0)).toEqual([500]);
  });

  it('on their birthday a customer sees the greeting; the code takes the store percent off once a year; cancelling gives it back', async () => {
    expect((await call('put', '/api/v1/store/birthday', { token: owner }).send({ enabled: true, code: 'bday10', percent: 10 })).body).toEqual({ enabled: true, code: 'BDAY10', percent: 10 });
    const res = await signup('ram@example.com', today);
    const cookie = cookieOf(res)!;

    // A brand-new account gets the greeting but no code: otherwise anyone could sign up with today's date.
    expect((await account(cookie)).body.birthday).toEqual({ offer: null });
    expect((await order(cookie, { discount_code: 'BDAY10' })).body.error.code).toBe('DISCOUNT_INVALID');

    await backdate('ram@example.com', 31);
    expect((await account(cookie)).body.birthday).toEqual({ offer: { code: 'BDAY10', percent: 10 } });
    // Not without being logged in, and not a made-up code.
    expect((await order(undefined, { discount_code: 'BDAY10' })).body.error.code).toBe('DISCOUNT_INVALID');
    expect((await order(cookie, { discount_code: 'FREE50' })).body.error.code).toBe('DISCOUNT_INVALID');

    const placed = await order(cookie, { discount_code: 'bday10' });
    expect(placed.status).toBe(201);
    expect(placed.body).toMatchObject({ total: 5397, discount: 600, discount_code: 'BDAY10' }); // 3 × 1999 = 5997, 10% = 600
    const items = await models.OrderItem.find({ store_id: storeId, order_id: placed.body.id }).lean();
    expect(items.reduce((s, i) => s + Number(i.line_total), 0)).toBe(5397); // reports add up line totals

    expect((await account(cookie)).body).toMatchObject({ birthday: { offer: null }, orders: [{ id: placed.body.id }] });
    expect((await order(cookie, { discount_code: 'BDAY10' })).body.error.code).toBe('DISCOUNT_INVALID');

    expect((await call('post', `/api/v1/orders/${placed.body.id}/status`, { token: owner }).send({ status: 'cancelled' })).status).toBe(200);
    expect((await account(cookie)).body.birthday).toEqual({ offer: { code: 'BDAY10', percent: 10 } });

    // Switched off: the greeting stays, the code goes.
    await call('put', '/api/v1/store/birthday', { token: owner }).send({ enabled: false, code: 'BDAY10', percent: 10 });
    expect((await account(cookie)).body.birthday).toEqual({ offer: null });
  });

  it('a logged-in order is linked to the account, not matched by phone', async () => {
    const res = await signup('sita@example.com');
    const placed = await order(cookieOf(res));
    expect(placed.status).toBe(201);
    const o = await models.Order.findOne({ store_id: storeId, _id: placed.body.id }).lean();
    const c = await models.Customer.findOne({ store_id: storeId, email: 'sita@example.com' }).lean();
    expect(o!.customer_id).toBe(c!._id);
  });
});

describe('wishlist', () => {
  it('saves and removes products for the logged-in customer only, and lists them through the product list', async () => {
    const cookie = cookieOf(await signup('wish@example.com'))!;
    const save = (id: string, c = cookie) => call('put', `/api/v1/storefront/account/wishlist/${id}`, { cookie: c });
    expect((await save(product, '')).status).toBe(401); // logged out
    expect((await save(product)).status).toBe(204);
    expect((await save(product)).status).toBe(204); // saving twice keeps one
    expect((await save('no-such-product')).status).toBe(404);
    expect((await account(cookie)).body.wishlist).toEqual([product]);

    const list = await call('get', `/api/v1/storefront/products?ids=${product}`);
    expect(list.body.items.map((x: { id: string; name: string }) => x.name)).toEqual(['Kurta']);
    // A product taken off the website drops out of the list (its id may stay saved) and cannot be saved again.
    await call('patch', `/api/v1/products/${product}`, { token: owner }).send({ online: false });
    expect((await call('get', `/api/v1/storefront/products?ids=${product}`)).body.items).toEqual([]);
    expect((await save(product)).status).toBe(404);
    await call('patch', `/api/v1/products/${product}`, { token: owner }).send({ online: true });

    expect((await call('delete', `/api/v1/storefront/account/wishlist/${product}`, { cookie })).status).toBe(204);
    expect((await account(cookie)).body.wishlist).toEqual([]);
  });
});
