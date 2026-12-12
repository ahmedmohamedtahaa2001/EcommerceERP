import { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";

import { advisoryJobLock } from "../src/infrastructure/jobs/exclusive";

const databaseUrl =
  process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";

describe.skipIf(!runDbTests)("advisoryJobLock (DB)", () => {
  // Two pools stand in for two API processes.
  const a = new Pool({ connectionString: databaseUrl, max: 2 });
  const b = new Pool({ connectionString: databaseUrl, max: 2 });
  afterAll(async () => {
    await a.end();
    await b.end();
  });

  it("runs a job in one process at a time, then frees it", async () => {
    const lockA = advisoryJobLock(a);
    const lockB = advisoryJobLock(b);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));

    const first = lockA("test-job", async () => {
      await held;
      return "a";
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(await lockB("test-job", async () => "b")).toBeNull();
    expect(await lockB("other-job", async () => "b")).toBe("b");

    release();
    expect(await first).toBe("a");
    expect(await lockB("test-job", async () => "b")).toBe("b");
  });

  it("frees the lock when the job throws", async () => {
    const lockA = advisoryJobLock(a);
    await expect(lockA("throwing-job", async () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    expect(await advisoryJobLock(b)("throwing-job", async () => 1)).toBe(1);
  });
});
