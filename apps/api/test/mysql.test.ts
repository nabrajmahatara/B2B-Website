// MongoDB -> MySQL data-import test. Runs only when MYSQL_TEST_URL points at a MySQL 8 server, e.g.:
//   docker compose --profile mysql up -d mysql
//   MYSQL_TEST_URL=mysql://root:dev-root-password@127.0.0.1:3306 pnpm --filter @platform/api test mysql
import { hash } from '@node-rs/argon2';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mysql from 'mysql2/promise';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { connect, disconnect, models, platformAdmins, stores } from '../src/db.js';
import { migrateToMysql } from '../src/mysql/migrate.js';
import { createStore } from '../src/routes/signup.js';

const URL = process.env.MYSQL_TEST_URL;
const DB = `platform_import_test_${process.pid}`;

describe.skipIf(!URL)('MongoDB to MySQL import', () => {
  const app = createApp();
  let rs: MongoMemoryReplSet;
  let my: mysql.Connection;
  let storeId = '';
  const call = (method: 'get' | 'post' | 'patch', url: string, token?: string) => {
    const r = request(app)[method](url).set('Host', 'shop1.shop.test');
    return token ? r.set('Authorization', `Bearer ${token}`) : r;
  };

  beforeAll(async () => {
    rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' }, instanceOpts: [{ launchTimeout: 60_000 }] });
    await connect(rs.getUri('mysqltest'));
    const { ensurePlans } = await import('../src/billing.js');
    await ensurePlans();
    await platformAdmins.insert({ email: 'root@platform.test', name: 'Root', password_hash: await hash('admin-password-long') });
    my = await mysql.createConnection({ uri: URL, timezone: 'Z' });
    await my.query(`CREATE DATABASE \`${DB}\``);

    // A store with a bit of everything: nested fields, string lists, embedded schedule, Mixed audit changes, orders.
    await createStore({ store_name: 'Shop One', owner_name: 'Ram Ñepali', email: 'o@shop1.test', password: 'correct-horse-battery', subdomain: 'shop1', business_type: 'clothing' });
    storeId = (await stores.bySubdomain('shop1'))!.id;
    const token = (await call('post', '/api/v1/auth/login').send({ email: 'o@shop1.test', password: 'correct-horse-battery' })).body.access_token;
    const p = await call('post', '/api/v1/products', token).send({
      name: 'Dhaka topi — हातले बुनेको', images: ['https://img.example/a.jpg', 'https://img.example/b.jpg'],
      variants: [{ sku: 'TOPI-1', cost_price: 45000, selling_price: 99950, quantity: 10 }, { sku: 'topi-1', cost_price: 1, selling_price: 2, quantity: 1 }],
    });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    await call('patch', `/api/v1/variants/${p.body.variants[0].id}`, token).send({ selling_price: 109950 });
    await call('post', '/api/v1/orders', token).send({ items: [{ variant_id: p.body.variants[0].id, quantity: 2 }] });
    await call('post', '/api/v1/storefront/orders').send({ items: [{ variant_id: p.body.variants[0].id, quantity: 1 }], customer: { name: 'Sita', phone: '9800000001', address: 'Lalitpur' } });
    await call('patch', '/api/v1/store', token).send({ contact: { email: '', phone: '01-5550000', address: 'Patan Durbar Square,\nLalitpur' } });
  }, 180_000);

  afterAll(async () => {
    await my?.query(`DROP DATABASE IF EXISTS \`${DB}\``).catch(() => {});
    await my?.end();
    await disconnect();
    await rs?.stop();
  });

  it('copies every collection with matching row counts and exact values, and can run again', async () => {
    const target = `${URL!.replace(/\/$/, '')}/${DB}`;
    const report = await migrateToMysql(target);
    for (const [table, r] of Object.entries(report)) expect([table, r.mysql]).toEqual([table, r.mongo]);
    expect(report.products.mysql).toBe(1);
    expect(report.order_items.mysql).toBe(2);

    await my.changeUser({ database: DB });
    const [[prod]] = (await my.query('SELECT * FROM products')) as unknown as [[Record<string, unknown>]];
    expect(prod.name).toBe('Dhaka topi — हातले बुनेको'); // utf8mb4 round-trip
    expect(prod.images).toEqual(['https://img.example/a.jpg', 'https://img.example/b.jpg']); // JSON column, order kept
    const [variants] = (await my.query('SELECT sku, selling_price, quantity FROM variants ORDER BY sku')) as unknown as [Record<string, unknown>[]];
    expect(variants.map((v) => v.sku).sort()).toEqual(['TOPI-1', 'topi-1']); // case-sensitive unique SKUs both fit
    expect(variants.find((v) => v.sku === 'TOPI-1')).toMatchObject({ selling_price: 109950, quantity: 7 }); // integer paisa, stock after sales

    const [[store]] = (await my.query('SELECT * FROM stores')) as unknown as [[Record<string, unknown>]];
    const mongoStore = await models.Store.findById(storeId).lean();
    expect(store.contact_address).toBe('Patan Durbar Square,\nLalitpur'); // nested field flattened
    expect((store.created_at as Date).toISOString()).toBe(mongoStore!.created_at.toISOString()); // dates exact to the ms, UTC

    const [[audit]] = (await my.query("SELECT changes FROM audit_logs WHERE action = 'variant.price_changed'")) as unknown as [[{ changes: unknown }]];
    expect(audit.changes).toEqual({ selling_price: [99950, 109950] });
    const [[theme]] = (await my.query('SELECT schedule, colors_accent FROM themes LIMIT 1')) as unknown as [[Record<string, unknown>]];
    expect(theme.colors_accent).toMatch(/^#/);

    // the generated-column unique rules hold: one open invoice per period
    const [[{ n }]] = (await my.query("SELECT COUNT(*) AS n FROM invoices WHERE status = 'open'")) as unknown as [[{ n: number }]];
    expect(Number(n)).toBeLessThanOrEqual(1);

    // second run: upserts, no duplicates, picks up changes
    await models.Product.updateOne({ _id: prod.id, store_id: storeId }, { name: 'Renamed' });
    const again = await migrateToMysql(target);
    expect(again.products).toEqual({ mongo: 1, mysql: 1 });
    const [[renamed]] = (await my.query('SELECT name FROM products')) as unknown as [[{ name: string }]];
    expect(renamed.name).toBe('Renamed');
  });
});

describe('MySQL schema file', () => {
  it('matches the Mongoose schemas (run mysql:schema after changing a schema)', async () => {
    const { readFile } = await import('node:fs/promises');
    const { ddl } = await import('../src/mysql/mapping.js');
    const file = (await readFile('mysql/schema.sql', 'utf8')).replace(/\r\n/g, '\n');
    expect(file).toContain(ddl());
  });
});
