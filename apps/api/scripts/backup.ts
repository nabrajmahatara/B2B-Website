// Writes a backup now (the API also does this daily). Usage: pnpm --filter @platform/api backup:run
import { runBackup } from '../src/backup.js';
import { config } from '../src/config.js';
import { connect, disconnect } from '../src/db.js';

await connect(config.MONGO_URL);
const { folder, files } = await runBackup();
console.log(`Wrote ${files.length} files to ${folder}`);
await disconnect();
