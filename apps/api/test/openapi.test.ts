// Builds docs/openapi.json from the real routes and fails when it is out of date.
// Regenerate after changing a route: pnpm --filter api openapi
// Paths come from the router files; each request body schema is the zod schema the route itself
// checks, captured by calling the route once with a marker body (see schemaProbe in src/errors.ts).
import { readFileSync, readdirSync } from 'node:fs';
import { hash } from '@node-rs/argon2';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { z, type ZodType } from 'zod';
import { createApp } from '../src/app.js';
import { cache } from '../src/cache.js';
import { connect, disconnect, models, plans, platformAdmins, subscriptions } from '../src/db.js';
import { schemaProbe } from '../src/errors.js';
import { createStore } from '../src/routes/signup.js';

const SRC = new URL('../src/', import.meta.url);
const read = (f: string) => readFileSync(new URL(f, SRC), 'utf8');

type Route = { method: string; path: string; auth: 'staff' | 'admin' | 'customer' | 'none'; roles: string[] };

/** Every route, in source order, from the mounts in app.ts and the routers in src/routes. */
function routes(): Route[] {
  const app = read('app.ts');
  const files = Object.fromEntries(readdirSync(new URL('routes/', SRC)).filter((f) => f.endsWith('.ts')).map((f) => [f, read(`routes/${f}`)]));
  const all = Object.values(files).join('\n');
  const tenantAuthAt = app.indexOf('tenant.use(requireAuth)');
  const mounts: { prefix: string; router: string; auth: Route['auth'] }[] = [];
  for (const m of app.matchAll(/(app|tenant)\.use\('([^']+)',\s*(\w+Router)\)/g)) {
    const tenant = m[1] === 'tenant';
    const auth = m[3] === 'adminRouter' ? 'admin' : tenant && m.index! > tenantAuthAt ? 'staff' : 'none';
    mounts.push({ prefix: (tenant ? '/api/v1' : '') + m[2], router: m[3], auth });
  }
  for (const m of all.matchAll(/(\w+Router)\.use\('([^']+)',\s*(\w+Router)\)/g)) { // routers inside routers
    const parent = mounts.find((x) => x.router === m[1])!;
    mounts.push({ prefix: parent.prefix + m[2], router: m[3], auth: m[3] === 'accountRouter' ? 'customer' : parent.auth });
  }
  const out: Route[] = [];
  for (const { prefix, router, auth } of mounts) {
    const src = Object.values(files).find((s) => s.includes(`export const ${router} =`))!;
    // Router-wide middleware (requireAdmin, requireRole) applies to the routes declared after it.
    const guards = [...src.matchAll(new RegExp(`^${router}\\.use\\((\\w+)(?:\\(([^)]*)\\))?`, 'gm'))];
    for (const m of src.matchAll(new RegExp(`^${router}\\.(get|post|put|patch|delete)\\(\\s*'([^']*)'([^]*?)(?:async |\\(_?req)`, 'gm'))) {
      const before = guards.filter((g) => g.index! < m.index!);
      const roles = [...before.map((g) => (g[1] === 'requireRole' ? g[2] : '')), m[3].match(/requireRole\(([^)]*)\)/)?.[1] ?? '']
        .flatMap((r) => r.match(/\w+/g) ?? []);
      let a = auth;
      if (auth === 'admin' && !before.some((g) => g[1] === 'requireAdmin')) a = 'none';
      if (/requireAuth/.test(m[3])) a = 'staff';
      const path = (prefix + (m[2] === '/' ? '' : m[2])).replace(/:(\w+)/g, '{$1}');
      out.push({ method: m[1], path: path || '/', auth: a, roles: [...new Set(roles)] });
    }
  }
  for (const m of app.matchAll(/app\.get\('([^']+)'/g)) out.push({ method: 'get', path: m[1], auth: 'none', roles: [] });
  return out;
}

const PASSWORD = 'correct-horse-battery';
let rs: MongoMemoryReplSet;
const app = createApp();
const tokens = { staff: '', admin: '' };
let storeId = '';
beforeAll(async () => {
  rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await connect(rs.getUri('openapi'));
  await createStore({ store_name: 'Probe', owner_name: 'O', email: 'o@probe.test', password: PASSWORD, subdomain: 'probe', business_type: 'clothing' });
  const store = (await models.Store.findOne({ subdomain: 'probe' }).lean())!;
  storeId = String(store._id);
  await subscriptions.update(storeId, { plan_id: (await plans.all()).find((p) => p.code === 'pro')!.id }); // every feature, so no route is refused before its body is read
  await platformAdmins.insert({ email: 'root@probe.test', name: 'Root', password_hash: await hash(PASSWORD) });
  tokens.staff = (await request(app).post('/api/v1/auth/login').set('Host', 'probe.shop.test').send({ email: 'o@probe.test', password: PASSWORD })).body.access_token;
  tokens.admin = (await request(app).post('/api/admin/v1/auth/login').set('Host', 'admin.shop.test').send({ email: 'root@probe.test', password: PASSWORD })).body.access_token;
});
afterAll(async () => {
  schemaProbe.seen = undefined;
  await disconnect();
  await rs?.stop();
});

const host = (path: string) => (path.startsWith('/api/admin/') ? 'admin.shop.test' : /^\/api\/v1\/(signup|subdomains)/.test(path) ? 'shop.test' : 'probe.shop.test');

it('docs/openapi.json matches the routes', async () => {
  const list = routes();
  expect(list.length).toBeGreaterThan(100); // the scan found the routers
  // Logging out ends the probe's session, so those go last.
  const order = [...list].sort((a, b) => Number(/logout/.test(a.path)) - Number(/logout/.test(b.path)));
  const bodies = new Map<Route, ZodType>();
  for (const r of order) {
    if (r.method === 'get') continue;
    let seen: ZodType | undefined;
    schemaProbe.seen = (schema, data) => { if ((data as { __probe?: unknown })?.__probe) seen ??= schema; };
    const url = r.path.replace(/\{\w+\}/g, storeId); // a real id, so routes that look up the store first still reach their body check
    let req = request(app)[r.method as 'post'](url).set('Host', host(r.path));
    if (r.auth === 'staff' || r.auth === 'admin') req = req.set('Authorization', `Bearer ${tokens[r.auth]}`);
    await req.send({ __probe: true });
    if (seen) bodies.set(r, seen);
    await cache.del(...['::ffff:127.0.0.1', '127.0.0.1', '::1'].flatMap((ip) => [`rl:signup:${ip}`, `rl:csignup:ip:${ip}`, `rl:clogin:ip:${ip}`]));
  }
  schemaProbe.seen = undefined;

  // The two routes whose body is not JSON.
  const raw: Record<string, Record<string, unknown>> = {
    'post /api/v1/products/import': { 'text/csv': { schema: { type: 'string', description: 'CSV with a header row' } } },
    'post /api/v1/uploads': Object.fromEntries(['image/jpeg', 'image/png', 'image/webp'].map((t) => [t, { schema: { type: 'string', contentMediaType: t } }])),
  };
  const security = { staff: [{ staffBearer: [] }], admin: [{ adminBearer: [] }], customer: [{}, { customerCookie: [] }], none: [] };
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of list) {
    const params = [...r.path.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], in: 'path', required: true, schema: { type: 'string' } }));
    const body = bodies.get(r);
    const { $schema: _, ...schema } = body ? (z.toJSONSchema(body, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>) : {};
    (paths[r.path] ??= {})[r.method] = {
      tags: [r.path.split('/')[r.path.startsWith('/api/admin/') ? 4 : 3] ?? 'health'],
      ...(r.roles.length ? { description: `Roles: ${r.roles.join(', ')}` } : {}),
      security: security[r.auth],
      ...(params.length ? { parameters: params } : {}),
      ...(body ? { requestBody: { required: true, content: { 'application/json': { schema } } } } : {}),
      ...(raw[`${r.method} ${r.path}`] ? { requestBody: { required: true, content: raw[`${r.method} ${r.path}`] } } : {}),
      responses: { '2XX': { description: 'Success' }, default: { $ref: '#/components/responses/Error' } },
    };
  }
  const spec = {
    openapi: '3.1.0',
    info: {
      title: 'Store platform API',
      version: '1',
      description: 'Generated by apps/api/test/openapi.test.ts; do not edit by hand. The Host header picks the realm: <store>.<root domain> for store routes, admin.<root domain> for /api/admin, the root domain for signup. Money is in paisa (integers).',
    },
    servers: [{ url: 'https://{host}', variables: { host: { default: 'demo.example.com' } } }],
    paths,
    components: {
      securitySchemes: {
        staffBearer: { type: 'http', scheme: 'bearer', description: 'Store staff access token from POST /api/v1/auth/login' },
        adminBearer: { type: 'http', scheme: 'bearer', description: 'Platform admin access token from POST /api/admin/v1/auth/login' },
        customerCookie: { type: 'apiKey', in: 'cookie', name: 'cs', description: 'Storefront customer session, set by account signup/login' },
      },
      responses: {
        Error: {
          description: 'Error',
          content: { 'application/json': { schema: {
            type: 'object', required: ['error'],
            properties: { error: { type: 'object', required: ['code', 'message'], properties: { code: { type: 'string' }, message: { type: 'string' }, fields: { type: 'object', additionalProperties: { type: 'string' } } } } },
          } } },
        },
      },
    },
  };
  await expect(`${JSON.stringify(spec, null, 2)}\n`).toMatchFileSnapshot('../../../docs/openapi.json');
}, 120_000);
