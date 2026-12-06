// Creates a platform admin, or resets their password. Usage:
//   ADMIN_PASSWORD='...' pnpm --filter @platform/api admin:create -- you@example.com "Your Name"
// Without ADMIN_PASSWORD a random password is generated and printed once.
import { randomBytes } from 'node:crypto';
import { hash } from '@node-rs/argon2';
import { config } from '../src/config.js';
import { connect, disconnect, platformAdmins } from '../src/db.js';

const [email, name = 'Platform Admin'] = process.argv.slice(2).filter((a) => a !== '--');
if (!email || !/^\S+@\S+$/.test(email)) {
  console.error('Usage: admin:create <email> [name]');
  process.exit(1);
}
const password = process.env.ADMIN_PASSWORD ?? randomBytes(18).toString('base64url');
if (password.length < 12) {
  console.error('ADMIN_PASSWORD must be at least 12 characters');
  process.exit(1);
}
await connect(config.MONGO_URL);
const existing = await platformAdmins.byEmail(email.toLowerCase());
if (existing) await platformAdmins.setPassword(existing.email, await hash(password));
else await platformAdmins.insert({ email: email.toLowerCase(), name, password_hash: await hash(password) });
console.log(`${existing ? 'Password reset for' : 'Created'} ${email}.${process.env.ADMIN_PASSWORD ? '' : ` Password: ${password}`}`);
await disconnect();
process.exit(0);
