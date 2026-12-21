import { OperixPool } from "../src/infrastructure/supabase/pool";
import { randomUUID } from "node:crypto";

import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { AuthService } from "../src/contexts/platform/auth/service";
import {
  LEGACY_TOKEN_PATTERN,
  ShopifyAdminAuthError,
} from "../src/contexts/integration/integrations/shopify/admin-auth";
import { AdminTokenManager } from "../src/contexts/integration/integrations/shopify/admin-token";
import {
  ShopifyService,
  ShopifySettingsError,
} from "../src/contexts/integration/integrations/shopify/service";
import { OrderService } from "../src/contexts/sales/orders/service";
import {
  FakeAuditWriter,
  FakeClock,
  FakeDirectory,
  FakeHasher,
  FakeSessions,
  SESSION_TTL_SECONDS,
  ownerUser,
  viewerUser,
  TENANT_A,
} from "./fakes";
import { addTestMember } from "./helpers/act-as";

const databaseUrl =
  process.env.DATABASE_URL ??
  "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";

const tenantId = "00000000-0000-4000-8000-00000000c701";
const SHOP = "admin-store.myshopify.com";

interface FetchCall {
  url: string;
  init: RequestInit;
}

function fetchSequence(responses: Array<{ status: number; body: unknown }>) {
  const calls: FetchCall[] = [];
  let i = 0;
  const impl = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = responses[Math.min(i, responses.length - 1)]!;
    i += 1;
    return new Response(JSON.stringify(next.body), { status: next.status });
  }) as typeof fetch;
  return { impl, calls };
}

describe("Shopify Admin token manager", () => {
  it("treats a token with the wrong shape as invalid without any network call", () => {
    expect(LEGACY_TOKEN_PATTERN.test("not-a-token")).toBe(false);
  });
});

describe.skipIf(!runDbTests)("Shopify Admin API connection (DB)", () => {
  let client: Client;
  let pool: Pool;
  let service: ShopifyService;

  const goodGrant = {
    status: 200,
    body: {
      access_token: "at_new",
      scope: "read_orders read_products",
      expires_in: 86399,
    },
  };
  const goodProbe = {
    status: 200,
    body: { data: { shop: { name: "Admin Store", currencyCode: "USD" } } },
  };
  const refused = {
    status: 400,
    body: { error: "invalid_client", error_description: "Bad secret." },
  };

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl });
    pool = new OperixPool({ connectionString: databaseUrl });
    await client.connect();
    await client.query("delete from organizations where id = $1", [tenantId]);
    await client.query(
      "insert into organizations (id, slug, name) values ($1, $2, $2)",
      [tenantId, "shopify-admin-test"],
    );
    const orders = {} as OrderService; // admin-auth paths never touch orders
    service = new ShopifyService(pool, orders);
  });

  afterAll(async () => {
    await client.query("delete from shopify_connections where organization_id = $1", [
      tenantId,
    ]);
    await client.query("delete from organizations where id = $1", [tenantId]);
    await client.end();
    await pool.end();
  });

  async function seedWebhookOnlyConnection() {
    await client.query("delete from shopify_connections where organization_id = $1", [
      tenantId,
    ]);
    await client.query(
      `insert into shopify_connections (organization_id, shop_domain, webhook_secret)
       values ($1, $2, 'shpss_x')`,
      [tenantId, SHOP],
    );
  }

  it("a fresh app link needs no webhook secret, a fresh legacy-token link still does", async () => {
    // An app link (client ID + secret): SATURN registers the webhooks itself
    // and Shopify signs them with the app's client secret (52bcb229a2).
    await client.query("delete from shopify_connections where organization_id = $1", [
      tenantId,
    ]);
    const app = fetchSequence([goodGrant, goodProbe]);
    const saved = await service.saveConnection(
      tenantId,
      {
        shopDomain: SHOP,
        adminAuth: { authType: "dev_dashboard", clientId: "cid", clientSecret: "good" },
      },
      app.impl,
    );
    expect(saved).toMatchObject({ active: true, authType: "dev_dashboard", uninstalledAt: null });
    const linked = await client.query<{ linked_at: Date | null }>(
      "select linked_at from shopify_connections where organization_id = $1",
      [tenantId],
    );
    expect(linked.rows[0]!.linked_at).not.toBeNull();

    // A legacy token cannot register webhooks: the secret receives orders.
    await client.query("delete from shopify_connections where organization_id = $1", [
      tenantId,
    ]);
    const legacy = fetchSequence([goodProbe]);
    await expect(
      service.saveConnection(
        tenantId,
        {
          shopDomain: SHOP,
          adminAuth: { authType: "legacy_token", legacyToken: `shpat_${"a1b2".repeat(8)}` },
        },
        legacy.impl,
      ),
    ).rejects.toBeInstanceOf(ShopifySettingsError);
    const row = await client.query(
      "select count(*)::int as n from shopify_connections where organization_id = $1",
      [tenantId],
    );
    expect(row.rows[0]!.n).toBe(0);
  });

  it("refuses dev dashboard credentials Shopify rejects and saves nothing", async () => {
    await seedWebhookOnlyConnection();
    const { impl, calls } = fetchSequence([refused]);

    await expect(
      service.saveConnection(
        tenantId,
        {
          shopDomain: SHOP,
          adminAuth: {
            authType: "dev_dashboard",
            clientId: "cid",
            clientSecret: "bad",
          },
        },
        impl,
      ),
    ).rejects.toBeInstanceOf(ShopifySettingsError);

    expect(calls.map((c) => c.url)).toEqual([
      `https://${SHOP}/admin/oauth/access_token`,
    ]);
    const row = await client.query(
      "select auth_type from shopify_connections where organization_id = $1",
      [tenantId],
    );
    expect(row.rows[0]!.auth_type).toBeNull();
  });

  it("verifies and saves dev dashboard credentials, then never returns secrets", async () => {
    await seedWebhookOnlyConnection();
    await client.query("update organizations set default_currency = 'EGP' where id = $1", [tenantId]);
    const { impl, calls } = fetchSequence([goodGrant, goodProbe]);

    const saved = await service.saveConnection(
      tenantId,
      {
        shopDomain: SHOP,
        adminAuth: {
          authType: "dev_dashboard",
          clientId: "cid",
          clientSecret: "good",
        },
      },
      impl,
    );

    // The grant, then the shop check (name and currency).
    expect(calls).toHaveLength(2);
    expect(String(calls[1]!.init.body)).toContain("currencyCode");
    expect(saved.authType).toBe("dev_dashboard");
    // Saving the link makes the business currency the store's, and says so.
    expect(saved.shopCurrency).toBe("USD");
    expect(saved.businessCurrencyChange).toMatchObject({ from: "EGP", to: "USD" });
    const org = await client.query<{ default_currency: string }>(
      "select default_currency from organizations where id = $1",
      [tenantId],
    );
    expect(org.rows[0]!.default_currency).toBe("USD");
    expect(saved.hasClientCredentials).toBe(true);
    expect(saved.hasAdminToken).toBe(false);
    expect(saved.scopes).toBe("read_orders read_products");
    expect(saved.lastTestAt).not.toBeNull();
    expect(saved.lastTestError).toBeNull();
    // No secret or token ever appears in the view. The client ID is not a
    // secret: the console shows it so people can see which app is linked.
    const json = JSON.stringify(saved);
    expect(json).not.toContain("good");
    expect(json).not.toContain("at_new");
    expect(saved.clientId).toBe("cid");
  });

  it("rejects a badly shaped legacy token locally, before any request", async () => {
    await seedWebhookOnlyConnection();
    const { impl, calls } = fetchSequence([]);

    await expect(
      service.saveConnection(
        tenantId,
        {
          shopDomain: SHOP,
          adminAuth: { authType: "legacy_token", legacyToken: "nope" },
        },
        impl,
      ),
    ).rejects.toBeInstanceOf(ShopifySettingsError);
    expect(calls).toHaveLength(0);
  });

  it("verifies a legacy token against Shopify and saves it", async () => {
    await seedWebhookOnlyConnection();
    const { impl, calls } = fetchSequence([goodProbe]);

    const saved = await service.saveConnection(
      tenantId,
      {
        shopDomain: SHOP,
        adminAuth: {
          authType: "legacy_token",
          legacyToken: `shpat_${"a1b2".repeat(8)}`,
        },
      },
      impl,
    );

    expect(calls[0]!.init.headers).toMatchObject({
      "X-Shopify-Access-Token": `shpat_${"a1b2".repeat(8)}`,
    });
    expect(saved.authType).toBe("legacy_token");
    expect(saved.hasAdminToken).toBe(true);
    expect(saved.hasClientCredentials).toBe(false);
  });

  it("reports a webhook-only connection as not admin-configured", async () => {
    await seedWebhookOnlyConnection();
    const view = await service.getConnection(tenantId);
    expect(view?.authType).toBeNull();
    expect(view?.hasClientCredentials).toBe(false);
    expect(view?.hasAdminToken).toBe(false);
    expect(view?.scopes).toBeNull();
  });

  it("testConnection re-checks a saved dev dashboard link and updates the test fields", async () => {
    await seedWebhookOnlyConnection();
    const { impl, calls } = fetchSequence([goodGrant, goodProbe, goodGrant, goodProbe]);
    await service.saveConnection(
      tenantId,
      {
        shopDomain: SHOP,
        adminAuth: {
          authType: "dev_dashboard",
          clientId: "cid",
          clientSecret: "good",
        },
      },
      impl,
    );
    const grantCalls = calls.length;

    const result = await service.testConnection(tenantId, impl);

    expect(result).toEqual({
      ok: true,
      shopName: "Admin Store",
      scopes: "read_orders read_products",
    });
    expect(calls.length).toBeGreaterThan(grantCalls);
    const row = await client.query(
      "select last_test_error from shopify_connections where organization_id = $1",
      [tenantId],
    );
    expect(row.rows[0]!.last_test_error).toBeNull();
  });

  it("testConnection records the failure on a broken link", async () => {
    await seedWebhookOnlyConnection();
    await client.query(
      `update shopify_connections set auth_type = 'legacy_token', admin_token = $2
       where organization_id = $1`,
      [tenantId, `shpat_${"dead".repeat(8)}`],
    );
    const { impl } = fetchSequence([{ status: 401, body: { errors: "x" } }]);

    await expect(service.testConnection(tenantId, impl)).rejects.toBeInstanceOf(
      ShopifyAdminAuthError,
    );
    const row = await client.query(
      "select last_test_at, last_test_error from shopify_connections where organization_id = $1",
      [tenantId],
    );
    expect(row.rows[0]!.last_test_at).not.toBeNull();
    expect(row.rows[0]!.last_test_error).toBeTruthy();
  });
});

describe.skipIf(!runDbTests)("Shopify Admin API routes", () => {
  let client: Client;
  let pool: Pool;
  let app: Awaited<ReturnType<typeof buildApp>>;
  const audit = new FakeAuditWriter();
  const fetchCalls: Array<{ url: string; init: RequestInit }> = [];
  /** Flipped by the failure test: Shopify refuses every credential request. */
  let refuseCredentials = false;

  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    fetchCalls.push({ url: String(url), init: init ?? {} });
    if (refuseCredentials) {
      return new Response(
        JSON.stringify({
          error: "invalid_client",
          error_description: "Client secret was incorrect.",
        }),
        { status: 400 },
      );
    }
    if (String(url).includes("/graphql.json")) {
      return new Response(
        JSON.stringify({ data: { shop: { name: "Admin Store" } } }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({
        access_token: "at_route",
        scope: "read_orders",
        expires_in: 86399,
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  async function login(user: typeof ownerUser | typeof viewerUser) {
    const response = await app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { email: user.email, password: "correct-horse" },
    });
    return response.json<{ token: string }>().token;
  }

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl });
    pool = new OperixPool({ connectionString: databaseUrl });
    await client.connect();
    await client.query("delete from organizations where id = $1", [TENANT_A]);
    await client.query(
      "insert into organizations (id, slug, name) values ($1, $2, $2)",
      [TENANT_A, "admin-routes"],
    );
    await client.query(
      `insert into shopify_connections
         (organization_id, shop_domain, webhook_secret, auth_type, client_id, client_secret)
       values ($1, $2, 'shpss_x', 'dev_dashboard', 'cid', 'cs')`,
      [TENANT_A, SHOP],
    );
    // The fake directory signs these two in; the database needs their real
    // memberships, since RLS checks the signed-in user's membership.
    await addTestMember(client, TENANT_A, "owner", ownerUser.id);
    await addTestMember(client, TENANT_A, "viewer", viewerUser.id);
    const clock = new FakeClock();
    const service = new ShopifyService(pool, {} as OrderService, fetchImpl);
    app = buildApp({
      logger: false,
      shopify: service,
      audit,
      auth: new AuthService({
        users: new FakeDirectory([ownerUser, viewerUser]),
        passwords: new FakeHasher(),
        sessions: new FakeSessions(clock),
        limiter: {
          blockedFor: async () => 0,
          recordFailure: async () => {},
          reset: async () => {},
        },
        clock,
        sessionTtlSeconds: SESSION_TTL_SECONDS,
      }),
    });
  });

  afterAll(async () => {
    await client.query("delete from shopify_connections where organization_id = $1", [
      TENANT_A,
    ]);
    await client.query("delete from organizations where id = $1", [TENANT_A]);
    await client.end();
    await pool.end();
    await app.close();
  });

  it("lets a viewer read the connection but not test it", async () => {
    const viewer = await login(viewerUser);
    const forbidden = await app.inject({
      method: "POST",
      url: "/v1/integrations/shopify/test-connection",
      headers: { authorization: `Bearer ${viewer}` },
    });
    expect(forbidden.statusCode).toBe(403);

    const ok = await app.inject({
      method: "GET",
      url: "/v1/integrations/shopify",
      headers: { authorization: `Bearer ${viewer}` },
    });
    expect(ok.statusCode).toBe(200);
    const body = ok.json<{ connection: Record<string, unknown> }>();
    expect(body.connection!.authType).toBe("dev_dashboard");
    expect(body.connection!.hasClientCredentials).toBe(true);
    // No credential, token or client id ever reaches the response.
    expect(JSON.stringify(body)).not.toContain("cs");
    expect(JSON.stringify(body)).not.toContain("at_route");
  });

  it("tests the connection and writes an audit entry", async () => {
    const owner = await login(ownerUser);
    const response = await app.inject({
      method: "POST",
      url: "/v1/integrations/shopify/test-connection",
      headers: { authorization: `Bearer ${owner}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      ok: true,
      shopName: "Admin Store",
      scopes: "read_orders",
    });
    expect(
      audit.entries.some((e) => e.action === "shopify.admin_connection_tested"),
    ).toBe(true);
  });

  it("maps a refused connection to a problem detail and records the failure", async () => {
    refuseCredentials = true;
    const owner = await login(ownerUser);
    const response = await app.inject({
      method: "POST",
      url: "/v1/integrations/shopify/test-connection",
      headers: { authorization: `Bearer ${owner}` },
    });
    expect(response.statusCode).toBe(422);
    const problem = response.json<{
      title: string;
      status: number;
      detail: string;
    }>();
    expect(problem.status).toBe(422);
    expect(problem.detail).toContain("Shopify refused these credentials");
    const row = await client.query(
      "select last_test_at, last_test_error from shopify_connections where organization_id = $1",
      [TENANT_A],
    );
    expect(row.rows[0]!.last_test_at).not.toBeNull();
    expect(row.rows[0]!.last_test_error).toContain(
      "Shopify refused these credentials",
    );
  });
});

describe.skipIf(!runDbTests)("AdminTokenManager (DB)", () => {
  const tenant = `00000000-0000-4000-8000-${randomUUID().slice(-12)}`;
  let client: Client;
  let pool: Pool;

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl });
    pool = new OperixPool({ connectionString: databaseUrl });
    await client.connect();
    await client.query("delete from organizations where id = $1", [tenant]);
    await client.query(
      "insert into organizations (id, slug, name) values ($1, $2, $2)",
      [tenant, "shopify-token-mgr"],
    );
  });

  afterAll(async () => {
    await client.query("delete from shopify_connections where organization_id = $1", [
      tenant,
    ]);
    await client.query("delete from organizations where id = $1", [tenant]);
    await client.end();
    await pool.end();
  });

  async function seed(fields: Record<string, unknown>) {
    await client.query("delete from shopify_connections where organization_id = $1", [
      tenant,
    ]);
    const keys = [
      "organization_id",
      "shop_domain",
      "webhook_secret",
      ...Object.keys(fields),
    ];
    const values = [
      tenant,
      "token-manager.myshopify.com",
      "shpss_x",
      ...Object.values(fields),
    ];
    const placeholders = keys.map((_, i) => `$${i + 1}`).join(", ");
    await client.query(
      `insert into shopify_connections (${keys.join(", ")}) values (${placeholders})`,
      values,
    );
  }

  it("returns the stored token for a legacy link without any request", async () => {
    const legacy = `shpat_${"a1b2".repeat(8)}`;
    await seed({ auth_type: "legacy_token", admin_token: legacy });
    const { impl, calls } = fetchSequence([]);
    const manager = new AdminTokenManager(pool, impl);

    const token = await manager.getAccessToken(tenant, new Date());

    expect(token).toBe(legacy);
    expect(calls).toHaveLength(0);
  });

  it("serves a fresh cached token without requesting a new one", async () => {
    await seed({
      auth_type: "dev_dashboard",
      client_id: "cid",
      client_secret: "cs",
      token: "at_cached",
      token_expires_at: new Date(Date.now() + 3600_000),
      token_scopes: "read_orders",
    });
    const { impl, calls } = fetchSequence([]);
    const manager = new AdminTokenManager(pool, impl);

    const token = await manager.getAccessToken(tenant, new Date());

    expect(token).toBe("at_cached");
    expect(calls).toHaveLength(0);
  });

  it("requests, persists and reuses a new token when the cached one is about to expire", async () => {
    await seed({
      auth_type: "dev_dashboard",
      client_id: "cid",
      client_secret: "cs",
      token: "at_old",
      token_expires_at: new Date(Date.now() + 30_000), // inside the 60s buffer
      token_scopes: "read_orders",
    });
    const { impl, calls } = fetchSequence([
      {
        status: 200,
        body: {
          access_token: "at_fresh",
          scope: "read_orders",
          expires_in: 86399,
        },
      },
    ]);
    const manager = new AdminTokenManager(pool, impl);

    const first = await manager.getAccessToken(tenant, new Date());
    expect(first).toBe("at_fresh");
    expect(calls).toHaveLength(1);

    const second = await manager.getAccessToken(tenant, new Date());
    expect(second).toBe("at_fresh");
    expect(calls).toHaveLength(1); // persisted; no second grant

    const row = await client.query(
      "select token, token_scopes, token_expires_at from shopify_connections where organization_id = $1",
      [tenant],
    );
    expect(row.rows[0]!.token).toBe("at_fresh");
    expect(row.rows[0]!.token_scopes).toBe("read_orders");
  });

  it("throws when the Admin API is not configured", async () => {
    await seed({});
    const { impl } = fetchSequence([]);
    const manager = new AdminTokenManager(pool, impl);

    await expect(
      manager.getAccessToken(tenant, new Date()),
    ).rejects.toBeInstanceOf(ShopifyAdminAuthError);
  });
});

describe("Shopify Admin token manager: concurrent callers", () => {
  it("shares one lookup between concurrent callers for a business", async () => {
    let lookups = 0;
    const pool = {
      connect: async () => ({
        query: async (text: string) => {
          if (text.includes("shopify_connections")) {
            lookups += 1;
            await new Promise((r) => setTimeout(r, 10));
            return {
              rows: [{
                shop_domain: "x.myshopify.com", auth_type: "legacy_token", client_id: null,
                client_secret: null, admin_token: "shpat_x", token: null, token_expires_at: null,
              }],
            };
          }
          return { rows: [] };
        },
        release: () => undefined,
      }),
    } as unknown as Pool;
    const manager = new AdminTokenManager(pool, (async () => new Response("{}")) as typeof fetch);
    const tenant = "00000000-0000-4000-8000-00000000c702";
    const [a, b] = await Promise.all([manager.getAccessToken(tenant), manager.getAccessToken(tenant)]);
    expect([a, b]).toEqual(["shpat_x", "shpat_x"]);
    expect(lookups).toBe(1);
    await manager.getAccessToken(tenant);
    expect(lookups).toBe(2); // not cached once settled
  });
});
