import { hash } from '@node-rs/argon2';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { cache } from '../src/cache.js';
import { connect, disconnect, models, plans, platformAdmins, stores } from '../src/db.js';
import { sent } from '../src/email.js';
import { createStore } from '../src/routes/signup.js';
import { base32Decode, hotp, step } from '../src/totp.js';

const app = createApp();
let rs: MongoMemoryReplSet;
const PASSWORD = 'correct-horse-battery';

const call = (sub: string, method: 'get' | 'post' | 'patch' | 'put' | 'delete', url: string, token?: string) => {
  const r = request(app)[method](url).set('Host', `${sub}.shop.test`);
  return token ? r.set('Authorization', `Bearer ${token}`) : r;
};
async function login(sub: string, email: string, password = PASSWORD, code?: string) {
  const res = await call(sub, 'post', '/api/v1/auth/login').send({ email, password, code });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.access_token as string;
}
const ids: Record<string, string> = {};
async function newStore(sub: string, planCode = 'pro') {
  const plan = (await plans.all()).find((p) => p.code === planCode);
  await createStore({ store_name: `Store ${sub}`, owner_name: `Owner ${sub}`, email: `o@${sub}.test`, password: PASSWORD, subdomain: sub, business_type: 'other', plan_id: plan?.id });
  ids[sub] = (await stores.bySubdomain(sub))!.id;
  return login(sub, `o@${sub}.test`);
}
const codeFor = (secret: string, offsetSteps = 0) => hotp(base32Decode(secret), step() + offsetSteps);
const admin = (method: 'get' | 'post' | 'patch' | 'delete', url: string, token: string) =>
  request(app)[method](`/api/admin/v1${url}`).set('Host', 'admin.shop.test').set('Authorization', `Bearer ${token}`);

let owner: string;
beforeAll(async () => {
  rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' }, instanceOpts: [{ launchTimeout: 60_000 }] });
  await connect(rs.getUri('p4'));
  const { ensurePlans } = await import('../src/billing.js');
  await ensurePlans();
  await platformAdmins.insert({ email: 'root@platform.test', name: 'Root', password_hash: await hash('admin-password-long') });
  owner = await newStore('alpha');
}, 120_000);
afterAll(async () => {
  await disconnect();
  await rs?.stop();
});
// These tests log in far more often than a person would; reset the login counters between them.
afterEach(async () => {
  vi.restoreAllMocks();
  const ips = ['::ffff:127.0.0.1', '127.0.0.1', '::1'];
  await cache.del(...Object.values(ids).flatMap((id) => [`rl:login:acct:${id}:o@${Object.keys(ids).find((k) => ids[k] === id)}.test`]),
    ...ips.flatMap((ip) => [`rl:login:ip:${ip}`, `rl:admin-login:ip:${ip}`]), 'rl:admin-login:acct:root@platform.test');
});

describe('password reset', () => {
  it('emails a one-hour link, works once, signs out everywhere, and never reveals whether an email exists', async () => {
    const unknown = await call('alpha', 'post', '/api/v1/auth/forgot-password').send({ email: 'nobody@alpha.test' });
    expect(unknown.status).toBe(204);
    const before = sent.length;
    expect((await call('alpha', 'post', '/api/v1/auth/forgot-password').send({ email: 'O@alpha.test' })).status).toBe(204);
    expect(sent.length).toBe(before + 1);
    const token = /token=([\w-]+)/.exec(sent.at(-1)!.text)![1];

    const agent = request.agent(app); // a logged-in browser whose refresh cookie must stop working
    await agent.post('/api/v1/auth/login').set('Host', 'alpha.shop.test').send({ email: 'o@alpha.test', password: PASSWORD });

    expect((await call('alpha', 'post', '/api/v1/auth/reset-password').send({ token, password: 'short' })).status).toBe(400);
    expect((await call('alpha', 'post', '/api/v1/auth/reset-password').send({ token, password: 'a-brand-new-password' })).status).toBe(204);
    expect((await call('alpha', 'post', '/api/v1/auth/reset-password').send({ token, password: 'another-new-password' })).body.error.code).toBe('RESET_INVALID');
    expect((await agent.post('/api/v1/auth/refresh').set('Host', 'alpha.shop.test')).status).toBe(401);
    expect((await call('alpha', 'post', '/api/v1/auth/login').send({ email: 'o@alpha.test', password: PASSWORD })).status).toBe(401);
    owner = await login('alpha', 'o@alpha.test', 'a-brand-new-password');

    // a reset link from one store does nothing on another
    await newStore('beta');
    await call('beta', 'post', '/api/v1/auth/forgot-password').send({ email: 'o@beta.test' });
    const betaToken = /token=([\w-]+)/.exec(sent.at(-1)!.text)![1];
    expect((await call('alpha', 'post', '/api/v1/auth/reset-password').send({ token: betaToken, password: 'cross-store-attempt' })).status).toBe(400);

    const log = await call('alpha', 'get', '/api/v1/store/audit', owner);
    expect(log.body.items.some((e: { action: string }) => e.action === 'security.password_reset')).toBe(true);
  });
});

describe('two-factor login', () => {
  let secret = '';
  let recovery: string[] = [];
  it('turns on only with a correct code, then login needs a code', async () => {
    const setup = await call('alpha', 'post', '/api/v1/auth/2fa/setup', owner);
    expect(setup.status).toBe(200);
    expect(setup.body.qr_svg).toContain('<svg');
    secret = setup.body.secret;
    expect((await call('alpha', 'post', '/api/v1/auth/2fa/enable', owner).send({ code: '000000' })).status).toBe(400);
    const on = await call('alpha', 'post', '/api/v1/auth/2fa/enable', owner).send({ code: codeFor(secret) });
    expect(on.status).toBe(200);
    recovery = on.body.recovery_codes;
    expect(recovery).toHaveLength(10);
    const stored = await models.User.findOne({ store_id: ids.alpha, role: 'owner' }).lean();
    expect(stored!.totp_secret_enc).not.toContain(secret); // encrypted at rest

    const noCode = await call('alpha', 'post', '/api/v1/auth/login').send({ email: 'o@alpha.test', password: 'a-brand-new-password' });
    expect([noCode.status, noCode.body.error.code]).toEqual([401, 'TWO_FACTOR_REQUIRED']);
    const wrong = await call('alpha', 'post', '/api/v1/auth/login').send({ email: 'o@alpha.test', password: 'a-brand-new-password', code: '123456' });
    expect(wrong.body.error.code).toBe('TWO_FACTOR_INVALID');
    // The code used to turn it on cannot be replayed; the next step's code works once.
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 30_000);
    const next = codeFor(secret);
    owner = await login('alpha', 'o@alpha.test', 'a-brand-new-password', next);
    const replay = await call('alpha', 'post', '/api/v1/auth/login').send({ email: 'o@alpha.test', password: 'a-brand-new-password', code: next });
    expect(replay.body.error.code).toBe('TWO_FACTOR_INVALID');
  });

  it('accepts each recovery code once', async () => {
    await login('alpha', 'o@alpha.test', 'a-brand-new-password', recovery[0].toLowerCase());
    const again = await call('alpha', 'post', '/api/v1/auth/login').send({ email: 'o@alpha.test', password: 'a-brand-new-password', code: recovery[0] });
    expect(again.body.error.code).toBe('TWO_FACTOR_INVALID');
  });

  it('turns off only with the password and a code', async () => {
    expect((await call('alpha', 'post', '/api/v1/auth/2fa/disable', owner).send({ password: 'wrong-password', code: recovery[1] })).status).toBe(400);
    expect((await call('alpha', 'post', '/api/v1/auth/2fa/disable', owner).send({ password: 'a-brand-new-password', code: recovery[1] })).status).toBe(204);
    owner = await login('alpha', 'o@alpha.test', 'a-brand-new-password');
    const actions = (await call('alpha', 'get', '/api/v1/store/audit', owner)).body.items.map((e: { action: string }) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['security.two_factor_enabled', 'security.recovery_code_used', 'security.two_factor_disabled']));
  });

  it('works for platform admins too, and an admin can reset a locked-out owner', async () => {
    const first = await request(app).post('/api/admin/v1/auth/login').set('Host', 'admin.shop.test').send({ email: 'root@platform.test', password: 'admin-password-long' });
    let token = first.body.access_token;
    const s = (await admin('post', '/auth/2fa/setup', token)).body.secret;
    expect((await admin('post', '/auth/2fa/enable', token).send({ code: codeFor(s) })).status).toBe(200);
    const need = await request(app).post('/api/admin/v1/auth/login').set('Host', 'admin.shop.test').send({ email: 'root@platform.test', password: 'admin-password-long' });
    expect(need.body.error.code).toBe('TWO_FACTOR_REQUIRED');
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    const ok = await request(app).post('/api/admin/v1/auth/login').set('Host', 'admin.shop.test').send({ email: 'root@platform.test', password: 'admin-password-long', code: codeFor(s) });
    expect(ok.status).toBe(200);
    token = ok.body.access_token;
    vi.restoreAllMocks();

    // owner turns 2FA on again and "loses the phone"
    const s2 = (await call('alpha', 'post', '/api/v1/auth/2fa/setup', owner)).body.secret;
    await call('alpha', 'post', '/api/v1/auth/2fa/enable', owner).send({ code: codeFor(s2) });
    const reset = await admin('post', `/stores/${ids.alpha}/reset-owner-2fa`, token);
    expect(reset.status).toBe(200);
    expect(reset.body.owner.two_factor).toBe(false);
    owner = await login('alpha', 'o@alpha.test', 'a-brand-new-password');
    const trail = await admin('get', `/audit?store_id=${ids.alpha}`, token);
    expect(trail.body.items[0]).toMatchObject({ action: 'admin.owner_two_factor_reset', actor_type: 'admin', actor_name: 'Root' });
    const adminTrail = await admin('get', '/audit', token);
    expect(adminTrail.body.items.map((e: { action: string }) => e.action)).toContain('admin.two_factor_enabled');
  });
});

describe('cross-site requests', () => {
  it('refuses writes whose Origin is another site, allows same-site and non-browser writes', async () => {
    const evil = await call('alpha', 'post', '/api/v1/auth/logout').set('Origin', 'https://evil.example');
    expect([evil.status, evil.body.error.code]).toEqual([403, 'BAD_ORIGIN']);
    const otherStore = await call('alpha', 'post', '/api/v1/auth/logout').set('Origin', 'http://beta.shop.test');
    expect(otherStore.status).toBe(403);
    expect((await call('alpha', 'post', '/api/v1/auth/logout').set('Origin', 'http://alpha.shop.test')).status).toBe(204);
    expect((await call('alpha', 'post', '/api/v1/auth/logout')).status).toBe(204);
    expect((await call('alpha', 'get', '/api/v1/storefront').set('Origin', 'https://evil.example')).status).toBe(200); // reads are fine
  });
});

describe('audit log', () => {
  it('records price, stock, staff, theme and settings changes with who did them', async () => {
    const p = await call('alpha', 'post', '/api/v1/products', owner).send({ name: 'Shawl', variants: [{ sku: 'SH-1', cost_price: 1000, selling_price: 2500, quantity: 4 }] });
    const v = p.body.variants[0];
    await call('alpha', 'patch', `/api/v1/variants/${v.id}`, owner).send({ selling_price: 2800 });
    await call('alpha', 'patch', `/api/v1/variants/${v.id}`, owner).send({ low_stock_level: 2 }); // not a price: not logged
    await call('alpha', 'post', `/api/v1/variants/${v.id}/adjustments`, owner).send({ type: 'delta', amount: -1, reason: 'damaged', note: 'torn' });
    const invited = await call('alpha', 'post', '/api/v1/staff', owner).send({ name: 'Maya', email: 'maya@alpha.test', role: 'staff' });
    await call('alpha', 'patch', `/api/v1/staff/${invited.body.id}`, owner).send({ role: 'manager' });
    const theme = (await call('alpha', 'get', '/api/v1/themes', owner)).body.themes[1];
    await call('alpha', 'post', `/api/v1/themes/${theme.id}/activate`, owner);
    await call('alpha', 'patch', '/api/v1/store', owner).send({ about: 'Handmade in Bhaktapur' });

    const items = (await call('alpha', 'get', '/api/v1/store/audit', owner)).body.items as { action: string; summary: string; actor_name: string; ip?: string }[];
    const by = (a: string) => items.filter((e) => e.action === a);
    expect(by('variant.price_changed')).toHaveLength(1);
    expect(by('variant.price_changed')[0].summary).toBe('Changed SH-1: price Rs 25 → Rs 28');
    expect(by('stock.adjusted')[0].summary).toBe('Stock of SH-1 4 → 3 (damaged: torn)');
    expect(by('staff.invited')[0].summary).toContain('Maya');
    expect(by('staff.role_changed')[0].summary).toBe("Changed Maya's role to manager");
    expect(by('theme.activated')[0].summary).toBe(`Made theme ${theme.name} live`);
    expect(by('store.settings_changed')).toHaveLength(1);
    const mine = items.filter((e) => /^(variant|stock|staff|theme|store)\./.test(e.action));
    expect(mine.length).toBeGreaterThanOrEqual(6);
    expect(mine.every((e) => e.actor_name === 'Owner alpha')).toBe(true);
    expect(items.every((e) => e.ip === undefined)).toBe(true); // owners don't see IP addresses

    // only the owner reads it, and only their own store's
    const staffInvite = await models.User.findOne({ store_id: ids.alpha, email: 'maya@alpha.test' });
    expect(staffInvite).toBeTruthy();
    const beta = await login('beta', 'o@beta.test');
    expect((await call('beta', 'get', '/api/v1/store/audit', beta)).body.items.some((e: { action: string }) => e.action === 'variant.price_changed')).toBe(false);
  });
});

describe('image uploads', () => {
  const upload = (sub: string, token: string, body: Buffer, type = 'image/jpeg') =>
    call(sub, 'post', '/api/v1/uploads', token).set('Content-Type', type).send(body);

  it('resizes to 1200px WebP, strips metadata, counts storage, and serves the file', async () => {
    const { default: sharp } = await import('sharp');
    const big = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#a4232e' } })
      .jpeg().withMetadata({ exif: { IFD0: { Artist: 'Secret Name' } } }).toBuffer();
    const res = await upload('alpha', owner, big);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ width: 1200, height: 800 });
    expect(res.body.url.startsWith(`/uploads/stores/${ids.alpha}/`) && res.body.url.endsWith('.webp')).toBe(true);
    const file = await request(app).get(res.body.url).buffer(true).parse((r, cb) => { const c: Buffer[] = []; r.on('data', (d: Buffer) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); });
    expect(file.status).toBe(200);
    const meta = await sharp(file.body as Buffer).metadata();
    expect([meta.format, meta.exif]).toEqual(['webp', undefined]);
    expect((await stores.byId(ids.alpha))!.storage_bytes).toBe(res.body.bytes);

    // attach to a product, then remove it: the file is deleted and the storage given back
    const p = await call('alpha', 'post', '/api/v1/products', owner).send({ name: 'Photo test', images: [res.body.url], variants: [{ sku: 'PH-1', cost_price: 1, selling_price: 2 }] });
    expect(p.status).toBe(201);
    await call('alpha', 'patch', `/api/v1/products/${p.body.id}`, owner).send({ images: [] });
    expect((await request(app).get(res.body.url)).status).toBe(404);
    expect((await stores.byId(ids.alpha))!.storage_bytes).toBe(0);
  });

  it('refuses non-images, disguised files, staff, and uploads past the plan storage', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
    expect((await upload('alpha', owner, svg, 'image/png')).status).toBe(415);
    expect((await upload('alpha', owner, svg, 'image/svg+xml')).status).toBe(415);
    expect((await upload('alpha', owner, Buffer.from('not an image'), 'image/jpeg')).status).toBe(415);
    const { default: sharp } = await import('sharp');
    const small = await sharp({ create: { width: 50, height: 50, channels: 3, background: '#000' } }).png().toBuffer();
    await models.Store.updateOne({ _id: ids.alpha }, { storage_bytes: 20000 * 1024 * 1024 - 10 }); // Pro plan: 20000 MB
    const full = await upload('alpha', owner, small, 'image/png');
    expect([full.status, full.body.error.code, full.body.error.details.limit]).toEqual([402, 'PLAN_LIMIT', 'storage_mb']);
    // a store from before uploads existed has no storage_bytes field at all
    await models.Store.updateOne({ _id: ids.alpha }, { $unset: { storage_bytes: 1 } });
    expect((await upload('alpha', owner, small, 'image/png')).status).toBe(201);
    await models.Store.updateOne({ _id: ids.alpha }, { storage_bytes: 0 });
  });

  it("will not attach another store's upload", async () => {
    const { default: sharp } = await import('sharp');
    const img = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#fff' } }).png().toBuffer();
    const beta = await login('beta', 'o@beta.test');
    const theirs = (await upload('beta', beta, img, 'image/png')).body.url;
    const res = await call('alpha', 'post', '/api/v1/products', owner).send({ name: 'Borrowed', images: [theirs], variants: [{ sku: 'BR-1', cost_price: 1, selling_price: 2 }] });
    expect([res.status, res.body.error.details.fields.images]).toEqual([400, 'That image belongs to another store']);
  });
});

describe('backups', () => {
  it('backs up every store and restores one store without touching the others', async () => {
    const { runBackup, restoreStore, latestBackupFor } = await import('../src/backup.js');
    const product = await call('alpha', 'post', '/api/v1/products', owner).send({ name: 'Keep me', variants: [{ sku: 'KM-1', cost_price: 100, selling_price: 200, quantity: 7 }] });
    const beta = await login('beta', 'o@beta.test');
    const { files } = await runBackup();
    expect(files).toEqual(expect.arrayContaining(['platform.jsonl.gz', `store-${ids.alpha}.jsonl.gz`, `store-${ids.beta}.jsonl.gz`]));

    // after the backup: alpha loses a product and renames itself; beta adds a product; alpha's billing changes
    await call('alpha', 'patch', `/api/v1/products/${product.body.id}`, owner).send({ name: 'Renamed by mistake' });
    await call('alpha', 'post', `/api/v1/variants/${product.body.variants[0].id}/adjustments`, owner).send({ type: 'set', amount: 0, reason: 'count' });
    await call('alpha', 'patch', '/api/v1/store', owner).send({ name: 'Wrong name' });
    await models.Store.updateOne({ _id: ids.alpha }, { storage_bytes: 1234 });
    await call('beta', 'post', '/api/v1/products', beta).send({ name: 'Beta after backup', variants: [{ sku: 'BA-1', cost_price: 1, selling_price: 2 }] });
    const auditBefore = await models.AuditLog.countDocuments({ store_id: ids.alpha });

    const counts = await restoreStore((await latestBackupFor(ids.alpha))!, ids.alpha);
    expect(counts.products).toBeGreaterThan(0);

    const p = await models.Product.findOne({ _id: product.body.id, store_id: ids.alpha }).lean();
    expect(p!.name).toBe('Keep me');
    expect((await models.Variant.findOne({ _id: product.body.variants[0].id, store_id: ids.alpha }).lean())!.quantity).toBe(7);
    const store = await models.Store.findById(ids.alpha).lean();
    expect([store!.name, store!.storage_bytes]).toEqual(['Store alpha', 1234]); // settings back; billing/storage fields kept
    expect(await models.Product.countDocuments({ store_id: ids.beta, name: 'Beta after backup' })).toBe(1); // beta untouched
    expect(await models.AuditLog.countDocuments({ store_id: ids.alpha })).toBe(auditBefore + 1); // trail kept, restore recorded
    expect((await call('alpha', 'get', '/api/v1/store/audit', owner)).body.items[0].action).toBe('store.restored');
    // everyone in the restored store is logged out (refresh sessions revoked)
    expect(await models.Session.countDocuments({ store_id: ids.alpha, revoked_at: null })).toBe(0);
    expect(await models.Session.countDocuments({ store_id: ids.beta, revoked_at: null })).toBeGreaterThan(0);

    await expect(restoreStore((await latestBackupFor(ids.beta))!, ids.alpha)).rejects.toThrow('not a backup of store');
  });
});

describe('custom domains', () => {
  const D = 'shop.alpha-example.com';
  const onDomain = (host: string, url: string) => request(app).get(url).set('Host', host);
  const ask = (domain: string) => request(app).get(`/internal/tls-ask?domain=${domain}`);

  it('connects a domain only after the DNS TXT record proves control', async () => {
    const { dns } = await import('../src/routes/domain.js');
    expect((await call('alpha', 'put', '/api/v1/store/domain', owner).send({ domain: 'not a domain' })).status).toBe(400);
    expect((await call('alpha', 'put', '/api/v1/store/domain', owner).send({ domain: 'beta.shop.test' })).status).toBe(400);

    const set = await call('alpha', 'put', '/api/v1/store/domain', owner).send({ domain: `https://${D.toUpperCase()}/` });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect(set.body).toMatchObject({ domain: D, verified: false });
    const txt = set.body.dns.find((r: { type: string }) => r.type === 'TXT');
    expect(txt.name).toBe(`_platform-verify.${D}`);

    expect((await onDomain(D, '/api/v1/storefront')).status).toBe(404); // not routed until verified
    expect((await ask(D)).status).toBe(404); // and no certificate

    vi.spyOn(dns, 'txt').mockResolvedValue([['something-else']]);
    const notYet = await call('alpha', 'post', '/api/v1/store/domain/verify', owner);
    expect([notYet.status, notYet.body.error.code]).toEqual([400, 'DOMAIN_NOT_VERIFIED']);
    vi.spyOn(dns, 'txt').mockResolvedValue([['v=1'], [txt.value]]);
    const ok = await call('alpha', 'post', '/api/v1/store/domain/verify', owner);
    expect(ok.body.verified).toBe(true);

    const front = await onDomain(D, '/api/v1/storefront');
    expect(front.status).toBe(200);
    expect(front.body.store.name).toBe((await call('alpha', 'get', '/api/v1/storefront')).body.store.name);
    expect((await ask(D)).status).toBe(200);
    expect((await ask('alpha.shop.test')).status).toBe(200);
    expect((await ask('nobody.shop.test')).status).toBe(404);
    expect((await ask('evil.example')).status).toBe(404);

    // another store cannot take it
    const beta = await login('beta', 'o@beta.test');
    expect((await call('beta', 'put', '/api/v1/store/domain', beta).send({ domain: D })).body.error.code).toBe('DOMAIN_TAKEN');
  });

  it('is a plan feature, and moving to a plan without it disconnects the domain', async () => {
    const gamma = await newStore('gamma', 'starter');
    expect((await call('gamma', 'put', '/api/v1/store/domain', gamma).send({ domain: 'gamma-example.com' })).body.error.code).toBe('FEATURE_NOT_IN_PLAN');

    const { changePlan } = await import('../src/billing.js');
    const growth = (await plans.all()).find((p) => p.code === 'growth')!;
    await changePlan(ids.alpha, growth.id, 'monthly');
    expect((await onDomain(D, '/api/v1/storefront')).status).toBe(404);
    expect((await call('alpha', 'get', '/api/v1/store/domain', owner)).body.domain).toBeNull();
    const actions = (await call('alpha', 'get', '/api/v1/store/audit', owner)).body.items.map((e: { action: string }) => e.action);
    expect(actions).toEqual(expect.arrayContaining(['store.domain_set', 'store.domain_verified']));
  });
});

describe('PAN and VAT on membership invoices', () => {
  it('splits VAT out of the VAT-inclusive price so the parts add up exactly', async () => {
    const { taxDetails } = await import('../src/billing.js');
    for (const amount of [99900, 249900, 2499000, 1, 0, 113]) {
      const t = taxDetails({ name: 'S', contact: { email: '', phone: '', address: '' }, billing: { legal_name: '', pan: '', address: '' } }, amount);
      expect(t.taxable_amount + t.vat_amount).toBe(amount);
      expect(Math.abs(t.vat_amount - t.taxable_amount * 0.13)).toBeLessThanOrEqual(1);
    }
    expect(taxDetails({ name: 'S', contact: { email: '', phone: '', address: '' }, billing: { legal_name: '', pan: '', address: '' } }, 99900)).toMatchObject({ vat_rate: 13, taxable_amount: 88407, vat_amount: 11493 });
  });

  it('puts the seller and buyer PAN and the VAT on the invoice, and follows edits until it is paid', async () => {
    expect((await call('alpha', 'put', '/api/v1/billing/details', owner).send({ legal_name: 'Alpha Traders', pan: '12345', address: 'Patan' })).body.error.details.fields.pan).toBe('A PAN is 9 digits');
    const saved = await call('alpha', 'put', '/api/v1/billing/details', owner).send({ legal_name: 'Alpha Traders Pvt. Ltd.', pan: '305678912', address: 'Mangal Bazar, Patan' });
    expect(saved.status).toBe(200);
    expect(saved.body.details).toEqual({ legal_name: 'Alpha Traders Pvt. Ltd.', pan: '305678912', address: 'Mangal Bazar, Patan' });

    const { ensureInvoice } = await import('../src/billing.js');
    const { invoice } = (await ensureInvoice(ids.alpha))!;
    const inv = (await call('alpha', 'get', `/api/v1/billing/invoices/${invoice.id}`, owner)).body;
    expect(inv.seller).toEqual({ legal_name: 'Platform Pvt. Ltd.', address: 'Lalitpur', pan: '601234567', vat_registered: true });
    expect(inv.buyer).toEqual({ legal_name: 'Alpha Traders Pvt. Ltd.', address: 'Mangal Bazar, Patan', pan: '305678912' });
    expect(inv.vat_rate).toBe(13);
    expect(inv.taxable_amount + inv.vat_amount).toBe(inv.amount);

    await call('alpha', 'put', '/api/v1/billing/details', owner).send({ legal_name: 'Alpha Traders Pvt. Ltd.', pan: '305678913', address: 'Mangal Bazar, Patan' });
    expect((await call('alpha', 'get', `/api/v1/billing/invoices/${invoice.id}`, owner)).body.buyer.pan).toBe('305678913');
    await models.Invoice.updateOne({ _id: invoice.id, store_id: ids.alpha }, { status: 'paid', paid_at: new Date() });
    await call('alpha', 'put', '/api/v1/billing/details', owner).send({ legal_name: 'Changed later', pan: '', address: '' });
    expect((await call('alpha', 'get', `/api/v1/billing/invoices/${invoice.id}`, owner)).body.buyer.pan).toBe('305678913'); // issued invoices never change
  });
});
