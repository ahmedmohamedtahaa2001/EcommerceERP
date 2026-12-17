import type { Pool, PoolClient } from "pg";

import { runAsServer } from "../../../infrastructure/supabase/request-context";

/** Runs `work` while holding a lock; resolves to null when the lock is taken. */
export type TenantSyncLock = <T>(tenantId: string, work: () => Promise<T>) => Promise<T | null>;

/**
 * One business's Shopify/Bosta sync runs one at a time, whoever starts it
 * (schedule, change trigger, or a manual button): two runs at once would
 * read the same stock baseline and apply the same adjustment twice.
 *
 * The lock is a Postgres session advisory lock, so it also holds across
 * several API servers. `work` runs in the caller's own request context.
 */
export function tenantSyncLock(pool: Pool, prefix = "saturn-sync"): TenantSyncLock {
  return async (tenantId, work) => {
    const key = `${prefix}:${tenantId}`;
    const client: PoolClient = await runAsServer(() => pool.connect());
    let locked = false;
    try {
      const r = await client.query<{ ok: boolean }>(
        "select pg_try_advisory_lock(hashtext($1)) as ok",
        [key],
      );
      locked = r.rows[0]?.ok === true;
    } catch (error) {
      // The connection's state is unknown: destroy it rather than reuse it.
      client.release(true);
      throw error;
    }
    if (!locked) {
      client.release();
      return null;
    }
    let unlockFailed = false;
    try {
      return await work();
    } finally {
      await client
        .query("select pg_advisory_unlock(hashtext($1))", [key])
        .catch(() => {
          unlockFailed = true;
        });
      // A connection that may still hold the lock is destroyed, not reused.
      client.release(unlockFailed ? true : undefined);
    }
  };
}
