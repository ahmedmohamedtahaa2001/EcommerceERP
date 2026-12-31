import { EventEmitter } from "node:events";

import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";

import { tenantSyncLock } from "../src/contexts/integration/sync/tenant-lock";

function fakePool(lockFree: boolean, unlockFails = false) {
  const events = new EventEmitter();
  let connections = 0;
  const queries: string[] = [];
  const release = vi.fn();
  const client = {
    query: vi.fn(async (sql: string) => {
      queries.push(sql);
      if (sql.includes("pg_try_advisory_lock")) return { rows: [{ ok: lockFree }] };
      if (sql.includes("pg_advisory_unlock") && unlockFails) throw new Error("connection lost");
      return { rows: [] };
    }),
    release,
    on: events.on.bind(events),
    off: events.off.bind(events),
  };
  const pool = { connect: async () => { connections += 1; return client; } } as unknown as Pool;
  return { pool, queries, release, breakConnection: () => events.emit("error", new Error("pooler restarted")), connections: () => connections };
}

describe("tenantSyncLock", () => {
  it("runs the work and unlocks when the business is free", async () => {
    const { pool, queries, release } = fakePool(true);
    const result = await tenantSyncLock(pool)("t1", async () => "done");
    expect(result).toBe("done");
    expect(queries.some((q) => q.includes("pg_advisory_unlock"))).toBe(true);
    expect(release).toHaveBeenCalledWith(undefined);
  });

  it("returns null without running anything while another sync holds the lock", async () => {
    const { pool } = fakePool(false);
    const work = vi.fn(async () => "never");
    expect(await tenantSyncLock(pool)("t1", work)).toBeNull();
    expect(work).not.toHaveBeenCalled();
  });

  it("unlocks even when the work fails", async () => {
    const { pool, queries } = fakePool(true);
    await expect(tenantSyncLock(pool)("t1", async () => Promise.reject(new Error("shopify down")))).rejects.toThrow(
      "shopify down",
    );
    expect(queries.some((q) => q.includes("pg_advisory_unlock"))).toBe(true);
  });

  it("destroys a connection whose unlock failed instead of reusing it", async () => {
    const { pool, release } = fakePool(true, true);
    await tenantSyncLock(pool)("t1", async () => "ok");
    expect(release).toHaveBeenCalledWith(true);
  });

  it("tells the work when the connection that held the lock broke, instead of taking the server down", async () => {
    const { pool, breakConnection, release } = fakePool(true);
    const seen = await tenantSyncLock(pool)("t1", async (guard) => {
      const before = guard.lost();
      breakConnection(); // without a listener this would be an uncaught error
      return [before, guard.lost()];
    });
    expect(seen).toEqual([false, true]);
    expect(release).toHaveBeenCalledWith(true);
  });

  it("gives up on a connection that no longer answers: the others get a new one", async () => {
    vi.useFakeTimers();
    try {
      const good = fakePool(true);
      const dead = { query: () => new Promise(() => undefined), release: vi.fn(), on: vi.fn(), off: vi.fn() };
      let first = true;
      const lock = tenantSyncLock({ connect: async () => { if (first) { first = false; return dead; } return good.pool.connect(); } } as unknown as Pool);
      const stuck = expect(lock("t1", async () => "never")).rejects.toThrow(/did not answer/);
      await vi.advanceTimersByTimeAsync(11_000);
      await stuck;
      expect(dead.release).toHaveBeenCalledWith(true);
      expect(await lock("t1", async () => "done")).toBe("done");
    } finally {
      vi.useRealTimers();
    }
  });

  it("a sync that needs a second lock does not wait for a second connection", async () => {
    const { pool, connections } = fakePool(true);
    const inner = await tenantSyncLock(pool)("t1", () => tenantSyncLock(pool, "saturn-products")("t1", () => tenantSyncLock(pool, "saturn-bosta")("t1", async () => "all three")));
    expect(inner).toBe("all three");
    expect(connections()).toBe(1);
  });

  it("the same business is refused twice in one server too", async () => {
    const { pool } = fakePool(true);
    const second = await tenantSyncLock(pool)("t1", () => tenantSyncLock(pool)("t1", async () => "never"));
    expect(second).toBeNull();
  });
});
