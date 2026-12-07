// Deletes the stores the end-to-end suite made (subdomains starting e2e-) and all their data, invoices included.
// The suite runs this before each run, so the dev database only keeps the latest run's stores (to look at failures).
// Extra subdomains to delete can be passed as arguments: pnpm --filter @platform/api e2e:cleanup x-curl-test-1
// Refuses to run in production.
import { invalidateStore } from '../src/auth.js';
import { config, isProd } from '../src/config.js';
import { connect, disconnect, models, purgeStore } from '../src/db.js';

if (isProd) {
  console.error('e2e:cleanup is for development databases only');
  process.exit(1);
}
await connect(config.MONGO_URL);
const extra = process.argv.slice(2);
const found = await models.Store.find({ $or: [{ subdomain: /^e2e-/ }, { subdomain: { $in: extra } }] }, { subdomain: 1, custom_domain: 1 }).lean();
for (const s of found) {
  const id = String(s._id);
  await purgeStore(id);
  // purgeStore keeps invoices and payments as platform records; test stores' ones are not.
  await models.Invoice.deleteMany({ store_id: id });
  await models.Payment.deleteMany({ store_id: id });
  await invalidateStore({ id, subdomain: s.subdomain as string, custom_domain: s.custom_domain as string | undefined });
}
console.log(`e2e cleanup: deleted ${found.length} store(s)${found.length ? `: ${found.map((s) => s.subdomain).join(', ')}` : ''}`);
await disconnect();
process.exit(0);
