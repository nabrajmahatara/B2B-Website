// Copies every collection into MySQL. Safe to run again: rows are upserted by id, so a second run catches up
// with changes made since the first (rows deleted in Mongo meanwhile are not deleted; run it during a write freeze
// for the final pass, see docs/mysql-migration.md).
import mysql from 'mysql2/promise';
import { ddl, tables, toRow } from './mapping.js';

export type MigrationReport = Record<string, { mongo: number; mysql: number }>;

export async function migrateToMysql(mysqlUrl: string, { batch = 500, log = (_: string) => {} } = {}): Promise<MigrationReport> {
  const db = await mysql.createConnection({ uri: mysqlUrl, timezone: 'Z', multipleStatements: true, dateStrings: false });
  try {
    await db.query(ddl());
    const report: MigrationReport = {};
    for (const t of tables()) {
      const cols = t.columns.map((c) => `\`${c.column}\``).join(', ');
      const update = t.columns.filter((c) => c.column !== 'id').map((c) => `\`${c.column}\` = VALUES(\`${c.column}\`)`).join(', ');
      const flush = async (rows: unknown[][]) => {
        if (!rows.length) return;
        await db.query(`INSERT INTO \`${t.name}\` (${cols}) VALUES ? ON DUPLICATE KEY UPDATE ${update}`, [rows]);
      };
      let rows: unknown[][] = [];
      let n = 0;
      for await (const doc of t.model.collection.find({})) {
        rows.push(toRow(t, doc));
        n++;
        if (rows.length >= batch) { await flush(rows); rows = []; }
      }
      await flush(rows);
      const [[{ c }]] = (await db.query(`SELECT COUNT(*) AS c FROM \`${t.name}\``)) as unknown as [[{ c: number }]];
      report[t.name] = { mongo: await t.model.collection.countDocuments(), mysql: Number(c) };
      log(`${t.name}: ${n} copied, ${c} in MySQL`);
    }
    return report;
  } finally {
    await db.end();
  }
}
