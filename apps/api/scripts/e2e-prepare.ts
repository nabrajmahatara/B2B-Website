// Prepares a development database for the end-to-end suite (e2e/): a platform admin for the suite, and cleared
// sign-up and admin-login rate limits so the suite can run many times an hour. Refuses to run in production.
import { hash } from '@node-rs/argon2';
import { cache } from '../src/cache.js';
import { config, isProd } from '../src/config.js';
import { connect, disconnect, platformAdmins } from '../src/db.js';

if (isProd) {
  console.error('e2e:prepare is for development databases only');
  process.exit(1);
}
const email = process.env.E2E_ADMIN_EMAIL ?? 'e2e-admin@platform.test';
const password = process.env.E2E_ADMIN_PASSWORD ?? 'e2e-admin-password';
await connect(config.MONGO_URL);
const passwordHash = await hash(password);
if (await platformAdmins.byEmail(email)) await platformAdmins.setPassword(email, passwordHash);
else await platformAdmins.insert({ email, name: 'E2E Admin', password_hash: passwordHash });
// The API sees the dev proxies' loopback address in any of these forms.
const ips = ['::1', '127.0.0.1', '::ffff:127.0.0.1'];
await cache.del(...ips.flatMap((ip) => [`rl:signup:${ip}`, `rl:admin-login:ip:${ip}`]), `rl:admin-login:acct:${email}`);
console.log(`e2e admin ready: ${email}`);
await disconnect();
process.exit(0);
