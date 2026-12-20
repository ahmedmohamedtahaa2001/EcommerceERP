import { randomUUID } from "node:crypto";

import { syncStatusResponseSchema } from "@saturn/contracts";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { AuditWriter } from "../src/contexts/platform/audit/types";
import { syncStatusBody } from "../src/contexts/integration/sync/routes";
import { SyncService } from "../src/contexts/integration/sync/sync-service";
import { syncLockKey } from "../src/contexts/integration/sync/tenant-lock";
import type { EventBus } from "../src/infrastructure/realtime/event-bus";
import { OperixPool } from "../src/infrastructure/supabase/pool";

/**
 * Sync status against Postgres: "active" comes from the sync lock (held by
 * any connection, so any server), never from a time limit; the last result
 * and the last interruption are separate, and an interruption never hides a
 * newer result. Read-only on sync_runs.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const T = "00000000-0000-4000-8000-00000000e901";

describe.skipIf(!runDbTests)("sync status (DB, advisory locks)", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const lockPool = new OperixPool({ connectionString: databaseUrl, max: 4 });
  const client = new Client({ connectionString: databaseUrl });
  const deps = (extra: object = {}) => ({
    pool,
    lockPool,
    events: { publish: async () => {}, changed: () => {} } as unknown as EventBus,
    audit: { record: async () => {} } as unknown as AuditWriter,
    ...extra,
  });
  const service = new SyncService(deps());

  async function run(status: string, minutesAgo: number, error: string | null = null): Promise<string> {
    const id = randomUUID();
    await client.query(
      `insert into sync_runs (id, organization_id, trigger, status, started_at, finished_at, error)
       values ($1, $2, 'scheduled', $3, now() - make_interval(mins => $4),
               case when $3 = 'running' then null else now() - make_interval(mins => $4) + interval '1 minute' end, $5)`,
      [id, T, status, minutesAgo, error],
    );
    return id;
  }
  /** Another app instance: its own connection holds the sync lock. */
  async function otherInstanceHoldingLock(): Promise<Client> {
    const other = new Client({ connectionString: databaseUrl });
    await other.connect();
    await other.query("select pg_advisory_lock(hashtext($1))", [syncLockKey(T)]);
    return other;
  }

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from sync_runs where organization_id = $1", [T]);
    await client.query("delete from organizations where id = $1", [T]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'sync-status', 'Sync Status')", [T]);
  });
  beforeEach(async () => {
    await client.query("delete from sync_runs where organization_id = $1", [T]);
  });
  afterAll(async () => {
    await client.query("delete from sync_runs where organization_id = $1", [T]);
    await client.query("delete from shopify_connections where organization_id = $1", [T]);
    await client.query("delete from organizations where id = $1", [T]);
    await client.end();
    await pool.end();
    await lockPool.end();
  });

  it("nothing yet: no active run, no result, no interruption", async () => {
    const o = await service.observe(T);
    expect(o).toEqual({ activeRun: null, lastCompletedRun: null, lastInterruption: null, lockHeld: false });
    expect(syncStatusResponseSchema.parse(syncStatusBody(o, { shopify: false, bosta: false }, null, false)).inProgress).toBe(false);
  });

  it("a sync running for 45 minutes on another instance is active, with its elapsed time", async () => {
    const other = await otherInstanceHoldingLock();
    try {
      const id = await run("running", 45);
      const o = await service.observe(T);
      expect(o.activeRun?.id).toBe(id);
      expect(o.activeRun!.elapsedMs).toBeGreaterThanOrEqual(45 * 60_000 - 2000);
      expect(o.lockHeld).toBe(true);
      const body = syncStatusResponseSchema.parse(syncStatusBody(o, { shopify: true, bosta: false }, null, false));
      expect(body.inProgress).toBe(true);
      expect(body.running?.id).toBe(id); // older consoles
    } finally {
      await other.end();
    }
  });

  it("a row that says running with no lock held is not active (a dead run)", async () => {
    await run("running", 3);
    const o = await service.observe(T);
    expect(o.activeRun).toBeNull();
    expect(o.lockHeld).toBe(false);
  });

  it("lock taken but no row yet (a run just starting): in progress, without an active run", async () => {
    const other = await otherInstanceHoldingLock();
    try {
      const o = await service.observe(T);
      expect(o.activeRun).toBeNull();
      expect(syncStatusBody(o, { shopify: true, bosta: false }, null, false).inProgress).toBe(true);
    } finally {
      await other.end();
    }
  });

  it("an interrupted run followed by a success: the success is shown, no interruption", async () => {
    await run("interrupted", 70);
    const ok = await run("success", 10);
    const o = await service.observe(T);
    expect(o.lastCompletedRun?.id).toBe(ok);
    expect(o.lastInterruption).toBeNull();
  });

  it("a success followed by an interruption: both, kept apart", async () => {
    const ok = await run("success", 70);
    const cut = await run("interrupted", 10);
    const o = await service.observe(T);
    expect(o.lastCompletedRun).toMatchObject({ id: ok, status: "success" });
    expect(o.lastInterruption).toMatchObject({ id: cut, status: "interrupted" });
  });

  it("an interruption recorded before this release counts as one, not as a failure", async () => {
    const ok = await run("success", 70);
    const old = await run("failed", 10, "Interrupted (the server restarted).");
    const o = await service.observe(T);
    expect(o.lastCompletedRun?.id).toBe(ok);
    expect(o.lastInterruption).toMatchObject({ id: old, status: "interrupted" });
  });

  it("failed and partial results keep their real status", async () => {
    await run("success", 90);
    const failed = await run("failed", 30, "Shopify could not be reached");
    expect((await service.observe(T)).lastCompletedRun).toMatchObject({ id: failed, status: "failed" });
    const partial = await run("partial", 5);
    expect((await service.observe(T)).lastCompletedRun).toMatchObject({ id: partial, status: "partial" });
  });

  it("many runs at different times: the newest of each kind", async () => {
    for (const m of [300, 240, 180]) await run("success", m);
    await run("interrupted", 200);
    const newest = await run("partial", 60);
    const newestCut = await run("interrupted", 20);
    await run("interrupted", 40);
    const o = await service.observe(T);
    expect(o.lastCompletedRun?.id).toBe(newest);
    expect(o.lastInterruption?.id).toBe(newestCut);
  });

  it("concurrent status requests all see the same state", async () => {
    await run("success", 30);
    await run("interrupted", 5);
    const results = await Promise.all(Array.from({ length: 20 }, () => service.observe(T)));
    for (const r of results) expect(r).toEqual(results[0]);
  });

  it("a real sync finishing while status is read: active only while it runs, then its result", async () => {
    await client.query(
      `insert into shopify_connections (organization_id, shop_domain, webhook_secret, active, auth_type, client_id, client_secret)
       values ($1, 'sync-status.myshopify.com', '', true, 'dev_dashboard', 'cid', 'secret')
       on conflict (organization_id) do update set active = true, auth_type = 'dev_dashboard'`,
      [T],
    );
    const slow = new SyncService(deps({
      pendingWrites: {
        run: async () => {
          await new Promise((r) => setTimeout(r, 400));
          return { sent: 0, skipped: 0, failed: 0, errors: [] };
        },
      },
    }));
    let done = false;
    const seen: Array<Awaited<ReturnType<SyncService["observe"]>>> = [];
    const reader = (async () => {
      while (!done) seen.push(await service.observe(T));
    })();
    const result = await slow.run(T, "manual", null);
    done = true;
    await reader;
    expect(result).not.toBeNull();
    expect(seen.some((o) => o.activeRun?.id === result!.id)).toBe(true);
    for (const o of seen) {
      // Never a different or finished run reported as active.
      if (o.activeRun) expect(o.activeRun).toMatchObject({ id: result!.id, status: "running" });
      if (o.activeRun) expect(o.lockHeld).toBe(true);
    }
    const after = await service.observe(T);
    expect(after.activeRun).toBeNull();
    expect(after.lastCompletedRun).toMatchObject({ id: result!.id, status: "success" });
  });
});
