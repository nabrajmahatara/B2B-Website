import * as Sentry from '@sentry/node';
import { config } from './config.js';
import { connect, disconnect } from './db.js';
import { createApp } from './app.js';
import { backfillSubscriptions, ensurePlans } from './billing.js';
import { every, startJobs, stopJobs } from './jobs.js';
import { log } from './log.js';

if (config.SENTRY_DSN) Sentry.init({ dsn: config.SENTRY_DSN, environment: config.NODE_ENV, sendDefaultPii: false });
await connect(config.MONGO_URL);
await ensurePlans();
await backfillSubscriptions();
startJobs();
await every('billing_sweep', 15 * 60_000);
const server = createApp().listen(config.PORT, () => log.info(`API listening on :${config.PORT}`));

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => server.close(async () => { await stopJobs(); await disconnect(); process.exit(0); }));
}
