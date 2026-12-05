import { config } from './config.js';
import { connect, disconnect } from './db.js';
import { createApp } from './app.js';

await connect(config.MONGO_URL);
const server = createApp().listen(config.PORT, () => console.log(`API listening on :${config.PORT}`));

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => server.close(async () => { await disconnect(); process.exit(0); }));
}
