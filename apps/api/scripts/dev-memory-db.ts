// Dev helper when Docker isn't available: starts an in-memory MongoDB replica set and prints its URL.
// Data is lost when this process stops. Usage: pnpm --filter @platform/api db:memory
import { MongoMemoryReplSet } from 'mongodb-memory-server';

const rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' }});
console.log(`In-memory MongoDB ready. Put this in apps/api/.env:
MONGO_URL=${rs.getUri('platform')}&directConnection=true`);
process.on('SIGINT', async () => { await rs.stop(); process.exit(0); });
