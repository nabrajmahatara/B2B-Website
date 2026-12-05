import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { connect, disconnect, models, repos } from '../src/db.js';
import { createStore } from '../src/routes/signup.js';

const app = createApp();
let rs: MongoMemoryReplSet;
const PASSWORD = 'correct-horse-battery';

const at = (sub: string) => ({
  get: (url: string, token?: string) => auth(request(app).get(url).set('Host', `${sub}.shop.test`), token),
  post: (url: string, body?: object, token?: string) => auth(request(app).post(url).set('Host', `${sub}.shop.test`), token).send(body),
  patch: (url: string, body: object, token?: string) => auth(request(app).patch(url).set('Host', `${sub}.shop.test`), token).send(body),
  del: (url: string, token?: string) => auth(request(app).delete(url).set('Host', `${sub}.shop.test`), token),
});
const auth = (r: request.Test, token?: string) => (token ? r.set('Authorization', `Bearer ${token}`) : r);

async function login(sub: string, email: string) {
  const res = await at(sub).post('/api/v1/auth/login', { email, password: PASSWORD });
  expect(res.status).toBe(200);
  return { token: res.body.access_token as string, cookie: res.headers['set-cookie'][0].split(';')[0] as string };
}
const product = (sku: string, quantity = 5) => ({
  name: `Product ${sku}`, variants: [{ sku, cost_price: 100, selling_price: 250, quantity }],
});

let a: { token: string; storeId: string };
let b: { token: string; storeId: string };

beforeAll(async () => {
  rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await connect(rs.getUri('test'));
  for (const sub of ['alpha', 'beta']) {
    await createStore({ store_name: `Store ${sub}`, owner_name: 'Owner', email: `owner@${sub}.test`, password: PASSWORD, subdomain: sub, business_type: 'other' });
  }
  a = { token: (await login('alpha', 'owner@alpha.test')).token, storeId: (await models.Store.findOne({ subdomain: 'alpha' }).lean())!._id as string };
  b = { token: (await login('beta', 'owner@beta.test')).token, storeId: (await models.Store.findOne({ subdomain: 'beta' }).lean())!._id as string };
});
afterAll(async () => {
  await disconnect();
  await rs?.stop();
});

describe('signup', () => {
  const body = { store_name: 'New Shop', owner_name: 'N', email: 'n@n.test', password: PASSWORD, business_type: 'other' };
  it('rejects reserved and taken subdomains', async () => {
    expect((await request(app).post('/api/v1/signup').send({ ...body, subdomain: 'admin' })).status).toBe(400);
    const taken = await request(app).post('/api/v1/signup').send({ ...body, subdomain: 'alpha' });
    expect(taken.status).toBe(409);
    expect(taken.body.error.details.fields.subdomain).toBeDefined();
  });
  it('creates the store with its starter themes', async () => {
    const res = await request(app).post('/api/v1/signup').send({ ...body, subdomain: 'fresh-shop' });
    expect(res.status).toBe(201);
    const sf = await at('fresh-shop').get('/api/v1/storefront');
    expect(sf.body.theme.name).toBe('Default');
  });
});

describe('tenant isolation', () => {
  it("store A cannot read or change store B's product", async () => {
    const created = await at('beta').post('/api/v1/products', product('B-1'), b.token);
    expect(created.status).toBe(201);
    const id = created.body.id;
    const variantId = created.body.variants[0].id;
    expect((await at('alpha').get(`/api/v1/products/${id}`, a.token)).status).toBe(404);
    expect((await at('alpha').patch(`/api/v1/products/${id}`, { name: 'pwned' }, a.token)).status).toBe(404);
    expect((await at('alpha').post(`/api/v1/variants/${variantId}/adjustments`, { type: 'set', amount: 0, reason: 'recount' }, a.token)).status).toBe(404);
    expect((await at('alpha').get('/api/v1/products', a.token)).body.items.map((p: { id: string }) => p.id)).not.toContain(id);
    expect((await at('beta').get(`/api/v1/products/${id}`, b.token)).body.name).toBe('Product B-1');
  });
  it("a token for store A is rejected on store B's host", async () => {
    expect((await at('beta').get('/api/v1/products', a.token)).status).toBe(401);
  });
  it('a refresh cookie from store A does not work on store B', async () => {
    const { cookie } = await login('alpha', 'owner@alpha.test');
    expect((await request(app).post('/api/v1/auth/refresh').set('Host', 'beta.shop.test').set('Cookie', cookie)).status).toBe(401);
  });
  it('the repository guard refuses unscoped queries', async () => {
    await expect(models.Product.find({}).lean()).rejects.toThrow(/Tenant guard/);
    await expect(models.Variant.aggregate([{ $group: { _id: null } }])).rejects.toThrow(/Tenant guard/);
  });
  it('the request body cannot choose the tenant', async () => {
    const res = await at('alpha').post('/api/v1/products', { ...product('A-SPOOF'), store_id: b.storeId }, a.token);
    expect(res.status).toBe(201);
    expect(res.body.store_id).toBe(a.storeId);
  });
});

describe('stock', () => {
  it('records every change and refuses to go below zero', async () => {
    const p = await at('alpha').post('/api/v1/products', product('A-STOCK', 3), a.token);
    const v = p.body.variants[0].id;
    expect((await at('alpha').post(`/api/v1/variants/${v}/adjustments`, { type: 'delta', amount: -5, reason: 'damaged' }, a.token)).status).toBe(409);
    const ok = await at('alpha').post(`/api/v1/variants/${v}/adjustments`, { type: 'delta', amount: -2, reason: 'damaged' }, a.token);
    expect(ok.body).toMatchObject({ quantity_before: 3, quantity_after: 1, delta: -2 });
    const moves = await at('alpha').get(`/api/v1/variants/${v}/movements`, a.token);
    expect(moves.body.items.map((m: { reason: string }) => m.reason)).toEqual(['damaged', 'initial']);
  });
  it('concurrent decrements never oversell', async () => {
    const p = await at('alpha').post('/api/v1/products', product('A-RACE', 5), a.token);
    const v = p.body.variants[0].id;
    const results = await Promise.all(Array.from({ length: 10 }, () =>
      at('alpha').post(`/api/v1/variants/${v}/adjustments`, { type: 'delta', amount: -1, reason: 'damaged' }, a.token)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(5);
    const after = await at('alpha').get(`/api/v1/products/${p.body.id}`, a.token);
    expect(after.body.variants[0].quantity).toBe(0);
    expect(await models.StockMovement.countDocuments({ store_id: a.storeId, variant_id: v })).toBe(6); // initial + 5
  });
  it('an idempotency key makes a retried adjustment apply once', async () => {
    const p = await at('alpha').post('/api/v1/products', product('A-IDEM', 0), a.token);
    const v = p.body.variants[0].id;
    const send = () => at('alpha').post(`/api/v1/variants/${v}/adjustments`, { type: 'delta', amount: 4, reason: 'received' }, a.token).set('Idempotency-Key', 'k-1');
    const [r1, r2] = await Promise.all([send(), send()]);
    expect(r1.body.id).toBe(r2.body.id);
    expect((await at('alpha').get(`/api/v1/products/${p.body.id}`, a.token)).body.variants[0].quantity).toBe(4);
  });
});

describe('permissions', () => {
  it('staff can view stock but not edit it', async () => {
    const { hash } = await import('@node-rs/argon2');
    await repos(a.storeId).users.insert({ email: 'staff@alpha.test', name: 'Staff', role: 'staff', password_hash: await hash(PASSWORD) });
    const { token } = await login('alpha', 'staff@alpha.test');
    expect((await at('alpha').get('/api/v1/products', token)).status).toBe(200);
    expect((await at('alpha').post('/api/v1/products', product('A-STAFF'), token)).status).toBe(403);
    expect((await at('alpha').get('/api/v1/themes', token)).status).toBe(403);
  });
});

describe('sessions', () => {
  it('rotates refresh tokens and kills the family on reuse', async () => {
    const { cookie } = await login('alpha', 'owner@alpha.test');
    const refresh = (c: string) => request(app).post('/api/v1/auth/refresh').set('Host', 'alpha.shop.test').set('Cookie', c);
    const first = await refresh(cookie);
    expect(first.status).toBe(200);
    const next = first.headers['set-cookie'][0].split(';')[0];
    expect((await refresh(cookie)).status).toBe(401); // the old token was replayed
    expect((await refresh(next)).status).toBe(401); // so the new one is revoked too
  });
});

describe('themes', () => {
  it('refuses to delete the live theme, allows others, and serves the new live theme', async () => {
    const list = await at('alpha').get('/api/v1/themes', a.token);
    const selected = list.body.selected_theme_id;
    const other = list.body.themes.find((t: { id: string }) => t.id !== selected);
    expect((await at('alpha').del(`/api/v1/themes/${selected}`, a.token)).status).toBe(409);
    expect((await at('alpha').post(`/api/v1/themes/${other.id}/activate`, {}, a.token)).status).toBe(204);
    expect((await at('alpha').get('/api/v1/storefront')).body.theme.id).toBe(other.id);
    expect((await at('alpha').del(`/api/v1/themes/${selected}`, a.token)).status).toBe(204);
  });
  it('rejects values that could inject code', async () => {
    const list = await at('alpha').get('/api/v1/themes', a.token);
    const id = list.body.themes[0].id;
    const bad = await at('alpha').patch(`/api/v1/themes/${id}`, { colors: { ...list.body.themes[0].colors, accent: 'red;}</style><script>' } }, a.token);
    expect(bad.status).toBe(400);
    expect((await at('alpha').patch(`/api/v1/themes/${id}`, { fonts: { heading: 'Comic Sans', body: 'Inter' } }, a.token)).status).toBe(400);
  });
});
