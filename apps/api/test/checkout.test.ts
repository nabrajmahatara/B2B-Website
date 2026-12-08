// Business-type layouts, order types (takeaway / dine-in / delivery) and website checkout payments.
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { cache } from '../src/cache.js';
import { expireOrder } from '../src/checkout.js';
import { connect, disconnect, models } from '../src/db.js';
import { esewaSign } from '../src/payments.js';
import { createStore } from '../src/routes/signup.js';

const app = createApp();
let rs: MongoMemoryReplSet;
const PASSWORD = 'correct-horse-battery';
const ESEWA = { product_code: 'EPAYTEST', secret_key: 'store-own-esewa-secret' };
const ids: Record<string, string> = {};
const tokens: Record<string, string> = {};

const call = (sub: string, method: 'get' | 'post' | 'patch' | 'put', url: string, token?: string) => {
  const r = request(app)[method](url).set('Host', `${sub}.shop.test`);
  return token ? r.set('Authorization', `Bearer ${token}`) : r;
};
async function product(sub: string, qty: number, price = 25000) {
  const sku = `SKU-${Math.random().toString(36).slice(2, 8)}`;
  const res = await call(sub, 'post', '/api/v1/products', tokens[sub]).send({ name: `Item ${sku}`, online: true, variants: [{ sku, cost_price: 10000, selling_price: price, quantity: qty }] });
  expect(res.status).toBe(201);
  return res.body.variants[0].id as string;
}
const stock = async (variantId: string, sub = 'shop') => (await models.Variant.findOne({ _id: variantId, store_id: ids[sub] }).lean())!.quantity;
const order = async (id: string, sub: string) => (await models.Order.findOne({ _id: id, store_id: ids[sub] }).lean())!;
const voided = async (id: string, sub: string) => (await models.OrderItem.find({ order_id: id, store_id: ids[sub] }).lean()).map((i) => i.voided);
const customer = { name: 'Sita', phone: '9800000001', address: 'Lakeside, Pokhara' };
const checkout = (sub: string, body: Record<string, unknown>) => call(sub, 'post', '/api/v1/storefront/orders').send({ customer, ...body });
const settings = (over: Record<string, unknown> = {}) => ({
  cod: true, esewa: { enabled: false, product_code: '' }, khalti: { enabled: false }, bank: { enabled: false, bank_name: '', account_name: '', account_number: '' }, ...over,
});
/** eSewa's return: base64 JSON signed with the store's secret, as eSewa sends it. */
const esewaReturn = (uuid: string, total: string, secret = ESEWA.secret_key) => {
  const data: Record<string, string> = { transaction_code: 'X1', status: 'COMPLETE', total_amount: total, transaction_uuid: uuid, product_code: ESEWA.product_code, signed_field_names: 'transaction_code,status,total_amount,transaction_uuid,product_code,signed_field_names' };
  data.signature = esewaSign(data.signed_field_names.split(',').map((n) => `${n}=${data[n]}`).join(','), secret);
  return { data: Buffer.from(JSON.stringify(data)).toString('base64') };
};
/** What eSewa's status API answers, for the server-to-server check. */
const esewaStatus = (status: string, total_amount?: number) =>
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ status, total_amount }), { status: 200 }));

beforeAll(async () => {
  rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await connect(rs.getUri('checkout'));
  for (const [sub, business_type] of [['shop', 'clothing'], ['cafe', 'cafe'], ['grocer', 'grocery']] as const) {
    await createStore({ store_name: `Store ${sub}`, owner_name: 'O', email: `o@${sub}.test`, password: PASSWORD, subdomain: sub, business_type });
    ids[sub] = (await models.Store.findOne({ subdomain: sub }).lean())!._id as string;
    tokens[sub] = (await call(sub, 'post', '/api/v1/auth/login').send({ email: `o@${sub}.test`, password: PASSWORD })).body.access_token;
  }
});
afterEach(async () => {
  vi.restoreAllMocks();
  const ips = ['::ffff:127.0.0.1', '127.0.0.1', '::1'];
  await cache.del(...Object.values(ids).flatMap((id) => ips.flatMap((ip) => [`rl:checkout:${id}:${ip}`, `rl:checkout-pay:${id}:${ip}`, `rl:checkout-verify:${id}:${ip}`])));
});
afterAll(async () => {
  await disconnect();
  await rs?.stop();
});

describe('layout by business type', () => {
  it('each business type gets its layout; the owner can override it and go back to automatic', async () => {
    const layout = async (sub: string) => (await call(sub, 'get', '/api/v1/storefront')).body.store.layout;
    expect([await layout('shop'), await layout('cafe'), await layout('grocer')]).toEqual(['gallery', 'menu', 'shelf']);
    expect((await call('shop', 'patch', '/api/v1/store', tokens.shop).send({ storefront_layout: 'catalogue' })).body.layout).toBe('catalogue');
    expect(await layout('shop')).toBe('catalogue');
    const back = await call('shop', 'patch', '/api/v1/store', tokens.shop).send({ storefront_layout: null });
    expect(back.body).toMatchObject({ storefront_layout: null, layout: 'gallery' });
    expect(await layout('shop')).toBe('gallery');
  });
});

describe('order types', () => {
  it('a cafe takes takeaway orders without an address, dine-in needs a table, and refuses delivery until offered', async () => {
    const v = await product('cafe', 50);
    const store = (await call('cafe', 'get', '/api/v1/storefront')).body.store;
    expect(store.order_types).toEqual(['takeaway']);
    expect(store.checkout.methods).toEqual(['cod']);

    const delivery = await checkout('cafe', { items: [{ variant_id: v, quantity: 1 }], order_type: 'delivery' });
    expect(delivery.body.error.code).toBe('ORDER_TYPE_UNAVAILABLE');

    const takeaway = await checkout('cafe', { customer: { name: 'Ram', phone: '9800000002' }, items: [{ variant_id: v, quantity: 2, note: 'less sugar' }], order_type: 'takeaway' });
    expect(takeaway.status).toBe(201);
    expect(takeaway.body).toMatchObject({ status: 'new', order_type: 'takeaway', items: [{ quantity: 2, note: 'less sugar' }] });

    await call('cafe', 'patch', '/api/v1/store', tokens.cafe).send({ order_types: ['takeaway', 'dine_in'] });
    const noTable = await checkout('cafe', { items: [{ variant_id: v, quantity: 1 }], order_type: 'dine_in' });
    expect(noTable.status).toBe(400);
    expect(noTable.body.error.details.fields).toHaveProperty('table');
    const dineIn = await checkout('cafe', { items: [{ variant_id: v, quantity: 1 }], order_type: 'dine_in', table: '4' });
    expect(dineIn.body).toMatchObject({ status: 'new', order_type: 'dine_in', table: '4' });
  });

  it('a delivery order still needs an address', async () => {
    const v = await product('shop', 5);
    const res = await checkout('shop', { customer: { name: 'Hari', phone: '9800000003' }, items: [{ variant_id: v, quantity: 1 }] });
    expect(res.body.error.details.fields).toHaveProperty(['customer.address']);
  });
});

describe('payment settings', () => {
  it('gateway secrets are stored encrypted and never returned; a method must be set up before customers see it', async () => {
    const v = await product('shop', 5);
    expect((await checkout('shop', { items: [{ variant_id: v, quantity: 1 }], payment_method: 'khalti' })).body.error.code).toBe('PROVIDER_UNAVAILABLE');

    const noKey = await call('shop', 'put', '/api/v1/store/checkout', tokens.shop).send(settings({ khalti: { enabled: true } }));
    expect(noKey.status).toBe(400);
    const none = await call('shop', 'put', '/api/v1/store/checkout', tokens.shop).send(settings({ cod: false }));
    expect(none.status).toBe(400);

    const saved = await call('shop', 'put', '/api/v1/store/checkout', tokens.shop).send(settings({ esewa: { enabled: true, ...ESEWA } }));
    expect(saved.status).toBe(200);
    expect(saved.body.esewa).toEqual({ enabled: true, product_code: 'EPAYTEST', has_secret: true, qr: '' });
    expect(saved.body.offered).toEqual(['cod', 'esewa']);
    expect(JSON.stringify(saved.body)).not.toContain(ESEWA.secret_key);
    const raw = (await models.Store.findById(ids.shop).lean())!;
    expect(raw.checkout?.esewa?.secret_enc).toBeTruthy();
    expect(JSON.stringify(raw)).not.toContain(ESEWA.secret_key);

    // Saving again without the secret keeps it.
    const kept = await call('shop', 'put', '/api/v1/store/checkout', tokens.shop).send(settings({ esewa: { enabled: true, product_code: 'EPAYTEST' } }));
    expect(kept.body.esewa.has_secret).toBe(true);
    expect((await call('shop', 'get', '/api/v1/storefront')).body.store.checkout.methods).toEqual(['cod', 'esewa']);
  });
});

describe('eSewa checkout', () => {
  beforeAll(async () => {
    await call('shop', 'put', '/api/v1/store/checkout', tokens.shop).send(settings({ esewa: { enabled: true, ...ESEWA } }));
  });

  it('the order holds stock but is not paid until eSewa itself confirms; it counts as a sale only then', async () => {
    const v = await product('shop', 5);
    const res = await checkout('shop', { items: [{ variant_id: v, quantity: 2 }], payment_method: 'esewa' });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('pending_payment');
    expect(res.body.redirect).toMatchObject({ method: 'POST', fields: { product_code: 'EPAYTEST', total_amount: '500.00' } });
    const uuid = res.body.redirect.fields.transaction_uuid as string;
    expect(res.body.redirect.fields.success_url).toContain(`/checkout/return/${res.body.id}`);
    expect(await stock(v)).toBe(3);
    expect(await voided(res.body.id, 'shop')).toEqual([true]);

    // A forged return (wrong signature) is refused outright.
    const forged = await call('shop', 'post', `/api/v1/storefront/orders/${res.body.id}/verify`).send({ query: esewaReturn(uuid, '500.00', 'not-the-secret') });
    expect(forged.body.error.code).toBe('INVALID_SIGNATURE');

    // A real-looking return is not enough: eSewa's status API still says pending.
    esewaStatus('PENDING');
    const pending = await call('shop', 'post', `/api/v1/storefront/orders/${res.body.id}/verify`).send({ query: esewaReturn(uuid, '500.00') });
    expect(pending.body).toMatchObject({ payment: 'pending', order: { status: 'pending_payment' } });

    vi.restoreAllMocks();
    esewaStatus('COMPLETE', 500);
    const paid = await call('shop', 'post', `/api/v1/storefront/orders/${res.body.id}/verify`).send({ query: esewaReturn(uuid, '500.00') });
    expect(paid.body).toMatchObject({ payment: 'paid', order: { status: 'paid' } });
    expect(await voided(res.body.id, 'shop')).toEqual([false]);

    // The return page loading twice changes nothing.
    const again = await call('shop', 'post', `/api/v1/storefront/orders/${res.body.id}/verify`).send({ query: esewaReturn(uuid, '500.00') });
    expect(again.body.payment).toBe('paid');
    expect(((await order(res.body.id, 'shop')).history as { status: string }[]).filter((h) => h.status === 'paid')).toHaveLength(1);
  });

  it('a different amount, or a return for another payment, does not mark the order paid', async () => {
    const v = await product('shop', 5);
    const res = await checkout('shop', { items: [{ variant_id: v, quantity: 1 }], payment_method: 'esewa' });
    const other = await call('shop', 'post', `/api/v1/storefront/orders/${res.body.id}/verify`).send({ query: esewaReturn('someone-elses-payment', '250.00') });
    expect(other.body.error.code).toBe('PAYMENT_MISMATCH');
    esewaStatus('COMPLETE', 10);
    const short = await call('shop', 'post', `/api/v1/storefront/orders/${res.body.id}/verify`).send({ query: {} });
    expect(short.body).toMatchObject({ payment: 'failed', order: { status: 'pending_payment' } });
  });

  it('expiry asks eSewa first: a paid order whose return was lost is confirmed, an unpaid one is cancelled and restocked', async () => {
    const v = await product('shop', 4);
    const lost = (await checkout('shop', { items: [{ variant_id: v, quantity: 1 }], payment_method: 'esewa' })).body.id;
    const unpaid = (await checkout('shop', { items: [{ variant_id: v, quantity: 2 }], payment_method: 'esewa' })).body.id;
    expect(await stock(v)).toBe(1);

    esewaStatus('COMPLETE', 250);
    expect(await expireOrder(ids.shop, lost)).toBe(false);
    expect((await order(lost, 'shop')).status).toBe('paid');

    vi.restoreAllMocks();
    esewaStatus('NOT_FOUND');
    expect(await expireOrder(ids.shop, unpaid)).toBe(true);
    expect((await order(unpaid, 'shop')).status).toBe('cancelled');
    expect(await stock(v)).toBe(3);
  });

  it('cash on delivery is unchanged: placed as new, counted, and never expired', async () => {
    const v = await product('shop', 3);
    const res = await checkout('shop', { items: [{ variant_id: v, quantity: 1 }] });
    expect(res.body).toMatchObject({ status: 'new', payment_method: 'cod' });
    expect(res.body.redirect).toBeUndefined();
    expect(await voided(res.body.id, 'shop')).toEqual([false]);
    expect(await expireOrder(ids.shop, res.body.id)).toBe(false);
    expect((await order(res.body.id, 'shop')).status).toBe('new');
  });
});

describe('bank transfer', () => {
  it('shows the bank details, keeps the customer reference, and waits for staff to mark it paid', async () => {
    await call('grocer', 'put', '/api/v1/store/checkout', tokens.grocer).send(settings({
      bank: { enabled: true, bank_name: 'Nabil Bank', account_name: 'Grocer Pvt Ltd', account_number: '0123456789', note: 'Use your order number as the remark' },
    }));
    const v = await product('grocer', 10);
    const res = await checkout('grocer', { items: [{ variant_id: v, quantity: 3 }], payment_method: 'bank_transfer', bank_reference: 'FT-778812' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'pending_payment', bank: { bank_name: 'Nabil Bank', account_number: '0123456789' } });
    expect(res.body.redirect).toBeUndefined();
    expect((await order(res.body.id, 'grocer')).bank_reference).toBe('FT-778812');
    expect(await voided(res.body.id, 'grocer')).toEqual([true]);

    const marked = await call('grocer', 'post', `/api/v1/orders/${res.body.id}/status`, tokens.grocer).send({ status: 'paid' });
    expect(marked.body.status).toBe('paid');
    expect(await voided(res.body.id, 'grocer')).toEqual([false]);
    expect((await call('grocer', 'get', `/api/v1/storefront/orders/${res.body.id}`)).body.bank).toBeNull(); // paid: no need to show it
  });
});

describe('scan-to-pay QR codes', () => {
  it("shows each method's QR at checkout; an eSewa QR payment skips the gateway and waits for staff, like a bank transfer", async () => {
    const qr = { esewa: 'https://example.com/esewa-qr.png', bank: `/uploads/stores/${ids.grocer}/01a2-bank-qr.webp` };
    // Another store's upload is refused.
    const foreign = await call('grocer', 'put', '/api/v1/store/checkout', tokens.grocer).send(settings({ esewa: { enabled: true, product_code: '', qr: `/uploads/stores/${ids.shop}/x.webp` } }));
    expect(foreign.status).toBe(400);
    const saved = await call('grocer', 'put', '/api/v1/store/checkout', tokens.grocer).send(settings({
      esewa: { enabled: true, product_code: '', qr: qr.esewa }, // no keys: eSewa sandbox outside production
      bank: { enabled: true, bank_name: 'Nabil Bank', account_name: 'Grocer Pvt Ltd', account_number: '0123456789', qr: qr.bank },
    }));
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ esewa: { qr: qr.esewa }, bank: { qr: qr.bank }, khalti: { qr: '' } });
    expect((await call('grocer', 'get', '/api/v1/storefront')).body.store.checkout.qr).toEqual({ esewa: qr.esewa, bank_transfer: qr.bank });

    const v = await product('grocer', 10);
    const res = await checkout('grocer', { items: [{ variant_id: v, quantity: 1 }], payment_method: 'esewa', paid_by_qr: true, bank_reference: 'ESW-0042' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'pending_payment', qr: qr.esewa, qr_payment: true });
    expect(res.body.redirect).toBeUndefined(); // no gateway page
    const saved2 = await order(res.body.id, 'grocer');
    expect(saved2).toMatchObject({ qr_payment: true, bank_reference: 'ESW-0042' });
    expect((await call('grocer', 'get', `/api/v1/orders/${res.body.id}`, tokens.grocer)).body).toMatchObject({ qr_payment: true, bank_reference: 'ESW-0042' });
    expect((await call('grocer', 'post', `/api/v1/orders/${res.body.id}/status`, tokens.grocer).send({ status: 'paid' })).body.status).toBe('paid');

    // The normal eSewa button still goes to the gateway; a QR payment needs the store to have that QR.
    expect((await checkout('grocer', { items: [{ variant_id: v, quantity: 1 }], payment_method: 'esewa' })).body.redirect).toBeTruthy();
    await call('grocer', 'put', '/api/v1/store/checkout', tokens.grocer).send(settings({ esewa: { enabled: true, product_code: '' } }));
    expect((await checkout('grocer', { items: [{ variant_id: v, quantity: 1 }], payment_method: 'esewa', paid_by_qr: true })).status).toBe(400);
  });
});
