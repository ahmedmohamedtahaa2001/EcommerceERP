import type { Pool } from "pg";

import { poolLock, type LockGuard } from "../../../infrastructure/jobs/exclusive";

/** Runs `work` while holding a lock; resolves to null when the lock is taken. */
export type TenantSyncLock = <T>(tenantId: string, work: (guard: LockGuard) => Promise<T>) => Promise<T | null>;

/**
 * One business's Shopify/Bosta sync runs one at a time, whoever starts it
 * (schedule, change trigger, or a manual button): two runs at once would
 * read the same stock baseline and apply the same adjustment twice.
 *
 * The lock is a Postgres session advisory lock, so it also holds across
 * several API servers. When its connection breaks the lock is gone; long work
 * asks its guard before going on. `work` runs in the caller's own request context.
 */
/** The advisory lock key of one business's sync (hashed with `hashtext`). */
export function syncLockKey(tenantId: string, prefix = "saturn-sync"): string {
  return `${prefix}:${tenantId}`;
}

/**
 * True when some session, on any server, holds this business's sync lock
 * right now. Reads `pg_locks` only: it never takes the lock, so it never
 * makes a sync starting at the same moment find the lock busy.
 *
 * `pg_try_advisory_lock(bigint)` shows in `pg_locks` as locktype 'advisory',
 * objsubid 1, classid = the key's high 32 bits, objid = its low 32 bits.
 */
export async function isSyncLockHeld(pool: Pick<Pool, "query">, tenantId: string, prefix = "saturn-sync"): Promise<boolean> {
  const r = await pool.query<{ held: boolean }>(`select ${lockHeldSql("$1")} as held`, [syncLockKey(tenantId, prefix)]);
  return r.rows[0]?.held === true;
}

/**
 * SQL boolean: is the advisory lock for the key in parameter `param` held
 * by any session right now? For use inside a larger statement, so a status
 * read sees the lock and the rows in one round trip.
 */
export function lockHeldSql(param: string): string {
  return `exists (
       select 1 from pg_locks l, (select hashtext(${param})::bigint as v) k
        where l.locktype = 'advisory' and l.objsubid = 1 and l.granted
          and l.database = (select oid from pg_database where datname = current_database())
          and l.classid::bigint = ((k.v >> 32) & 4294967295)
          and l.objid::bigint = (k.v & 4294967295)
     )`;
}

export function tenantSyncLock(pool: Pool, prefix = "saturn-sync"): TenantSyncLock {
  return (tenantId, work) => poolLock(pool)(syncLockKey(tenantId, prefix), work);
}
