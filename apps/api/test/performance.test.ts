// Every query the main screens send must use an index. This records the queries MongoDB receives while the API serves
// the storefront, the dashboard lists, sales and reports, then asks MongoDB how it would run each one.
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { connect, disconnect } from '../src/db.js';
import { createStore } from '../src/routes/signup.js';

const app = createApp();
let rs: MongoMemoryReplSet;
type Seen = { collection: string; method: string; filter: Record<string, unknown>; sort?: Record<string, 1 | -1> };
const seen: Seen[] = [];
// Small platform-wide tables, read whole on purpose (a handful of rows each).
const WHOLE_TABLE_OK = new Set(['plans', 'theme_templates']);
// Paged lists that grow without bound: these must also be sorted by the index. Elsewhere an in-memory sort of a small
// set already narrowed by an index (a product's variants, an order's lines, a store's themes) is fine.
const PAGED = new Set(['products', 'orders', 'customers', 'audit_logs', 'stock_movements', 'purchase_orders', 'invoices', 'payments', 'jobs']);

const call = (method: 'get' | 'post' | 'patch', url: string, token?: string) => {
  const r = request(app)[method](url).set('Host', 'perf.shop.test');
  return token ? r.set('Authorization', `Bearer ${token}`) : r;
};

beforeAll(async () => {
  rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' }, instanceOpts: [{ launchTimeout: 60_000 }] });
  await connect(rs.getUri('perf'));
  const { ensurePlans } = await import('../src/billing.js');
  await ensurePlans();
  await createStore({ store_name: 'Perf', owner_name: 'Owner', email: 'o@perf.test', password: 'correct-horse-battery', subdomain: 'perf', business_type: 'other' });
}, 120_000);
afterAll(async () => { mongoose.set('debug', false); await disconnect(); await rs?.stop(); });

describe('query plans', () => {
  it('main screens use indexes, never a full collection scan', async () => {
    const token = (await call('post', '/api/v1/auth/login').send({ email: 'o@perf.test', password: 'correct-horse-battery' })).body.access_token;
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const p = await call('post', '/api/v1/products', token).send({ name: `Item ${i}`, category: i % 2 ? 'Shawls' : 'Caps', variants: [{ sku: `P-${i}`, barcode: `890000${i}`, cost_price: 100, selling_price: 250, quantity: 50 }] });
      ids.push(p.body.variants[0].id);
    }
    const customer = { name: 'Sita', phone: '9800000001', address: 'Lalitpur' };

    mongoose.set('debug', (collection: string, method: string, filter: unknown, ...rest: unknown[]) => {
      const opts = rest.find((r) => r && typeof r === 'object' && 'sort' in (r as object)) as { sort?: Record<string, 1 | -1> } | undefined;
      if (['find', 'findOne', 'countDocuments', 'findOneAndUpdate', 'updateOne', 'updateMany', 'deleteMany'].includes(method)) {
        seen.push({ collection, method, filter: (filter ?? {}) as Record<string, unknown>, sort: opts?.sort });
      }
    });
    // Storefront
    await call('get', '/api/v1/storefront');
    const list = await call('get', '/api/v1/storefront/products?category=Shawls');
    await call('get', `/api/v1/storefront/products/${list.body.items[0].id}`);
    await call('post', '/api/v1/storefront/orders').send({ items: [{ variant_id: ids[0], quantity: 1 }], customer });
    // Dashboard
    await call('get', '/api/v1/products?status=active&page=1', token);
    await call('get', '/api/v1/products?search=Item&low_stock=1', token);
    await call('get', '/api/v1/store/overview', token);
    await call('post', '/api/v1/orders', token).set('Idempotency-Key', 'perf-sale-1').send({ items: [{ variant_id: ids[1], quantity: 2 }] });
    await call('get', '/api/v1/orders?limit=20', token);
    await call('get', '/api/v1/customers', token);
    await call('get', '/api/v1/store/audit', token);
    await call('get', `/api/v1/variants/${ids[2]}/movements`, token);
    await call('get', '/api/v1/variants/lookup?code=8900003', token);
    mongoose.set('debug', false);

    expect(seen.length).toBeGreaterThan(20);
    const scans: string[] = [];
    const db = mongoose.connection.db!;
    for (const q of seen) {
      if (WHOLE_TABLE_OK.has(q.collection) || q.filter._id) continue; // _id lookups always use the primary index
      const cursor = db.collection(q.collection).find(q.filter);
      if (q.sort) cursor.sort(q.sort);
      const plan = JSON.stringify((await cursor.explain('queryPlanner')).queryPlanner.winningPlan);
      if (plan.includes('COLLSCAN') || (PAGED.has(q.collection) && plan.includes('"SORT"'))) scans.push(`${q.collection}.${q.method} ${JSON.stringify(q.filter)} sort=${JSON.stringify(q.sort ?? {})}: ${plan.includes('COLLSCAN') ? 'COLLSCAN' : 'in-memory SORT'}`);
    }
    expect([...new Set(scans)]).toEqual([]);
  });
});
