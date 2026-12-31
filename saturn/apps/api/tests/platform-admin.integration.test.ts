import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { PgAuditWriter } from "../src/contexts/platform/audit/pg";
import { PgUserDirectory } from "../src/contexts/platform/auth/pg-directory";
import { AuthService } from "../src/contexts/platform/auth/service";
import { ShopifyService } from "../src/contexts/integration/integrations/shopify/service";
import type { OrderService } from "../src/contexts/sales/orders/service";
import { PlatformAdminService } from "../src/contexts/platform/platform-admin/service";
import { AdminTokenManager } from "../src/contexts/integration/integrations/shopify/admin-token";
import { CHANGE_TOPICS, ShopifyWebhookRegistrar } from "../src/contexts/integration/integrations/shopify/webhook-registration";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { runWithUser } from "../src/infrastructure/supabase/request-context";
import { withOrg } from "../src/infrastructure/supabase/with-org";
import { UserAdminService } from "../src/contexts/platform/users/service";
import { FakeClock, FakeHasher, FakeSessions, SESSION_TTL_SECONDS } from "./fakes";

const databaseUrl =
  process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";

const run = randomUUID().slice(0, 8);
const ADMIN_EMAIL = `platform-admin-${run}@saturn.test`;
const OWNER_EMAIL = `store-owner-${run}@saturn.test`;
const PASSWORD = "a-long-test-password";

describe.skipIf(!runDbTests)("platform administration (DB)", () => {
  let client: Client;
  let pool: OperixPool;
  let app: ReturnType<typeof buildApp>;
  const createdStores: string[] = [];
  const adminId = randomUUID();
  let refuse = false;

  const fetchImpl = (async (url: string | URL) => {
    if (refuse) {
      return new Response(
        JSON.stringify({ error: "invalid_client", error_description: "Client secret was incorrect." }),
        { status: 400 },
      );
    }
    if (String(url).includes("/graphql.json")) {
      return new Response(JSON.stringify({ data: { shop: { name: "Platform Store", currencyCode: "USD" } } }), { status: 200 });
    }
    return new Response(
      JSON.stringify({ access_token: "at_platform", scope: "read_orders", expires_in: 86399 }),
      { status: 200 },
    );
  }) as typeof fetch;

  const storeBody = (suffix: string) => ({
    businessName: `Platform Test ${run} ${suffix}`,
    owner: { email: suffix === "a" ? OWNER_EMAIL : `owner-${suffix}-${run}@saturn.test`, fullName: "Store Owner", password: PASSWORD },
    shopify: {
      shopDomain: `platform-${suffix}-${run}.myshopify.com`,
      webhookSecret: "shpss_platform",
      clientId: "client-id-1",
      clientSecret: "client-secret-1",
    },
  });

  async function login(email: string): Promise<string> {
    const r = await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email, password: PASSWORD } });
    expect(r.statusCode).toBe(200);
    return r.json<{ token: string }>().token;
  }
  const auth = (token: string) => ({ authorization: `Bearer ${token}` });

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl });
    await client.connect();
    pool = new OperixPool({ connectionString: databaseUrl });
    const hasher = new FakeHasher();
    await client.query(
      `insert into users (id, email, full_name, password_hash) values ($1, $2, 'Admin', $3)`,
      [adminId, ADMIN_EMAIL, await hasher.hash(PASSWORD)],
    );
    await client.query(`insert into platform_admins (user_id) values ($1)`, [adminId]);

    const clock = new FakeClock();
    const audit = new PgAuditWriter(pool);
    const users = new UserAdminService(pool, hasher, clock);
    const shopify = new ShopifyService(pool, {} as OrderService, fetchImpl);
    app = buildApp({
      logger: false,
      audit,
      shopify,
      userAdmin: users,
      platformAdmin: new PlatformAdminService({
        pool, shopify, users, hasher,
        webhookWatch: {
          remember: async () => undefined, forget: async () => undefined,
          look: async (_store, repair) => ({ state: repair ? "whole" : "missing", missing: repair ? [] : ["ORDERS_CREATE"], restored: repair ? ["ORDERS_CREATE"] : [], refused: [] }),
        },
      }),
      auth: new AuthService({
        users: new PgUserDirectory(pool),
        passwords: hasher,
        sessions: new FakeSessions(clock),
        limiter: { blockedFor: async () => 0, recordFailure: async () => {}, reset: async () => {} },
        clock,
        sessionTtlSeconds: SESSION_TTL_SECONDS,
      }),
    });
  });

  afterAll(async () => {
    for (const id of createdStores) {
      await client.query(
        `delete from users where id in (select user_id from memberships where organization_id = $1)`,
        [id],
      );
      await client.query(`delete from organizations where id = $1`, [id]);
    }
    await client.query(`delete from users where id = $1`, [adminId]);
    await client.end();
    await pool.end();
    await app.close();
  });

  it("signs the administrator in without a business and marks the session", async () => {
    const token = await login(ADMIN_EMAIL);
    const me = await app.inject({ method: "GET", url: "/v1/auth/me", headers: auth(token) });
    expect(me.statusCode).toBe(200);
    expect(me.json<{ user: { platformAdmin?: boolean; tenantId: string | null } }>().user).toMatchObject({
      platformAdmin: true,
      tenantId: null,
    });
    // Business modules stay closed to an account outside any business.
    const orders = await app.inject({ method: "GET", url: "/v1/integrations/shopify", headers: auth(token) });
    expect(orders.statusCode).toBe(403);
  });

  it("creates a business, its owner and its verified store link in one step", async () => {
    const token = await login(ADMIN_EMAIL);
    const r = await app.inject({ method: "POST", url: "/v1/platform/stores", headers: auth(token), payload: storeBody("a") });
    expect(r.statusCode).toBe(201);
    const store = r.json<{ store: { id: string; webhookPath: string; connection: Record<string, unknown>; members: Array<{ email: string; role: string }> } }>().store;
    createdStores.push(store.id);
    expect(store.members).toEqual([expect.objectContaining({ email: OWNER_EMAIL, role: "owner" })]);
    expect(store.connection).toMatchObject({
      shopDomain: `platform-a-${run}.myshopify.com`,
      authType: "dev_dashboard",
      hasClientCredentials: true,
      hasWebhookSecret: true,
    });
    expect(store.webhookPath).toBe(`/v1/webhooks/shopify/${store.id}/orders`);
    expect(JSON.stringify(store)).not.toContain("client-secret-1");
    expect(JSON.stringify(store)).not.toContain("shpss_platform");

    const list = await app.inject({ method: "GET", url: "/v1/platform/stores", headers: auth(token) });
    expect(list.json<{ stores: Array<{ id: string }> }>().stores.map((s) => s.id)).toContain(store.id);

    const audit = await client.query<{ action: string; actor_id: string }>(
      `select action, actor_id from audit_log where organization_id = $1`,
      [store.id],
    );
    expect(audit.rows).toContainEqual(expect.objectContaining({ action: "platform.store_created", actor_id: adminId }));

    // The new business sells in its store's currency (USD here), and the log says why it changed.
    const org = await client.query<{ default_currency: string }>("select default_currency from organizations where id = $1", [store.id]);
    expect(org.rows[0]!.default_currency).toBe("USD");
    const followed = await client.query<{ before: unknown; after: unknown }>(
      `select before, after from audit_log where organization_id = $1 and action = 'company.currency_followed_store'`,
      [store.id],
    );
    expect(followed.rows).toHaveLength(1);
    expect(followed.rows[0]).toMatchObject({
      before: { defaultCurrency: "EGP" },
      after: { defaultCurrency: "USD", otherCurrencyRecords: { variants: 0, orders: 0, purchaseOrders: 0 } },
    });
  });

  it("turns instant updates on for a store the administrator is not a member of", async () => {
    // The administrator is signed in but belongs to no business: the store's
    // credentials must still be read (in the server context), not hidden by RLS.
    const storeId = createdStores[0]!;
    const subscribed: Array<{ id: string; topic: string; uri: string }> = [];
    const shopifyFetch = (async (url: string | URL, init?: RequestInit) => {
      if (!String(url).includes("/graphql.json")) {
        return new Response(JSON.stringify({ access_token: "at_changes", scope: "read_products", expires_in: 86399 }), { status: 200 });
      }
      const body = JSON.parse(String(init?.body)) as { query: string; variables: { topic?: string; url?: string } };
      if (body.query.includes("webhookSubscriptionCreate")) {
        subscribed.push({ id: `gid://shopify/WebhookSubscription/${subscribed.length + 1}`, topic: body.variables.topic!, uri: body.variables.url! });
        return new Response(JSON.stringify({ data: { webhookSubscriptionCreate: { webhookSubscription: { id: "x" }, userErrors: [] } } }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: { webhookSubscriptions: { nodes: subscribed } } }), { status: 200 });
    }) as typeof fetch;
    const service = new PlatformAdminService({
      pool,
      shopify: new ShopifyService(pool, {} as OrderService, fetchImpl),
      users: new UserAdminService(pool, new FakeHasher(), new FakeClock()),
      hasher: new FakeHasher(),
      webhooks: new ShopifyWebhookRegistrar(new AdminTokenManager(pool, shopifyFetch), shopifyFetch),
    });
    const { after } = await runWithUser(adminId, () =>
      service.setInstantUpdates(storeId, true, { publicBaseUrl: "https://saturn.test" }),
    );
    expect(after.errors).toEqual([]);
    expect(after.enabled).toBe(true);
    expect([...after.topics].sort()).toEqual([...CHANGE_TOPICS].sort());
  });

  it("only the administrator checks the store's webhooks, and putting one back is asked for and written down", async () => {
    const storeId = createdStores[0]!;
    const url = `/v1/platform/stores/${storeId}/shopify/webhooks/check`;
    expect((await app.inject({ method: "POST", url, headers: auth(await login(OWNER_EMAIL)), payload: { repair: true } })).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url, payload: {} })).statusCode).toBe(401);
    const token = await login(ADMIN_EMAIL);
    const check = async (payload: object) => (await app.inject({ method: "POST", url, headers: auth(token), payload })).json<{ webhooks: { state: string } }>().webhooks.state;
    expect([await check({}), await check({ repair: "true" }), await check({ repair: true })]).toEqual(["missing", "missing", "whole"]);
    const { rows } = await client.query("select action, actor_id from audit_log where organization_id = $1 and action like 'platform.webhooks%' order by created_at", [storeId]);
    expect(rows).toEqual([...Array(2).fill({ action: "platform.webhooks_checked", actor_id: adminId }), { action: "platform.webhooks_repaired", actor_id: adminId }]);
  });

  it("a refused change of shop leaves the old store with its webhooks and its watch; only disconnecting ends that", async () => {
    const storeId = createdStores[0]!;
    const calls: string[] = [];
    const hooks = {
      ensureOrderWebhook: async (_s: string, shop: string) => { calls.push(`add ${shop}`); return { registered: true, error: null }; },
      removeOrderWebhook: async (_s: string, shop: string) => { calls.push(`remove ${shop}`); },
    };
    const refusing = new ShopifyService(pool, {} as OrderService, fetchImpl);
    refusing.saveConnection = async () => { throw new Error("Shopify refused these credentials."); };
    const service = new PlatformAdminService({
      pool, shopify: refusing, users: new UserAdminService(pool, new FakeHasher(), new FakeClock()), hasher: new FakeHasher(),
      webhooks: hooks as never,
      webhookWatch: { remember: async (_s: string, shop: string) => { calls.push(`watch ${shop}`); }, forget: async () => { calls.push("forget"); }, look: async () => { throw new Error("not asked"); } },
    });
    await expect(runWithUser(adminId, () => service.updateStoreLink(storeId, { shopDomain: `other-${run}.myshopify.com`, clientId: "x", clientSecret: "y" } as never, { publicBaseUrl: "https://saturn.test" }))).rejects.toThrow(/refused/);
    const old = `platform-a-${run}.myshopify.com`;
    expect(calls).toEqual([`remove ${old}`, `watch ${old}`, `add ${old}`]);
  });

  it("lets the store's owner see the link but never change or remove it", async () => {
    const storeId = createdStores[0]!;
    const token = await login(OWNER_EMAIL);

    const read = await app.inject({ method: "GET", url: "/v1/integrations/shopify", headers: auth(token) });
    expect(read.statusCode).toBe(200);
    expect(read.json<{ connection: { shopDomain: string } }>().connection.shopDomain).toBe(
      `platform-a-${run}.myshopify.com`,
    );

    for (const method of ["PUT", "DELETE"] as const) {
      const r = await app.inject({
        method,
        url: "/v1/integrations/shopify",
        headers: auth(token),
        payload: { shopDomain: "hijack.myshopify.com", webhookSecret: "x" },
      });
      expect(r.statusCode).toBe(404);
    }
    const platform = await app.inject({ method: "GET", url: "/v1/platform/stores", headers: auth(token) });
    expect(platform.statusCode).toBe(403);
    const update = await app.inject({
      method: "PUT",
      url: `/v1/platform/stores/${storeId}/shopify`,
      headers: auth(token),
      payload: { shopDomain: "hijack.myshopify.com" },
    });
    expect(update.statusCode).toBe(403);

    // The database refuses it too, even for code that skips the API checks.
    const ownerId = (
      await client.query<{ user_id: string }>(
        `select user_id from memberships where organization_id = $1 and role = 'owner'`,
        [storeId],
      )
    ).rows[0]!.user_id;
    for (const sql of [
      `update shopify_connections set shop_domain = 'hijack.myshopify.com' where organization_id = $1`,
      `update shopify_connections set client_secret = 'stolen' where organization_id = $1`,
      `delete from shopify_connections where organization_id = $1`,
    ]) {
      await expect(
        runWithUser(ownerId, () => withOrg(pool, storeId, (c) => c.query(sql, [storeId]))),
      ).rejects.toThrow(/platform administrator/);
    }
    // Bookkeeping columns stay writable for members (token renewal, tests).
    await runWithUser(ownerId, () =>
      withOrg(pool, storeId, (c) =>
        c.query(`update shopify_connections set last_test_at = now() where organization_id = $1`, [storeId]),
      ),
    );
  });

  it("changes the link with blank secrets kept, and adds, resets and deactivates accounts", async () => {
    const storeId = createdStores[0]!;
    const token = await login(ADMIN_EMAIL);
    const link = await app.inject({
      method: "PUT",
      url: `/v1/platform/stores/${storeId}/shopify`,
      headers: auth(token),
      payload: { shopDomain: `renamed-${run}.myshopify.com`, webhookSecret: "", clientId: "client-id-1", clientSecret: "" },
    });
    expect(link.statusCode).toBe(200);
    expect(link.json<{ store: { connection: { shopDomain: string; hasWebhookSecret: boolean } } }>().store.connection)
      .toMatchObject({ shopDomain: `renamed-${run}.myshopify.com`, hasWebhookSecret: true });

    const added = await app.inject({
      method: "POST",
      url: `/v1/platform/stores/${storeId}/members`,
      headers: auth(token),
      payload: { email: `staff-${run}@saturn.test`, fullName: "Staff", role: "support", password: PASSWORD },
    });
    expect(added.statusCode).toBe(201);
    const memberId = added.json<{ member: { id: string } }>().member.id;

    const reset = await app.inject({
      method: "PUT",
      url: `/v1/platform/stores/${storeId}/members/${memberId}/password`,
      headers: auth(token),
      payload: { password: "another-long-password" },
    });
    expect(reset.statusCode).toBe(204);
    const relogin = await app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { email: `staff-${run}@saturn.test`, password: "another-long-password" },
    });
    expect(relogin.statusCode).toBe(200);

    const off = await app.inject({
      method: "PATCH",
      url: `/v1/platform/stores/${storeId}/members/${memberId}`,
      headers: auth(token),
      payload: { active: false },
    });
    expect(off.statusCode).toBe(200);
    expect(off.json<{ member: { active: boolean } }>().member.active).toBe(false);

    // A business always keeps one active owner.
    const ownerMembership = (
      await client.query<{ id: string }>(
        `select id from memberships where organization_id = $1 and role = 'owner'`,
        [storeId],
      )
    ).rows[0]!.id;
    const lastOwner = await app.inject({
      method: "PATCH",
      url: `/v1/platform/stores/${storeId}/members/${ownerMembership}`,
      headers: auth(token),
      payload: { active: false },
    });
    expect(lastOwner.statusCode).toBe(422);
  });

  it("disconnects the store, refuses it for the owner, and links it again", async () => {
    const storeId = createdStores[0]!;
    const ownerToken = await login(OWNER_EMAIL);
    const denied = await app.inject({
      method: "DELETE",
      url: `/v1/platform/stores/${storeId}/shopify`,
      headers: auth(ownerToken),
    });
    expect(denied.statusCode).toBe(403);

    const token = await login(ADMIN_EMAIL);
    const off = await app.inject({ method: "DELETE", url: `/v1/platform/stores/${storeId}/shopify`, headers: auth(token) });
    expect(off.statusCode).toBe(200);
    expect(off.json<{ store: { connection: unknown } }>().store.connection).toBeNull();
    const audited = await client.query(
      `select 1 from audit_log where organization_id = $1 and action = 'platform.store_link_removed'`,
      [storeId],
    );
    expect(audited.rowCount).toBe(1);

    const again = await app.inject({ method: "DELETE", url: `/v1/platform/stores/${storeId}/shopify`, headers: auth(token) });
    expect(again.statusCode).toBe(409);

    const relink = await app.inject({
      method: "PUT",
      url: `/v1/platform/stores/${storeId}/shopify`,
      headers: auth(token),
      payload: storeBody("a").shopify,
    });
    expect(relink.statusCode).toBe(200);
    expect(relink.json<{ store: { connection: { shopDomain: string } | null } }>().store.connection?.shopDomain)
      .toBe(`platform-a-${run}.myshopify.com`);
  });

  it("keeps nothing when Shopify refuses the credentials", async () => {
    const token = await login(ADMIN_EMAIL);
    refuse = true;
    try {
      const r = await app.inject({ method: "POST", url: "/v1/platform/stores", headers: auth(token), payload: storeBody("b") });
      expect(r.statusCode).toBeGreaterThanOrEqual(400);
      expect(r.statusCode).toBeLessThan(500);
    } finally {
      refuse = false;
    }
    const leftovers = await client.query(
      `select 1 from organizations where name = $1
       union all select 1 from users where email = $2`,
      [`Platform Test ${run} b`, `owner-b-${run}@saturn.test`],
    );
    expect(leftovers.rowCount).toBe(0);
  });

  it("refuses an email that already has an account", async () => {
    const token = await login(ADMIN_EMAIL);
    const body = storeBody("c");
    body.owner.email = OWNER_EMAIL;
    const r = await app.inject({ method: "POST", url: "/v1/platform/stores", headers: auth(token), payload: body });
    expect(r.statusCode).toBe(409);
    const leftovers = await client.query(`select 1 from organizations where name = $1`, [body.businessName]);
    expect(leftovers.rowCount).toBe(0);
  });
});
