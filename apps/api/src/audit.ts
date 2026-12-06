// One call per important action: who did it (store user or platform admin, taken from the request), what, to what.
import type { Request } from 'express';
import { auditLogs, type Tx } from './db.js';

type Opts = { target_type?: string; target_id?: string; changes?: Record<string, [unknown, unknown]>; store_id?: string };

export function audit(req: Request, action: string, summary: string, opts: Opts = {}, tx?: Tx) {
  const actor = req.admin
    ? { actor_type: 'admin' as const, actor_id: req.admin.id, actor_name: req.admin.name }
    : req.user
      ? { actor_type: 'user' as const, actor_id: req.user.id, actor_name: req.user.name }
      : { actor_type: 'system' as const, actor_name: '' };
  const { store_id = req.store?.id, ...rest } = opts;
  return auditLogs.record({ ...actor, ...rest, store_id, action, summary, ip: req.ip }, tx);
}

/** The keys whose values differ, as { key: [before, after] }; undefined when nothing changed. */
export function diff<T extends object>(before: T, after: Partial<T>, keys: (keyof T)[]) {
  const changes = Object.fromEntries(keys
    .filter((k) => after[k] !== undefined && JSON.stringify(before[k]) !== JSON.stringify(after[k]))
    .map((k) => [k, [before[k], after[k]]]));
  return Object.keys(changes).length ? (changes as Record<string, [unknown, unknown]>) : undefined;
}
