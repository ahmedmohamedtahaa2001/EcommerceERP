import { afterEach, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

import {
  CONNECTION_USER,
  OperixPool,
  RESET_STATEMENT,
  scopeStatement,
} from "../src/infrastructure/supabase/pool";
import { runWithUser } from "../src/infrastructure/supabase/request-context";

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "33333333-3333-4333-8333-333333333333";

const realConnect = Pool.prototype.connect;
afterEach(() => {
  Pool.prototype.connect = realConnect;
});

/** An OperixPool whose underlying checkout hands out one recorded fake client. */
function fakeOperixPool(failOn?: string) {
  const queries: string[] = [];
  const releases: unknown[] = [];
  const client = {
    async query(text: string) {
      queries.push(text);
      if (failOn && text.includes(failOn)) throw new Error("boom");
      return { rows: [], rowCount: 0 };
    },
    release(err?: unknown) {
      releases.push(err);
    },
  } as unknown as PoolClient & Record<symbol, unknown>;
  const pool = new OperixPool({ max: 1 });
  // Replace pg's real checkout with the fake client.
  Pool.prototype.connect = (async () => client) as never;
  return { pool, client, queries, releases };
}

describe("scopeStatement", () => {
  it("rejects a non-UUID user id", () => {
    expect(() => scopeStatement("x' or 1=1")).toThrow(/UUID/);
  });

  it("builds session and transaction-local forms", () => {
    expect(scopeStatement(USER_A)).toContain("', false); set role ops_app");
    expect(scopeStatement(USER_A, true)).toContain("', true); set local role ops_app");
  });
});

describe("OperixPool", () => {
  it("switches only when the caller differs from who the connection acts as", async () => {
    const f = fakeOperixPool();

    await runWithUser(USER_A, () => f.pool.connect());
    expect(f.queries).toEqual([scopeStatement(USER_A)]);
    expect(f.client[CONNECTION_USER]).toBe(USER_A);

    await runWithUser(USER_A, () => f.pool.connect());
    expect(f.queries).toHaveLength(1); // same user: no round trip

    await runWithUser(USER_B, () => f.pool.connect());
    expect(f.queries.at(-1)).toBe(scopeStatement(USER_B));

    await f.pool.connect(); // service context
    expect(f.queries.at(-1)).toBe(RESET_STATEMENT);
    expect(f.client[CONNECTION_USER]).toBeNull();

    await f.pool.connect();
    expect(f.queries).toHaveLength(3);
  });

  it("destroys a connection whose switch fails", async () => {
    const f = fakeOperixPool("set role");
    await expect(runWithUser(USER_A, () => f.pool.connect())).rejects.toThrow("boom");
    expect(f.releases).toHaveLength(1);
    expect(f.releases[0]).toBeInstanceOf(Error);
    expect(f.client[CONNECTION_USER]).toBeUndefined();
  });
});
