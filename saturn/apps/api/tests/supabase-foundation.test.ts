import { afterEach, describe, expect, it } from "vitest";

import { authProvider, supabaseSettings } from "../src/infrastructure/supabase/config";
import { currentUserId, runWithUser } from "../src/infrastructure/supabase/request-context";
import { withOrg } from "../src/infrastructure/supabase/with-org";

const ORG = "22222222-2222-4222-8222-222222222222";
const USER = "11111111-1111-4111-8111-111111111111";

/** Records every query and lets a test make one of them fail. */
function fakePool(failOn?: string) {
  const queries: { text: string; values: unknown[] | undefined }[] = [];
  let released = false;
  const client = {
    async query(text: string, values?: unknown[]) {
      queries.push({ text, values });
      if (failOn && text.includes(failOn)) throw new Error("boom");
      return { rows: [], rowCount: 0 };
    },
    release() {
      released = true;
    },
  };
  return {
    pool: { connect: async () => client } as never,
    queries,
    released: () => released,
  };
}

describe("auth provider config", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it("defaults to local password auth", () => {
    delete process.env.SATURN_AUTH;
    expect(authProvider()).toBe("local");
  });

  it("accepts supabase and rejects unknown values", () => {
    process.env.SATURN_AUTH = "supabase";
    expect(authProvider()).toBe("supabase");
    process.env.SATURN_AUTH = "ldap";
    expect(() => authProvider()).toThrow(/SATURN_AUTH/);
  });

  it("requires the Supabase URL and publishable key, without a trailing slash", () => {
    process.env.SUPABASE_URL = "https://x.supabase.co/";
    delete process.env.SUPABASE_PUBLISHABLE_KEY;
    expect(() => supabaseSettings()).toThrow(/SUPABASE_PUBLISHABLE_KEY/);
    process.env.SUPABASE_PUBLISHABLE_KEY = "pk";
    expect(supabaseSettings()).toEqual({ url: "https://x.supabase.co", publishableKey: "pk" });
  });
});

describe("request context", () => {
  it("is empty outside a request", () => {
    expect(currentUserId()).toBeNull();
  });

  it("carries the user through async work", async () => {
    const seen = await runWithUser(USER, async () => {
      await new Promise((r) => setTimeout(r, 1));
      return currentUserId();
    });
    expect(seen).toBe(USER);
    expect(currentUserId()).toBeNull();
  });
});

describe("withOrg", () => {
  it("runs as the signed-in user with JWT claims, inside a transaction", async () => {
    const f = fakePool();
    const result = await runWithUser(USER, () =>
      withOrg(f.pool, ORG, async (client) => {
        await client.query("select 1");
        return "ok";
      }),
    );
    expect(result).toBe("ok");
    const texts = f.queries.map((q) => q.text);
    // Begin, claims and role travel in one round trip.
    expect(texts).toHaveLength(3);
    expect(texts[0]).toBe(
      `begin; select set_config('request.jwt.claims', '${JSON.stringify({
        sub: USER,
        role: "authenticated",
      })}', true); set local role ops_app`,
    );
    expect(texts.slice(1)).toEqual(["select 1", "commit"]);
    expect(f.released()).toBe(true);
  });

  it("sends only begin when the connection already acts as the user", async () => {
    const { CONNECTION_USER } = await import("../src/infrastructure/supabase/pool");
    const f = fakePool();
    const client = await (f.pool as { connect: () => Promise<Record<symbol, unknown>> }).connect();
    client[CONNECTION_USER] = USER;
    await runWithUser(USER, () =>
      withOrg(f.pool, ORG, async (c) => {
        await c.query("select 1");
      }),
    );
    expect(f.queries.map((q) => q.text)).toEqual(["begin", "select 1", "commit"]);
  });

  it("runs in the service context when there is no request user", async () => {
    const f = fakePool();
    await withOrg(f.pool, ORG, async (client) => {
      await client.query("select 1");
    });
    expect(f.queries.map((q) => q.text)).toEqual(["begin", "select 1", "commit"]);
  });

  it("rolls back and releases on error", async () => {
    const f = fakePool("select 1");
    await expect(
      runWithUser(USER, () =>
        withOrg(f.pool, ORG, async (client) => {
          await client.query("select 1");
        }),
      ),
    ).rejects.toThrow("boom");
    expect(f.queries.at(-1)!.text).toBe("rollback");
    expect(f.released()).toBe(true);
  });

  it("rejects a non-UUID organization id before touching the pool", async () => {
    const f = fakePool();
    await expect(withOrg(f.pool, "not-a-uuid", async () => 1)).rejects.toThrow(
      /UUID/,
    );
    expect(f.queries).toHaveLength(0);
  });

  it("rejects a non-UUID user id", async () => {
    const f = fakePool();
    await expect(
      runWithUser("x' or 1=1", () => withOrg(f.pool, ORG, async () => 1)),
    ).rejects.toThrow(/UUID/);
    expect(f.queries).toHaveLength(0);
  });
});

describe("request scope through Fastify", () => {
  it("a user bound in a preHandler is visible in the handler and its async work", async () => {
    const { default: Fastify } = await import("fastify");
    const { bindUser, openRequestScope } = await import(
      "../src/infrastructure/supabase/request-context"
    );
    const app = Fastify();
    app.addHook("onRequest", (_req, _reply, done) => openRequestScope(done));
    app.get(
      "/who",
      {
        preHandler: async () => {
          await new Promise((r) => setTimeout(r, 1));
          bindUser(USER);
        },
      },
      async () => {
        await new Promise((r) => setTimeout(r, 1));
        return { user: currentUserId() };
      },
    );
    app.get("/anon", async () => ({ user: currentUserId() }));

    const who = await app.inject({ method: "GET", url: "/who" });
    const anon = await app.inject({ method: "GET", url: "/anon" });
    expect(who.json()).toEqual({ user: USER });
    expect(anon.json()).toEqual({ user: null });
    await app.close();
  });

  it("concurrent requests do not see each other's user", async () => {
    const { default: Fastify } = await import("fastify");
    const { bindUser, openRequestScope } = await import(
      "../src/infrastructure/supabase/request-context"
    );
    const app = Fastify();
    app.addHook("onRequest", (_req, _reply, done) => openRequestScope(done));
    app.get<{ Querystring: { u: string; wait: string } }>(
      "/who",
      { preHandler: async (req) => bindUser(req.query.u) },
      async (req) => {
        await new Promise((r) => setTimeout(r, Number(req.query.wait)));
        return { user: currentUserId() };
      },
    );
    const ids = Array.from({ length: 20 }, (_, i) =>
      `11111111-1111-4111-8111-${String(i).padStart(12, "0")}`,
    );
    const results = await Promise.all(
      ids.map((u, i) =>
        app.inject({ method: "GET", url: `/who?u=${u}&wait=${(20 - i) % 7}` }),
      ),
    );
    expect(results.map((r) => r.json().user)).toEqual(ids);
    await app.close();
  });
});
