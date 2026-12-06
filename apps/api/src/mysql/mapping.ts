// MongoDB -> MySQL 8 mapping, derived from the Mongoose schemas so it cannot drift from them.
// Every collection becomes a table of the same name; nested fields are flattened (contact.phone -> contact_phone);
// free-form values (theme schedule, audit changes, order history, string lists) become JSON columns.
// The DDL (mysql/schema.sql), the field table in docs/mysql-migration.md, and the migration script all read this file.
import type { Model, Schema } from 'mongoose';
import { models } from '../db.js';

export type Column = { field: string; column: string; sql: string; nullable: boolean };
export type Table = { name: string; collection: string; columns: Column[]; indexes: string[]; extra: string[]; model: Model<unknown> };

// Text that can be longer than a VARCHAR(255) index-friendly column.
const LONG_TEXT = new Set(['description', 'about', 'notes', 'message', 'summary', 'status_reason', 'failure_reason', 'error', 'address',
  'contact.address', 'billing.address', 'seller.address', 'buyer.address', 'password_hash', 'totp_secret_enc', 'text.subtext']);
const MEDIUM_TEXT = new Set(['jobs.input', 'jobs.output']); // CSV import/export bodies
const DECIMAL = new Set(['vat_rate']);
// Partial unique indexes MySQL cannot express directly become a generated column + UNIQUE.
const GENERATED: Record<string, { columns: string[]; indexes: string[] }> = {
  stores: {
    columns: ['`custom_domain_live` VARCHAR(255) AS (IF(`custom_domain_verified_at` IS NULL, NULL, `custom_domain`)) STORED'],
    indexes: ['UNIQUE KEY `custom_domain_verified_unique` (`custom_domain_live`)'],
  },
  invoices: {
    columns: ["`open_period_start` DATETIME(3) AS (IF(`status` = 'open', `period_start`, NULL)) STORED"],
    indexes: ['UNIQUE KEY `one_open_invoice_per_period` (`store_id`, `open_period_start`)'],
  },
};
const REPLACED_INDEXES: Record<string, string[]> = { stores: ['custom_domain'], invoices: ['store_id,period_start'] };

export const columnName = (field: string) => (field === '_id' ? 'id' : field.replaceAll('.', '_'));

function sqlType(collection: string, field: string, t: { instance: string; options?: { enum?: unknown } }) {
  const leaf = field.split('.').pop()!;
  switch (t.instance) {
    case 'String':
      if (MEDIUM_TEXT.has(`${collection}.${field}`)) return 'MEDIUMTEXT';
      if (LONG_TEXT.has(field)) return 'TEXT';
      if (field === '_id' || leaf.endsWith('_id') || field === 'created_by') return 'VARCHAR(64)';
      if (t.options?.enum) return 'VARCHAR(32)';
      return 'VARCHAR(255)';
    case 'Number': return DECIMAL.has(field) ? 'DECIMAL(5,2)' : 'BIGINT'; // money is integer paisa
    case 'Date': return 'DATETIME(3)'; // stored in UTC
    case 'Boolean': return 'TINYINT(1)';
    default: return 'JSON'; // Mixed, Embedded, Array
  }
}

function tableFor(m: Model<unknown>): Table {
  const collection = m.collection.collectionName;
  const schema = m.schema as Schema;
  const columns: Column[] = [];
  schema.eachPath((field, t) => {
    if (field === '__v') return;
    const type = t as unknown as { instance: string; isRequired?: boolean; options?: { enum?: unknown; default?: unknown } };
    columns.push({ field, column: columnName(field), sql: sqlType(collection, field, type), nullable: field !== '_id' && !type.isRequired });
  });
  const replaced = REPLACED_INDEXES[collection] ?? [];
  const indexes = schema.indexes()
    .filter(([keys]) => !replaced.includes(Object.keys(keys).join(',')))
    .map(([keys, opts], i) => {
      const cols = Object.entries(keys).map(([k, dir]) => `\`${columnName(k)}\`${dir === -1 ? ' DESC' : ''}`).join(', ');
      const name = (opts.name as string | undefined) ?? `${Object.keys(keys).map(columnName).join('_')}_${i}`;
      return `${opts.unique ? 'UNIQUE KEY' : 'KEY'} \`${name.slice(0, 64)}\` (${cols})`;
    });
  return { name: collection, collection, columns, indexes: [...indexes, ...(GENERATED[collection]?.indexes ?? [])], extra: GENERATED[collection]?.columns ?? [], model: m };
}

/** Tables in a safe load order (no foreign keys are declared, so any order works; this one reads naturally). */
export const tables = (): Table[] => (Object.values(models) as unknown as Model<unknown>[]).map(tableFor);

export function ddl(): string {
  return tables().map((t) => {
    const lines = [
      ...t.columns.map((c) => `  \`${c.column}\` ${c.sql}${c.nullable ? ' NULL' : ' NOT NULL'}`),
      ...t.extra.map((e) => `  ${e}`),
      '  PRIMARY KEY (`id`)',
      ...t.indexes.map((i) => `  ${i}`),
    ];
    return `CREATE TABLE IF NOT EXISTS \`${t.name}\` (\n${lines.join(',\n')}\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_as_cs;`; // case- and accent-sensitive, like MongoDB
  }).join('\n\n');
}

const get = (doc: Record<string, unknown>, path: string) => path.split('.').reduce<unknown>((v, k) => (v == null ? undefined : (v as Record<string, unknown>)[k]), doc);

/** One Mongo document as a row of values in column order. */
export function toRow(t: Table, doc: Record<string, unknown>): unknown[] {
  return t.columns.map((c) => {
    const v = get(doc, c.field);
    if (v === undefined || v === null) return null;
    if (c.sql === 'JSON') return JSON.stringify(v);
    if (c.sql === 'TINYINT(1)') return v ? 1 : 0;
    if (v instanceof Date) return v; // mysql2 writes Date in the connection time zone; the pool is set to UTC
    return v;
  });
}
