# Backups and restore

There are two layers. Keep both.

| Layer | What it protects against | Where |
| --- | --- | --- |
| Whole-database snapshots | Losing the database or the server | MongoDB Atlas continuous backup (point-in-time) or a nightly `mongodump` |
| Daily per-store backups | One store owner deleting or breaking their own data | The API, every day at `BACKUP_HOUR_UTC` |

## Daily per-store backups

Every day the API writes `BACKUP_DIR/YYYY-MM-DD/`, which holds:

- `store-<id>.ejson.gz`: everything that belongs to one store (settings, products, variants, stock movements, orders, customers, suppliers, purchase orders, staff, themes, its invoices and payments, its audit log). Login sessions and job records are left out.
- `platform.ejson.gz`: plans, platform admins and starter theme templates

Folders older than `BACKUP_KEEP_DAYS` (default 14) are deleted. With `S3_BUCKET` set, each folder is also copied to `backups/YYYY-MM-DD/` in the bucket. S3 retention is a bucket lifecycle rule, not app code. For example, expire objects under `backups/` after 30 days:

```json
{ "Rules": [{ "ID": "expire-backups", "Status": "Enabled", "Filter": { "Prefix": "backups/" }, "Expiration": { "Days": 30 } }] }
```

When Redis is set, the job runs through BullMQ, so it runs once even with several API instances. To run it now:

```bash
pnpm --filter @platform/api backup:run
# in production
docker compose -f deploy/docker-compose.prod.yml exec api pnpm backup:run
```

## Restoring one store

```bash
pnpm --filter @platform/api backup:restore -- demo                # dry run: says what would happen
pnpm --filter @platform/api backup:restore -- demo --yes          # newest backup of "demo" in BACKUP_DIR
pnpm --filter @platform/api backup:restore -- demo data/backups/2026-12-01/store-<id>.ejson.gz --yes
```

This replaces that store's data with the backup in one transaction. Other stores are not touched. The store's billing records (invoices, payments, subscription and store status) and the audit log stay as they are now, so a restore cannot undo a payment or hide what happened. Uploaded images are not inside the backup: they stay in `UPLOAD_DIR` or S3. An image removed from its product after the backup was deleted then, so that product comes back without it.

To restore from S3, download the file first and pass its path.

## Whole-database snapshots

- **Atlas:** turn on Cloud Backup with point-in-time restore. Restore to a new cluster, check it, then switch `MONGO_URL`.
- **Own replica set:** run a nightly `mongodump --uri "$MONGO_URL" --gzip --archive=/backups/$(date +%F).gz` from cron and copy the archive off the server. Restore with `mongorestore --uri ... --gzip --archive=<file> --drop`.

## Test it

At least once a month, restore a store's backup into a staging database and open the store. A backup that has never been restored is a guess, not a backup.
