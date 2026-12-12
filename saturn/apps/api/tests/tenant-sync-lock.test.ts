import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";

import { tenantSyncLock } from "../src/contexts/integration/sync/tenant-lock";

function fakePool(lockFree: boolean, unlockFails = false) {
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
  };
  return { pool: { connect: async () => client } as unknown as Pool, queries, release };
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
});
