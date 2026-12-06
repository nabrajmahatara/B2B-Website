import { config } from './config.js';
import { connect, disconnect } from './db.js';
import { createApp } from './app.js';
import { startJobs, stopJobs } from './jobs.js';

await connect(config.MONGO_URL);
startJobs(console);
const server = createApp().listen(config.PORT, () => console.log(`API listening on :${config.PORT}`));

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => server.close(async () => { await stopJobs(); await disconnect(); process.exit(0); }));
}
