import { hash } from '@node-rs/argon2';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { connect, disconnect, models, plans, repos, subscriptions } from '../src/db.js';
import { expireOrder } from '../src/checkout.js';
import { createStore } from '../src/routes/signup.js';

const app = createApp();
let rs: MongoMemoryReplSet;
const PASSWORD = 'correct-horse-battery';

const call = (sub: string, method: 'get' | 'post' | 'patch', url: string, token?: string) => {
  const r = request(app)[method](url).set('Host', `${sub}.shop.test`);
  return token ? r.set('Authorization', `Bearer ${token}`) : r;
};
async function login(sub: string, email: string) {
  const res = await call(sub, 'post', '/api/v1/auth/login').send({ email, password: PASSWORD });
  expect(res.status).toBe(200);
  return res.body.access_token as string;
}
let A: string, B: string, staff: string, storeA: string;

async function product(qty: number, price = 50000, cost = 30000) {
  const sku = `SKU-${Math.random().toString(36).slice(2, 8)}`;
  const res = await call('alpha', 'post', '/api/v1/products', A).send({ name: `Item ${sku}`, variants: [{ sku, cost_price: cost, selling_price: price, quantity: qty }] });
  expect(res.status).toBe(201);
  return { productId: res.body.id as string, variantId: res.body.variants[0].id as string, sku };
}
const quantity = async (variantId: string) => (await models.Variant.findOne({ _id: variantId, store_id: storeA }).lean())!.quantity;
async function waitForJob(id: string) {
  for (let i = 0; i < 100; i++) {
    const res = await call('alpha', 'get', `/api/v1/jobs/${id}`, A);
    if (['done', 'failed'].includes(res.body.status)) return res.body;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('job did not finish');
}

beforeAll(async () => {
  rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await connect(rs.getUri('p2'));
  for (const sub of ['alpha', 'beta']) {
    await createStore({ store_name: `Store ${sub}`, owner_name: 'O', email: `o@${sub}.test`, password: PASSWORD, subdomain: sub, business_type: 'other' });
  }
  storeA = (await models.Store.findOne({ subdomain: 'alpha' }).lean())!._id as string;
  await subscriptions.update(storeA, { plan_id: (await plans.all()).find((p) => p.code === 'pro')!.id }); // purchasing + no limits
  await repos(storeA).users.insert({ email: 's@alpha.test', name: 'Staff', role: 'staff', password_hash: await hash(PASSWORD) });
  [A, B, staff] = await Promise.all([login('alpha', 'o@alpha.test'), login('beta', 'o@beta.test'), login('alpha', 's@alpha.test')]);
});
afterAll(async () => {
  await disconnect();
  await rs?.stop();
});

describe('sales', () => {
  it('only one of five concurrent POS sales gets the last unit', async () => {
    const { variantId } = await product(1);
    const results = await Promise.all(Array.from({ length: 5 }, () =>
      call('alpha', 'post', '/api/v1/orders', staff).send({ items: [{ variant_id: variantId, quantity: 1 }] })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409).every((r) => r.body.error.code === 'OUT_OF_STOCK')).toBe(true);
    expect(await quantity(variantId)).toBe(0);
    expect(await models.Order.countDocuments({ store_id: storeA, 'history.0.user_id': { $exists: true }, total: 50000 })).toBeGreaterThanOrEqual(1);
    expect(await models.StockMovement.countDocuments({ store_id: storeA, variant_id: variantId, reason: 'sold' })).toBe(1);
  });

  it('a multi-line order is all or nothing', async () => {
    const a = await product(5), b = await product(1);
    const res = await call('alpha', 'post', '/api/v1/orders', A).send({ items: [{ variant_id: a.variantId, quantity: 2 }, { variant_id: b.variantId, quantity: 2 }] });
    expect(res.status).toBe(409);
    expect(await quantity(a.variantId)).toBe(5); // the line that fitted was rolled back
  });

  it('website checkout prices from the database and reuses the customer by phone', async () => {
    const { variantId } = await product(3, 120000);
    const customer = { name: 'Sita', phone: '9800000001', address: 'Lalitpur, Ward 3' };
    const first = await call('alpha', 'post', '/api/v1/storefront/orders').send({ items: [{ variant_id: variantId, quantity: 2, unit_price: 1 }], customer });
    expect(first.status).toBe(201);
    expect(first.body.total).toBe(240000);
    await call('alpha', 'post', '/api/v1/storefront/orders').send({ items: [{ variant_id: variantId, quantity: 1 }], customer });
    expect(await models.Customer.countDocuments({ store_id: storeA, phone: '9800000001' })).toBe(1);
    expect(await quantity(variantId)).toBe(0);
  });

  it('an idempotency key turns a double-submitted sale into one order', async () => {
    const { variantId } = await product(10);
    const send = () => call('alpha', 'post', '/api/v1/orders', staff).set('Idempotency-Key', 'sale-1').send({ items: [{ variant_id: variantId, quantity: 3 }] });
    const [r1, r2] = await Promise.all([send(), send()]);
    expect(r1.body.id).toBe(r2.body.id);
    expect(await quantity(variantId)).toBe(7);
  });

  it('cancelling restocks exactly once, even when two people click at the same time', async () => {
    const { variantId } = await product(4);
    const order = await call('alpha', 'post', '/api/v1/storefront/orders').send({
      items: [{ variant_id: variantId, quantity: 3 }], customer: { name: 'Ram', phone: '9800000002', address: 'Kathmandu 44600' },
    });
    const id = (await models.Order.findOne({ store_id: storeA, number: order.body.number }).lean())!._id;
    expect(await quantity(variantId)).toBe(1);
    const [c1, c2] = await Promise.all([1, 2].map(() => call('alpha', 'post', `/api/v1/orders/${id}/status`, A).send({ status: 'cancelled' })));
    expect([c1.status, c2.status].sort()).toEqual([200, 409]);
    expect(await quantity(variantId)).toBe(4);
    expect(await models.OrderItem.countDocuments({ store_id: storeA, order_id: id, voided: true })).toBe(1);
  });

  it('refuses backwards transitions and lets only managers change status', async () => {
    const { variantId } = await product(2);
    const sale = await call('alpha', 'post', '/api/v1/orders', staff).send({ items: [{ variant_id: variantId, quantity: 1 }] });
    expect(sale.body.status).toBe('delivered');
    expect((await call('alpha', 'post', `/api/v1/orders/${sale.body.id}/status`, A).send({ status: 'paid' })).status).toBe(409);
    expect((await call('alpha', 'post', `/api/v1/orders/${sale.body.id}/status`, staff).send({ status: 'refunded' })).status).toBe(403);
    const refund = await call('alpha', 'post', `/api/v1/orders/${sale.body.id}/status`, A).send({ status: 'refunded' });
    expect(refund.body.status).toBe('refunded');
    expect(await quantity(variantId)).toBe(2);
  });
});

describe('purchasing', () => {
  async function orderedPo(variantId: string, qty: number) {
    const supplier = await call('alpha', 'post', '/api/v1/suppliers', A).send({ name: `Supplier ${Math.random()}` });
    const po = await call('alpha', 'post', '/api/v1/purchase-orders', A).send({ supplier_id: supplier.body.id, items: [{ variant_id: variantId, quantity: qty, unit_cost: 25000 }] });
    expect(po.status).toBe(201);
    expect((await call('alpha', 'post', `/api/v1/purchase-orders/${po.body.id}/order`, A)).status).toBe(200);
    return { id: po.body.id as string, itemId: po.body.items[0].id as string };
  }
  const receive = (id: string, itemId: string, qty: number, key?: string) => {
    const r = call('alpha', 'post', `/api/v1/purchase-orders/${id}/receive`, A);
    return (key ? r.set('Idempotency-Key', key) : r).send({ lines: [{ item_id: itemId, quantity: qty }] });
  };

  it('concurrent receipts never exceed the ordered quantity', async () => {
    const { variantId } = await product(0);
    const po = await orderedPo(variantId, 10);
    const results = await Promise.all([receive(po.id, po.itemId, 6), receive(po.id, po.itemId, 6)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await quantity(variantId)).toBe(6);
    const last = await receive(po.id, po.itemId, 4);
    expect(last.body.status).toBe('received');
    expect(await quantity(variantId)).toBe(10);
  });

  it('two concurrent partial receipts that complete the PO leave it marked received', async () => {
    const { variantId } = await product(0);
    const po = await orderedPo(variantId, 10);
    await Promise.all([receive(po.id, po.itemId, 5), receive(po.id, po.itemId, 5)]);
    const after = await call('alpha', 'get', `/api/v1/purchase-orders/${po.id}`, A);
    expect(after.body.status).toBe('received');
    expect(after.body.items[0].quantity_received).toBe(10);
    expect(await quantity(variantId)).toBe(10);
  });

  it('a retried receipt with the same key is applied once', async () => {
    const { variantId } = await product(0);
    const po = await orderedPo(variantId, 10);
    await Promise.all([receive(po.id, po.itemId, 3, 'rcv-1'), receive(po.id, po.itemId, 3, 'rcv-1')]);
    expect(await quantity(variantId)).toBe(3);
  });

  it('drafts cannot be received and received POs cannot be cancelled', async () => {
    const { variantId } = await product(0);
    const supplier = await call('alpha', 'post', '/api/v1/suppliers', A).send({ name: 'Draft supplier' });
    const draft = await call('alpha', 'post', '/api/v1/purchase-orders', A).send({ supplier_id: supplier.body.id, items: [{ variant_id: variantId, quantity: 1, unit_cost: 100 }] });
    expect((await receive(draft.body.id, draft.body.items[0].id, 1)).status).toBe(409);
    const po = await orderedPo(variantId, 1);
    await receive(po.id, po.itemId, 1);
    expect((await call('alpha', 'post', `/api/v1/purchase-orders/${po.id}/cancel`, A)).status).toBe(409);
  });
});

describe('fixes before phase 3', () => {
  it('receiving a PO at a new cost moves the cost price, and the next profit report uses it', async () => {
    const { variantId } = await product(0, 100000, 60000);
    const supplier = await call('alpha', 'post', '/api/v1/suppliers', A).send({ name: 'Cost Supplier' });
    const po = await call('alpha', 'post', '/api/v1/purchase-orders', A).send({ supplier_id: supplier.body.id, items: [{ variant_id: variantId, quantity: 5, unit_cost: 70000 }] });
    await call('alpha', 'post', `/api/v1/purchase-orders/${po.body.id}/order`, A);
    const rcv = await call('alpha', 'post', `/api/v1/purchase-orders/${po.body.id}/receive`, A).send({ lines: [{ item_id: po.body.items[0].id, quantity: 5 }] });
    expect(rcv.status).toBe(200);
    expect((await models.Variant.findOne({ _id: variantId, store_id: storeA }).lean())!.cost_price).toBe(70000);
    await call('alpha', 'post', '/api/v1/orders', A).send({ items: [{ variant_id: variantId, quantity: 2 }] });
    const best = await call('alpha', 'get', '/api/v1/reports/best-sellers', A);
    const row = best.body.items.find((x: { variant_id: string }) => x.variant_id === variantId);
    expect(row).toMatchObject({ units: 2, revenue: 200000, profit: 60000 }); // 2 x (1000 - 700), not 2 x (1000 - 600)
  });

  it('an unpaid pending-payment order expires: cancelled and restocked once; COD orders and orders staff moved on are left alone', async () => {
    const { variantId } = await product(5);
    const place = async (phone: string) => {
      const res = await call('alpha', 'post', '/api/v1/storefront/orders').send({ items: [{ variant_id: variantId, quantity: 2 }], customer: { name: 'Hari', phone, address: 'Pokhara 33700' } });
      expect(res.status).toBe(201);
      return (await models.Order.findOne({ store_id: storeA, number: res.body.number }).lean())!._id as string;
    };
    const abandoned = await place('9800000011');
    const handled = await place('9800000012');
    // These two are placed cash-on-delivery; make them unpaid bank-transfer orders, the kind that may expire.
    await models.Order.updateMany({ _id: { $in: [abandoned, handled] }, store_id: storeA }, { $set: { payment_method: 'bank_transfer', status: 'pending_payment' } });
    expect(await quantity(variantId)).toBe(1);
    await call('alpha', 'post', `/api/v1/orders/${handled}/status`, A).send({ status: 'paid' });

    const results = await Promise.all([expireOrder(storeA, abandoned), expireOrder(storeA, abandoned), expireOrder(storeA, handled)]);
    expect(results.filter(Boolean)).toHaveLength(1); // the duplicate run and the paid order are no-ops
    expect((await models.Order.findOne({ _id: abandoned, store_id: storeA }).lean())!.status).toBe('cancelled');
    expect((await models.Order.findOne({ _id: handled, store_id: storeA }).lean())!.status).toBe('paid');
    expect(await quantity(variantId)).toBe(3);

    const cod = await place('9800000013');
    expect(await expireOrder(storeA, cod)).toBe(false);
    expect((await models.Order.findOne({ _id: cod, store_id: storeA }).lean())!.status).toBe('new');
  });
});

describe('staff never see cost', () => {
  it('product list, detail, POS lookup, orders, overview and the CSV export omit cost for staff only', async () => {
    const { productId, variantId, sku } = await product(5, 50000, 30000);
    const sale = await call('alpha', 'post', '/api/v1/orders', staff).send({ items: [{ variant_id: variantId, quantity: 1 }] });
    const responses = await Promise.all([
      call('alpha', 'get', '/api/v1/products', staff), call('alpha', 'get', `/api/v1/products/${productId}`, staff),
      call('alpha', 'get', `/api/v1/variants/lookup?code=${sku}`, staff), call('alpha', 'get', `/api/v1/orders/${sale.body.id}`, staff),
      call('alpha', 'get', '/api/v1/store/overview', staff),
    ]);
    for (const r of responses) {
      expect(r.status).toBe(200);
      expect(JSON.stringify(r.body)).not.toMatch(/cost_price|unit_cost|stock_value/);
    }
    expect(responses[1].body.variants[0]).toMatchObject({ sku, selling_price: 50000, quantity: 4 }); // the rest is still there
    const csv = await call('alpha', 'get', '/api/v1/products/export', staff);
    expect(csv.text.split('\n')[0]).not.toContain('cost_price');
    expect(csv.text).toContain(sku);
    // owners still see cost
    expect((await call('alpha', 'get', `/api/v1/products/${productId}`, A)).body.variants[0].cost_price).toBe(30000);
    expect((await call('alpha', 'get', '/api/v1/products/export', A)).text.split('\n')[0]).toContain('cost_price');
  });
});

describe('reports and jobs', () => {
  it('sales and best sellers count completed sales and exclude refunds', async () => {
    const { variantId } = await product(10, 100000, 60000);
    await call('alpha', 'post', '/api/v1/orders', A).send({ items: [{ variant_id: variantId, quantity: 4 }] });
    const refunded = await call('alpha', 'post', '/api/v1/orders', A).send({ items: [{ variant_id: variantId, quantity: 2 }] });
    await call('alpha', 'post', `/api/v1/orders/${refunded.body.id}/status`, A).send({ status: 'refunded' });
    const best = await call('alpha', 'get', '/api/v1/reports/best-sellers', A);
    const row = best.body.items.find((x: { variant_id: string }) => x.variant_id === variantId);
    expect(row).toMatchObject({ units: 4, revenue: 400000, profit: 160000 });
    const sales = await call('alpha', 'get', '/api/v1/reports/sales?period=month', A);
    expect(sales.status).toBe(200);
    expect(sales.body.items.length).toBeGreaterThan(0);
    expect((await call('alpha', 'get', '/api/v1/reports/summary', staff)).status).toBe(403);
  });

  it('exports a report through the job queue', async () => {
    const job = await call('alpha', 'post', '/api/v1/reports/exports', A).send({ report: 'best_sellers' });
    expect(job.status).toBe(202);
    expect((await waitForJob(job.body.id)).status).toBe('done');
    const csv = await call('alpha', 'get', `/api/v1/jobs/${job.body.id}/download`, A);
    expect(csv.text.split('\r\n')[0]).toBe('name,sku,units,revenue,profit');
  });

  it('imports products from CSV: creates, updates by SKU, and reports bad rows', async () => {
    const { sku } = await product(5);
    const csv = [
      'name,category,sku,cost_price,selling_price,quantity,size',
      'Wool Hat,Hats,HAT-S,200,450.50,7,S',
      'Wool Hat,Hats,HAT-M,200,450.50,3,M',
      `Renamed,Misc,${sku},300,800,9,`,
      'Broken,Misc,BRK-1,abc,100,1,',
    ].join('\n');
    const res = await call('alpha', 'post', '/api/v1/products/import', A).set('Content-Type', 'text/csv').send(csv);
    expect(res.status).toBe(202);
    const job = await waitForJob(res.body.id);
    expect(job.summary).toMatchObject({ created: 2, updated: 1, failed: 1 });
    expect(job.summary.errors[0].row).toBe(5);
    const hat = await models.Variant.findOne({ store_id: storeA, sku: 'HAT-S' }).lean();
    expect(hat).toMatchObject({ selling_price: 45050, quantity: 7 });
    expect(await models.Product.countDocuments({ store_id: storeA, name: 'Wool Hat' })).toBe(1);
    const updated = await models.Variant.findOne({ store_id: storeA, sku }).lean();
    expect(updated).toMatchObject({ quantity: 9, cost_price: 30000 });
    const exported = await call('alpha', 'get', '/api/v1/products/export', A);
    expect(exported.text).toContain('HAT-M');
  });
});

describe('tenant isolation (phase 2)', () => {
  it("store B cannot see store A's orders, customers or purchase orders", async () => {
    const { variantId } = await product(5);
    const sale = await call('alpha', 'post', '/api/v1/orders', A).send({ items: [{ variant_id: variantId, quantity: 1 }] });
    const customer = await call('alpha', 'post', '/api/v1/customers', A).send({ name: 'Private Person', phone: '9811111111' });
    expect((await call('beta', 'get', `/api/v1/orders/${sale.body.id}`, B)).status).toBe(404);
    expect((await call('beta', 'get', `/api/v1/customers/${customer.body.id}`, B)).status).toBe(404);
    expect((await call('beta', 'post', '/api/v1/orders', B).send({ items: [{ variant_id: variantId, quantity: 1 }] })).status).toBe(400);
    expect((await call('beta', 'get', '/api/v1/customers', B)).body.items).toHaveLength(0);
  });
});
