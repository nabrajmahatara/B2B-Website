// Copies the MongoDB data into MySQL. Usage:
//   MYSQL_URL='mysql://user:pass@host:3306/platform' pnpm --filter @platform/api mysql:migrate
// Creates the tables if needed, upserts every row, then compares row counts. Exits non-zero if any count differs.
import { config } from '../src/config.js';
import { connect, disconnect } from '../src/db.js';
import { migrateToMysql } from '../src/mysql/migrate.js';

const url = process.env.MYSQL_URL;
if (!url) {
  console.error('Set MYSQL_URL, e.g. mysql://user:pass@localhost:3306/platform');
  process.exit(1);
}
await connect(config.MONGO_URL);
try {
  const report = await migrateToMysql(url, { log: console.log });
  const off = Object.entries(report).filter(([, r]) => r.mongo !== r.mysql);
  if (off.length) {
    console.error('Row counts differ:', Object.fromEntries(off));
    process.exitCode = 1;
  } else {
    console.log('All row counts match.');
  }
} finally {
  await disconnect();
}
