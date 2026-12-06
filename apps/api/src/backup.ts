// Daily backups: one gzipped file per store (so a single store can be put back without touching the others) and one
// file of platform-wide data. Lines are Extended JSON, which keeps dates and numbers exact.
// This sits on top of, not instead of, whole-database backups (MongoDB Atlas snapshots or mongodump; see docs/backups.md).
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { createGunzip, createGzip } from 'node:zlib';
import mongoose, { type Model } from 'mongoose';
import { config } from './config.js';
import { models, transaction } from './db.js';
import { defineTask } from './jobs.js';
import { log } from './log.js';
import { storage } from './storage.js';

const { EJSON } = mongoose.mongo.BSON;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Doc = Record<string, any>;
type AnyModel = Model<Doc>;

// Per-store collections in the backup. Sessions and job records are left out: they are short-lived.
const all = () => Object.values(models) as unknown as AnyModel[];
const storeModels = () => all().filter((m) => m.schema.path('store_id') && !['sessions', 'jobs'].includes(m.collection.collectionName));
// Platform-wide collections (admin sessions left out).
const platformModels = () => all().filter((m) => ['plans', 'platform_admins', 'theme_templates'].includes(m.collection.collectionName));

// On restore these stay as they are now: money records and the audit trail are never rewound, and neither is the
// store's billing state. The audit log of the restore itself says what happened.
const KEEP_ON_RESTORE = new Set(['subscriptions', 'invoices', 'payments', 'audit_logs']);
const STORE_FIELDS_KEPT = ['_id', 'subdomain', 'status', 'status_reason', 'status_changed_at', 'suspended_by_admin', 'delete_after', 'trial_ends_at',
  'custom_domain', 'custom_domain_token', 'custom_domain_verified_at', 'storage_bytes', 'created_at', 'last_active_at'];

async function writeFile(path: string, lines: AsyncIterable<string> | Iterable<string>) {
  await pipeline(Readable.from((async function* () { for await (const l of lines) yield `${l}\n`; })()), createGzip(), createWriteStream(path));
}

async function* storeLines(storeId: string) {
  yield EJSON.stringify({ format: 1, kind: 'store', store_id: storeId, created_at: new Date() });
  const store = await models.Store.collection.findOne({ _id: storeId as never });
  if (store) yield EJSON.stringify({ c: 'stores', d: store }, { relaxed: false });
  for (const m of storeModels()) {
    for await (const d of m.collection.find({ store_id: storeId })) yield EJSON.stringify({ c: m.collection.collectionName, d }, { relaxed: false });
  }
}

async function* platformLines() {
  yield EJSON.stringify({ format: 1, kind: 'platform', created_at: new Date() });
  for (const m of platformModels()) {
    for await (const d of m.collection.find({})) yield EJSON.stringify({ c: m.collection.collectionName, d }, { relaxed: false });
  }
}

/** Writes today's backup folder (BACKUP_DIR/YYYY-MM-DD), copies it to S3 when configured, and prunes old folders. */
export async function runBackup(now = new Date(), dir = config.BACKUP_DIR) {
  const day = now.toISOString().slice(0, 10);
  const folder = resolve(dir, day);
  await mkdir(folder, { recursive: true });
  const files: string[] = [];
  await writeFile(join(folder, 'platform.jsonl.gz'), platformLines());
  files.push('platform.jsonl.gz');
  for await (const s of models.Store.collection.find({}, { projection: { _id: 1 } })) {
    const name = `store-${s._id}.jsonl.gz`;
    await writeFile(join(folder, name), storeLines(String(s._id)));
    files.push(name);
  }
  if (config.S3_BUCKET) {
    // shortcut: retention on S3 is a bucket lifecycle rule on backups/ (see docs/backups.md), not done here.
    const { readFile } = await import('node:fs/promises');
    for (const f of files) await storage.put(`backups/${day}/${f}`, await readFile(join(folder, f)), 'application/gzip');
  }
  const cutoff = new Date(now.getTime() - config.BACKUP_KEEP_DAYS * 86400e3).toISOString().slice(0, 10);
  for (const d of await readdir(resolve(dir)).catch(() => [] as string[])) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d < cutoff) await rm(resolve(dir, d), { recursive: true, force: true });
  }
  log.info({ folder, stores: files.length - 1 }, 'backup written');
  return { folder, files };
}

async function* readLines(path: string) {
  for await (const line of createInterface({ input: createReadStream(path).pipe(createGunzip()), crlfDelay: Infinity })) {
    if (line) yield EJSON.parse(line, { relaxed: false }) as Record<string, unknown>;
  }
}

/**
 * Puts one store's data back as it was in a backup file, in one transaction. Other stores are untouched; billing records,
 * the audit log and the store's billing/status fields keep their current values. Everyone in the store is logged out.
 */
export async function restoreStore(path: string, storeId: string) {
  const byCollection = new Map<string, Record<string, unknown>[]>();
  let header: Record<string, unknown> | undefined;
  for await (const row of readLines(path)) {
    if (!header) { header = row; continue; }
    const c = String(row.c);
    if (!byCollection.has(c)) byCollection.set(c, []);
    byCollection.get(c)!.push(row.d as Record<string, unknown>);
  }
  if (header?.kind !== 'store' || header.store_id !== storeId) throw new Error(`This file is not a backup of store ${storeId}`);
  const saved = byCollection.get('stores')?.[0];
  if (!saved) throw new Error('The backup has no store record');

  // shortcut: one transaction holds the whole store; for very large stores (hundreds of MB) restore collection by collection.
  const counts: Record<string, number> = {};
  await transaction(async (tx) => {
    const current = await models.Store.collection.findOne({ _id: storeId as never }, { session: tx });
    if (!current) throw new Error('That store no longer exists; recreate it from the backup first');
    const restored = { ...saved, ...Object.fromEntries(STORE_FIELDS_KEPT.filter((k) => k in current).map((k) => [k, (current as Doc)[k]])) };
    restored.theme_version = Number(current.theme_version ?? 0) + 1; // storefront caches pick up the restored theme
    await models.Store.collection.replaceOne({ _id: storeId as never }, restored, { session: tx });
    for (const m of storeModels()) {
      const name = m.collection.collectionName;
      if (KEEP_ON_RESTORE.has(name)) continue;
      await m.collection.deleteMany({ store_id: storeId }, { session: tx });
      const docs = byCollection.get(name) ?? [];
      if (docs.some((d) => d.store_id !== storeId)) throw new Error(`The backup has ${name} rows from another store`);
      if (docs.length) await m.collection.insertMany(docs, { session: tx });
      counts[name] = docs.length;
    }
    await models.Session.collection.updateMany({ store_id: storeId, revoked_at: null }, { $set: { revoked_at: new Date() } }, { session: tx });
    await models.AuditLog.create([{ store_id: storeId, actor_type: 'system', actor_name: 'Backup restore', action: 'store.restored',
      summary: `Store data restored from the backup of ${String(header!.created_at instanceof Date ? header!.created_at.toISOString() : header!.created_at).slice(0, 16).replace('T', ' ')} UTC` }], { session: tx });
  });
  return counts;
}

/** The newest backup file for a store, or undefined. */
export async function latestBackupFor(storeId: string, dir = config.BACKUP_DIR) {
  const days = (await readdir(resolve(dir)).catch(() => [] as string[])).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse();
  for (const d of days) {
    const f = resolve(dir, d, `store-${storeId}.jsonl.gz`);
    if ((await readdir(resolve(dir, d))).includes(`store-${storeId}.jsonl.gz`)) return f;
  }
  return undefined;
}

defineTask('daily_backup', async () => { await runBackup(); });
