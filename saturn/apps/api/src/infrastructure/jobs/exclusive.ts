import type { Pool, PoolClient } from "pg";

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

interface Line { client: PoolClient; users: number; broken: boolean; turn: Promise<unknown>; lost: () => void }

/**
 * The same locks, all held on one connection: so many jobs at once must not
 * use up the few connections kept for them. When that connection breaks the
 * locks are gone, as they are with the one above.
 */
export function sharedJobLock(pool: Pool): JobLock {
  const held = new Set<string>();
  let line: Line | null = null;
  let opening: Promise<Line> | null = null;
  const open = async (): Promise<Line> => {
    if (line && !line.broken) { line.users++; return line; }
    opening ??= pool.connect().then((client) => {
      const fresh: Line = { client, users: 0, broken: false, turn: Promise.resolve(), lost: () => { fresh.broken = true; } };
      client.on("error", fresh.lost);
      line = fresh;
      return fresh;
    }).finally(() => { opening = null; });
    const on = await opening;
    on.users++;
    return on;
  };
  /** One question at a time on the one connection. */
  const ask = (on: Line, sql: string, name: string): Promise<boolean> => {
    const answer = on.turn.then(async () => (await on.client.query<{ ok: boolean }>(sql, [`saturn-job:${name}`])).rows[0]?.ok === true);
    on.turn = answer.catch(() => undefined);
    return answer;
  };
  return async <T>(name: string, work: () => Promise<T>): Promise<T | null> => {
    // Postgres gives the same connection the same lock twice.
    if (held.has(name)) return null;
    held.add(name);
    try {
      return await runAsServer(async () => {
        const on = await open();
        try {
          const locked = await ask(on, "select pg_try_advisory_lock(hashtext($1)) as ok", name).catch((error: unknown) => { on.broken = true; throw error; });
          if (!locked) return null;
          try {
            return await work();
          } finally {
            await ask(on, "select pg_advisory_unlock(hashtext($1)) as ok", name).catch(() => { on.broken = true; });
          }
        } finally {
          on.users--;
          if (on.users === 0) {
            if (line === on) line = null;
            if (!on.broken) on.client.off("error", on.lost);
            on.client.release(on.broken ? true : undefined);
          }
        }
      });
    } finally {
      held.delete(name);
    }
  };
}

/** A lock that always runs the work (single process, tests). */
export const noJobLock: JobLock = async (_name, work) => work();
