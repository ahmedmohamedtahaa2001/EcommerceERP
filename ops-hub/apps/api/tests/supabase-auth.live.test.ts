import type { FastifyInstance } from "fastify";
import Redis from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildFullApp } from "../src/wiring";
import {
  cleanup,
  createAuthUser,
  liveEnv,
  liveSupabase,
  supabaseToken,
  testSlug,
  type LiveEnv,
} from "./helpers/supabase-live";

describe.skipIf(!liveSupabase)("Supabase Auth end to end (live)", () => {
  let env: LiveEnv;
  let app: FastifyInstance;
  let redis: Redis;
  let user: { id: string; email: string; password: string };
  const saved = process.env.OPS_HUB_AUTH;

  beforeAll(async () => {
    process.env.OPS_HUB_AUTH = "supabase";
    env = liveEnv();
    redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 1 });
    app = buildFullApp(env.pool, redis, { logger: false });
    await app.ready();
    user = await createAuthUser(env);
  }, 60_000);

  afterAll(async () => {
    process.env.OPS_HUB_AUTH = saved;
    await app?.close();
    redis?.disconnect();
    if (env) await cleanup(env);
  }, 60_000);

  it("a Supabase user with no organization cannot log in", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { email: user.email, password: user.password },
    });
    expect(res.statusCode).toBe(401);
  });

  it("bootstrap needs a token Supabase accepts", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/v1/auth/bootstrap",
      headers: { authorization: "Bearer not-a-real-token" },
      payload: { organizationName: "X", slug: testSlug(), fullName: "X" },
    });
    expect(res.statusCode).toBe(401);
  });

  it("bootstrap → login → me: the owner gets the database's permissions", async () => {
    const token = await supabaseToken(env, user.email, user.password);
    const boot = await app.inject({
      method: "POST",
      url: "/v1/auth/bootstrap",
      headers: { authorization: `Bearer ${token}` },
      payload: { organizationName: "Live Test Org", slug: testSlug(), fullName: "Live Owner" },
    });
    expect(boot.statusCode, boot.body).toBe(201);
    const orgId = boot.json<{ organizationId: string }>().organizationId;
    env.createdOrgs.push(orgId);

    const { rows } = await env.pool.query<{ email: string; role: string }>(
      "select u.email, m.role from users u join memberships m on m.user_id = u.id where u.id = $1",
      [user.id],
    );
    expect(rows[0]).toEqual({ email: user.email, role: "owner" });

    const login = await app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { email: user.email, password: user.password },
    });
    expect(login.statusCode, login.body).toBe(200);
    const session = login.json<{ token: string }>().token;

    const me = await app.inject({ method: "GET", url: "/v1/auth/me", headers: { authorization: `Bearer ${session}` } });
    expect(me.statusCode, me.body).toBe(200);
    const body = me.json<{ user?: { tenantId: string; permissions: string[] }; tenantId?: string; permissions?: string[] }>();
    const profile = body.user ?? body;
    expect(profile.tenantId).toBe(orgId);
    expect(profile.permissions).toEqual(expect.arrayContaining(["users:write", "inventory:write", "refunds:approve"]));

    // A real module, through Supabase Auth and RLS: the owner creates a product.
    const product = await app.inject({
      method: "POST",
      url: "/v1/products",
      headers: { authorization: `Bearer ${session}` },
      payload: { nameAr: "منتج", nameEn: "Live product" },
    });
    expect(product.statusCode, product.body).toBe(201);
  }, 30_000);
});
