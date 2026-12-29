import { randomUUID } from "node:crypto";

import { Client, type Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { AuditWriter } from "../src/contexts/platform/audit/types";
import { INTERRUPTED_REASON, SyncService } from "../src/contexts/integration/sync/sync-service";
import { isSyncLockHeld, syncLockKey, tenantSyncLock } from "../src/contexts/integration/sync/tenant-lock";
import type { EventBus } from "../src/infrastructure/realtime/event-bus";
import { OperixPool } from "../src/infrastructure/supabase/pool";

/**
 * Stale-run recovery against real Postgres advisory locks: a run left
 * "running" is closed as interrupted only when no session holds its
 * business's sync lock, never while a sync is live, and only once.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
/**
 * Recovery reads the running rows of EVERY business, so this file works on
 * its own copy of `sync_runs`: other test files running at the same time
 * neither add rows here nor have theirs closed.
 */
const SCHEMA = "test_stale_runs";
const isolatedUrl = (() => {
  const url = new URL(databaseUrl);
  url.searchParams.set("options", `-c search_path=${SCHEMA},public`);
  return url.toString();
})();
const A = "00000000-0000-4000-8000-00000000e801";
const B = "00000000-0000-4000-8000-00000000e802";

describe.skipIf(!runDbTests)("stale sync runs (DB, advisory locks)", () => {
  const pool = new OperixPool({ connectionString: isolatedUrl });
  const lockPool = new OperixPool({ connectionString: isolatedUrl, max: 4 });
  const client = new Client({ connectionString: isolatedUrl });
  const deps = (extra: object = {}) => ({
    pool,
    lockPool,
    events: { publish: async () => {}, changed: () => {} } as unknown as EventBus,
    audit: { record: async () => {} } as unknown as AuditWriter,
    ...extra,
  });
  const service = new SyncService(deps());

  async function runningRow(tenant: string, minutesAgo = 5): Promise<string> {
    const id = randomUUID();
    await client.query(
      `insert into sync_runs (id, organization_id, trigger, status, started_at)
       values ($1, $2, 'scheduled', 'running', now() - make_interval(mins => $3))`,
      [id, tenant, minutesAgo],
    );
    return id;
  }
  const row = async (id: string) =>
    (await client.query<{ status: string; error: string | null; finished_at: Date | null; duration_ms: number | null }>(
      `select status, error, finished_at, duration_ms from sync_runs where id = $1`, [id])).rows[0]!;

  /** Another server: its own connection holds the lock like a live sync does. */
  async function otherServerHoldingLock(tenant: string): Promise<Client> {
    const other = new Client({ connectionString: isolatedUrl });
    await other.connect();
    const r = await other.query<{ ok: boolean }>("select pg_try_advisory_lock(hashtext($1)) as ok", [syncLockKey(tenant)]);
    expect(r.rows[0]!.ok).toBe(true);
    return other;
  }

  beforeAll(async () => {
    await client.connect();
    await client.query(`drop schema if exists ${SCHEMA} cascade`);
    await client.query(`create schema ${SCHEMA}`);
    await client.query(`create table ${SCHEMA}.sync_runs (like public.sync_runs including all)`);
    for (const [id, slug] of [[A, "stale-a"], [B, "stale-b"]] as const) {
      await client.query("delete from sync_runs where organization_id = $1", [id]);
      await client.query("delete from organizations where id = $1", [id]);
      await client.query("insert into organizations (id, slug, name) values ($1, $2, $2)", [id, slug]);
    }
  });
  beforeEach(async () => {
    await client.query("delete from sync_runs where organization_id in ($1, $2)", [A, B]);
  });
  afterAll(async () => {
    await client.query("delete from organizations where id in ($1, $2)", [A, B]);
    await client.query(`drop schema if exists ${SCHEMA} cascade`);
    await client.end();
    await pool.end();
    await lockPool.end();
  });

  it("sees the lock exactly while a sync holds it (no false positives across businesses)", async () => {
    expect(await isSyncLockHeld(pool, A)).toBe(false);
    const lock = tenantSyncLock(lockPool);
    await lock(A, async () => {
      expect(await isSyncLockHeld(pool, A)).toBe(true);
      expect(await isSyncLockHeld(pool, B)).toBe(false);
      expect(await isSyncLockHeld(pool, A, "saturn-bosta")).toBe(false);
    });
    expect(await isSyncLockHeld(pool, A)).toBe(false);
  });

  it("finds the lock for any key, negative hashes included", async () => {
    const lock = tenantSyncLock(lockPool);
    const signs = new Set<boolean>();
    for (let i = 0; i < 25; i += 1) {
      const tenant = randomUUID();
      const h = await client.query<{ v: number }>("select hashtext($1) as v", [syncLockKey(tenant)]);
      signs.add(h.rows[0]!.v < 0);
      expect(await isSyncLockHeld(pool, tenant)).toBe(false);
      await lock(tenant, async () => expect(await isSyncLockHeld(pool, tenant)).toBe(true));
    }
    expect(signs.size).toBe(2); // both signs were exercised
  });

  it("active lock: the run stays running", async () => {
    const other = await otherServerHoldingLock(A);
    try {
      const id = await runningRow(A, 90); // even a long one
      expect(await service.recoverAbandonedRuns()).toEqual([]);
      expect((await row(id)).status).toBe("running");
    } finally {
      await other.end();
    }
  });

  it("released lock: the abandoned run becomes interrupted, with reason, time and duration", async () => {
    const id = await runningRow(A, 5);
    expect(await service.recoverAbandonedRuns()).toEqual([id]);
    const r = await row(id);
    expect(r.status).toBe("interrupted");
    expect(r.error).toBe(INTERRUPTED_REASON);
    expect(r.finished_at).toBeInstanceOf(Date);
    expect(r.duration_ms).toBeGreaterThanOrEqual(5 * 60_000 - 1000);
  });

  it("repeated recovery changes nothing after the first", async () => {
    const id = await runningRow(A);
    expect(await service.recoverAbandonedRuns()).toEqual([id]);
    const first = await row(id);
    expect(await service.recoverAbandonedRuns()).toEqual([]);
    expect(await service.recoverAbandonedRuns()).toEqual([]);
    expect(await row(id)).toEqual(first);
  });

  it("several scheduler instances at once: each run is closed exactly once, live ones never", async () => {
    const stale = [await runningRow(A), await runningRow(A, 7)];
    const other = await otherServerHoldingLock(B);
    try {
      const live = await runningRow(B);
      const instances = Array.from({ length: 4 }, () => new SyncService(deps()));
      const results = await Promise.all(instances.map((s) => s.recoverAbandonedRuns()));
      expect(results.flat().sort()).toEqual([...stale].sort());
      for (const id of stale) expect((await row(id)).status).toBe("interrupted");
      expect((await row(live)).status).toBe("running");
    } finally {
      await other.end();
    }
  });

  it("a new sync starting while detection runs: its run is never closed", async () => {
    const stale = await runningRow(A);
    let fresh = "";
    let other: Client | null = null;
    // Between reading the running rows and checking the lock, a new sync
    // takes the lock and writes its own running row (as execute() does).
    const closed = await service.recoverAbandonedRuns(async () => {
      other = await otherServerHoldingLock(A);
      fresh = await runningRow(A, 0);
    });
    try {
      expect(closed).toEqual([]);
      expect((await row(fresh)).status).toBe("running");
      expect((await row(stale)).status).toBe("running"); // left for a later tick
    } finally {
      await (other as Client | null)?.end();
    }
    // That sync is gone (its server stopped): the next tick closes both.
    expect((await service.recoverAbandonedRuns()).sort()).toEqual([stale, fresh].sort());
  });

  it("a sync that finishes while detection runs keeps its real outcome", async () => {
    const id = await runningRow(A);
    const closed = await service.recoverAbandonedRuns(async () => {
      await client.query(`update sync_runs set status = 'success', finished_at = now() where id = $1`, [id]);
    });
    expect(closed).toEqual([]);
    expect((await row(id)).status).toBe("success");
  });

  it("real syncs running while recovery repeats: never interrupted, never blocked", async () => {
    let calls = 0;
    const slow = new SyncService(deps({
      // An active Shopify link makes the edits step run; it is slow on purpose.
      pendingWrites: {
        run: async () => {
          calls += 1;
          await new Promise((r) => setTimeout(r, 400));
          return { sent: 0, skipped: 0, failed: 0, errors: [] };
        },
      },
    }));
    await client.query(
      `insert into shopify_connections (organization_id, shop_domain, webhook_secret, active, auth_type, client_id, client_secret)
       values ($1, 'stale-a.myshopify.com', '', true, 'dev_dashboard', 'cid', 'secret')
       on conflict (organization_id) do update set active = true, auth_type = 'dev_dashboard'`,
      [A],
    );
    try {
      let stop = false;
      const sweeps = (async () => {
        let n = 0;
        while (!stop) {
          expect(await service.recoverAbandonedRuns()).toEqual([]);
          n += 1;
        }
        return n;
      })();
      const run = await slow.run(A, "manual", null);
      stop = true;
      expect(await sweeps).toBeGreaterThan(3);
      expect(run).not.toBeNull(); // the lock was never busy because of recovery
      expect(calls).toBe(1);
      expect(run!.status).toBe("success");
      expect((await row(run!.id)).status).toBe("success");
    } finally {
      await client.query("delete from shopify_connections where organization_id = $1", [A]);
    }
  });

  it("deploy: the old server's run stays running while it lives, and is closed once its connection is gone", async () => {
    const oldServer = await otherServerHoldingLock(A);
    const id = await runningRow(A, 2);
    // The new server starts and its first tick runs during the overlap.
    expect(await new SyncService(deps()).recoverAbandonedRuns()).toEqual([]);
    expect((await row(id)).status).toBe("running");
    // The old server is stopped: Postgres frees its session lock.
    await oldServer.end();
    await new Promise((r) => setTimeout(r, 100));
    expect(await new SyncService(deps()).recoverAbandonedRuns()).toEqual([id]);
    expect((await row(id)).status).toBe("interrupted");
  });

  it("touches only sync_runs: no business table is read or written", async () => {
    const seen: string[] = [];
    const spy = {
      query: (sql: string, params?: unknown[]) => {
        seen.push(sql);
        return pool.query(sql, params);
      },
    } as unknown as Pool;
    await runningRow(A);
    await new SyncService({ ...deps(), pool: spy, lockPool: spy }).recoverAbandonedRuns();
    expect(seen.length).toBeGreaterThan(0);
    for (const sql of seen) {
      const tables = [...sql.matchAll(/\b(?:from|update|into|join)\s+([a-z_]+)\b(?!\s*\()/gi)].map((m) => m[1]);
      for (const t of tables) expect(["sync_runs", "pg_locks", "pg_database", "k"]).toContain(t);
    }
  });
});
