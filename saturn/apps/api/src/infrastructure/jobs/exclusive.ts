import type { Pool } from "pg";

import { runAsServer } from "../supabase/request-context";

/**
 * Runs `work` only if no other process is running the job of the same name;
 * resolves to null when another process holds it.
 *
 * Every API process starts the same timers (recipes, morning digest, COD
 * follow-ups, lead sweep, Bosta sync). Their checks ("already sent today?",
 * "already logged?") are read-then-send, so two processes — a second
 * instance, or old and new overlapping during a deploy — could both send the
 * same WhatsApp message. A session-level Postgres advisory lock, held for the
 * length of one run, makes each job run in one process at a time.
 */
export type JobLock = <T>(name: string, work: () => Promise<T>) => Promise<T | null>;

export function advisoryJobLock(pool: Pool): JobLock {
  return async <T>(name: string, work: () => Promise<T>): Promise<T | null> =>
    runAsServer(async () => {
      const key = `saturn-job:${name}`;
      const client = await pool.connect();
      let locked = false;
      let broken = false;
      try {
        const r = await client.query<{ ok: boolean }>(
          "select pg_try_advisory_lock(hashtext($1)) as ok",
          [key],
        );
        locked = r.rows[0]?.ok === true;
        if (!locked) return null;
        return await work();
      } catch (error) {
        if (!locked) broken = true; // the lock query itself failed
        throw error;
      } finally {
        if (locked) {
          await client
            .query("select pg_advisory_unlock(hashtext($1))", [key])
            .catch(() => {
              broken = true;
            });
        }
        // A connection that may still hold the lock is destroyed, not reused.
        client.release(broken ? true : undefined);
      }
    });
}

/** A lock that always runs the work (single process, tests). */
export const noJobLock: JobLock = async (_name, work) => work();
