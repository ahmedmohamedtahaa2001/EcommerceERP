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

/** Taking or freeing a lock is instant; longer means the connection is dead. */
const ANSWER_MS = 10_000;

interface Line { client: PoolClient; users: number; broken: boolean; turn: Promise<unknown>; lost: () => void }

/** Told to the work under a lock: whether the lock was lost meanwhile. */
export interface LockGuard { lost(): boolean }
export type SharedLock = <T>(key: string, work: (guard: LockGuard) => Promise<T>) => Promise<T | null>;

/**
 * Advisory locks that all live on one connection of `pool`: so many jobs and
 * syncs at once must not use up the few connections kept for them, and work
 * that needs a second lock must not wait for a second connection. When that
 * connection breaks, Postgres lets go of the locks: the work is told through
 * its guard, and the process goes on.
 */
export function sharedLock(pool: Pool): SharedLock {
  const held = new Set<string>();
  let line: Line | null = null;
  let opening: Promise<Line> | null = null;
  const open = async (): Promise<Line> => {
    if (line && !line.broken) { line.users++; return line; }
    opening ??= runAsServer(() => pool.connect()).then((client) => {
      const fresh: Line = { client, users: 0, broken: false, turn: Promise.resolve(), lost: () => { fresh.broken = true; } };
      client.on("error", fresh.lost);
      line = fresh;
      return fresh;
    }).finally(() => { opening = null; });
    const on = await opening;
    on.users++;
    return on;
  };
  /** One question at a time on the one connection. No answer: given up, so the others get a new connection. */
  const ask = (on: Line, sql: string, key: string): Promise<boolean> => {
    const answer = on.turn.then(async () => {
      if (on.broken) throw new Error("The connection that held the locks was lost.");
      let timer: NodeJS.Timeout | undefined;
      try {
        const late = new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => { on.broken = true; reject(new Error("The database did not answer a lock question.")); }, ANSWER_MS);
        });
        return (await Promise.race([on.client.query<{ ok: boolean }>(sql, [key]), late])).rows[0]?.ok === true;
      } finally {
        clearTimeout(timer);
      }
    });
    on.turn = answer.catch(() => undefined);
    return answer;
  };
  return async <T>(key: string, work: (guard: LockGuard) => Promise<T>): Promise<T | null> => {
    // Postgres gives the same connection the same lock twice.
    if (held.has(key)) return null;
    held.add(key);
    try {
      const on = await open();
      try {
        const locked = await ask(on, "select pg_try_advisory_lock(hashtext($1)) as ok", key).catch((error: unknown) => { on.broken = true; throw error; });
        if (!locked) return null;
        try {
          return await work({ lost: () => on.broken });
        } finally {
          await ask(on, "select pg_advisory_unlock(hashtext($1)) as ok", key).catch(() => { on.broken = true; });
        }
      } finally {
        on.users--;
        if (on.users === 0) {
          if (line === on) line = null;
          // A connection that may still hold a lock is destroyed, not reused.
          if (!on.broken) on.client.off("error", on.lost);
          on.client.release(on.broken ? true : undefined);
        }
      }
    } finally {
      held.delete(key);
    }
  };
}

const perPool = new WeakMap<Pool, SharedLock>();
/** The shared lock of a pool: everyone who asks for the same pool gets the same one. */
export function poolLock(pool: Pool): SharedLock {
  let lock = perPool.get(pool);
  if (!lock) perPool.set(pool, (lock = sharedLock(pool)));
  return lock;
}

/** `advisoryJobLock` on the pool's shared connection. */
export function sharedJobLock(pool: Pool): JobLock {
  return (name, work) => runAsServer(() => poolLock(pool)(`saturn-job:${name}`, work));
}

/** A lock that always runs the work (single process, tests). */
export const noJobLock: JobLock = async (_name, work) => work();
