# Migrating to MySQL

The platform runs on MongoDB. This guide covers moving the data to MySQL 8 if you ever need to, for example because a hosting partner only offers MySQL or a reporting tool needs SQL.

The copy itself is automated and tested. Switching the application to MySQL is a separate job: the repository layer (`apps/api/src/db.ts`) is the only code that talks to the database, so that file is what you would rewrite. The only other files that use Mongoose directly are `apps/api/src/backup.ts` (per-store backups, which would become SQL dumps filtered by `store_id`) and the migration code itself.

## What you get

- `apps/api/mysql/schema.sql`: every table and index. It is generated from the Mongoose schemas, so it always matches them. A test fails if someone changes a schema and forgets to regenerate it.
- [mysql-field-mapping.md](mysql-field-mapping.md): every MongoDB field and the MySQL column it goes to.
- `pnpm --filter @platform/api mysql:migrate`: copies all data and checks the row counts.
- `apps/api/test/mysql.test.ts`: the import test (described below).

## How data is mapped

| MongoDB | MySQL |
|---|---|
| Collection `products` | Table `products` (same name for every collection) |
| `_id` (UUID string) | `id VARCHAR(64)`, primary key |
| Nested field `contact.phone` | Column `contact_phone` |
| Money (integer paisa) | `BIGINT`, still paisa. Never a float. |
| Dates | `DATETIME(3)` in UTC, millisecond precision |
| true/false | `TINYINT(1)` |
| Lists (`images`, `features`, recovery code hashes) and free-form objects (theme `schedule`, audit `changes`, order `history`, job `params`) | `JSON` |
| Text | `utf8mb4` with the `utf8mb4_0900_as_cs` collation, which is case- and accent-sensitive like MongoDB. With the default collation, SKUs such as `ab-1` and `AB-1` would clash. |

Indexes are copied one for one. MongoDB "partial" unique indexes that only skip missing values work the same way in MySQL, because a UNIQUE index there ignores NULLs. Two rules can't be written that way, so they use a generated column:

- `stores.custom_domain_live` is the domain only once it is verified, and it is UNIQUE. An unverified claim can't block the real owner.
- `invoices.open_period_start` allows only one open invoice per store per period.

There are no foreign keys, on purpose. When a store is deleted, its invoices and payments are kept as financial records, which a foreign key to `stores` would forbid. Every table has `store_id`, and the application checks it on every query.

## Steps

1. **Start MySQL 8.** For a trial run: `docker compose --profile mysql up -d mysql`. In production, use a managed MySQL 8.0+ with `sql_mode` left at its strict default.
2. **Create an empty database** and a user that can create tables in it.
3. **First copy, while the platform keeps running:**
   ```
   MONGO_URL=... MYSQL_URL='mysql://user:pass@host:3306/platform' pnpm --filter @platform/api mysql:migrate
   ```
   This creates the tables, copies every row in batches of 500 and prints `All row counts match.` If a count differs it says which table, and the exit code is 1. You can run it as often as you like. Rows are upserted by `id`, so each run catches up with changes.
4. **Final copy.** Put the platform into maintenance (stop the API, or block writes at the proxy), run the command once more, and check that all counts match. Do this because a row deleted in MongoDB after an earlier run is not deleted from MySQL by later runs; a copy made while nothing can change avoids that.
5. **Switch the application.** Deploy the MySQL version of the repository layer, then point it at the new database.
6. **Keep MongoDB read-only for a while** (a week or so) in case you need to compare or roll back.

## The import test

`apps/api/test/mysql.test.ts`:

1. Starts an in-memory MongoDB and creates a store through the real API: products with photos, two SKUs that differ only in case, a price change (so there is an audit entry), a shop sale and a website order, and a multi-line address.
2. Runs the migration into a fresh MySQL database.
3. Checks that:
   - every table's row count matches
   - Nepali text round-trips correctly
   - image lists keep their order
   - money is exact integer paisa
   - stock reflects the sales
   - dates match to the millisecond
   - JSON columns hold the same objects
4. Runs the migration again and checks that it updates rows without creating duplicates.

Run it:

```
docker compose --profile mysql up -d mysql
MYSQL_TEST_URL=mysql://root:dev-root-password@127.0.0.1:3306 pnpm --filter @platform/api test mysql
```

Without `MYSQL_TEST_URL` the import test is skipped. The schema-file check always runs.

## After changing a schema

Run `pnpm --filter @platform/api mysql:schema` and commit the regenerated `mysql/schema.sql` and `docs/mysql-field-mapping.md`. To change how a field is stored (for example, make a field `TEXT` instead of `VARCHAR(255)`), edit the lists at the top of `apps/api/src/mysql/mapping.ts`.
