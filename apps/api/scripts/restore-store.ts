// Puts one store back as it was in a backup. Other stores are not touched.
// Usage: pnpm --filter @platform/api backup:restore -- <subdomain> [backup file] --yes
// Without a file, the newest backup of that store in BACKUP_DIR is used. Without --yes it only says what it would do.
import { latestBackupFor, restoreStore } from '../src/backup.js';
import { config } from '../src/config.js';
import { connect, disconnect, stores } from '../src/db.js';

const args = process.argv.slice(2).filter((a) => a !== '--');
const yes = args.includes('--yes');
const [subdomain, file] = args.filter((a) => a !== '--yes');
if (!subdomain) {
  console.error('Usage: backup:restore <subdomain> [backup file] --yes');
  process.exit(1);
}
await connect(config.MONGO_URL);
try {
  const store = await stores.bySubdomain(subdomain);
  if (!store) throw new Error(`No store with subdomain "${subdomain}"`);
  const path = file ?? (await latestBackupFor(store.id));
  if (!path) throw new Error(`No backup of ${subdomain} in ${config.BACKUP_DIR}`);
  if (!yes) {
    console.log(`Would restore ${store.name} (${subdomain}) from ${path}.\nIts products, stock, orders, customers, staff, themes and settings will be replaced; billing records and the audit log are kept.\nRun again with --yes to do it.`);
  } else {
    const counts = await restoreStore(path, store.id);
    console.log(`Restored ${store.name} from ${path}:`, counts);
  }
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await disconnect();
}
