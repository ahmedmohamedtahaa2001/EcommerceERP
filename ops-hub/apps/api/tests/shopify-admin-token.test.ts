import { randomUUID } from "node:crypto";

import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { OrderService } from "../src/orders/service";
import {
  LEGACY_TOKEN_PATTERN,
  ShopifyAdminAuthError,
} from "../src/integrations/shopify/admin-auth";
import { AdminTokenManager } from "../src/integrations/shopify/admin-token";
import {
  ShopifyService,
  ShopifySettingsError,
} from "../src/integrations/shopify/service";

const databaseUrl =
  process.env.DATABASE_URL ??
  "postgres://ops_hub:ops_hub@localhost:5432/ops_hub";
const runDbTests = process.env.RUN_DB_TESTS === "1";

const tenantId = "00000000-0000-4000-8000-00000000c601";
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
    body: { data: { shop: { name: "Admin Store" } } },
  };
  const refused = {
    status: 400,
    body: { error: "invalid_client", error_description: "Bad secret." },
  };

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl });
    pool = new Pool({ connectionString: databaseUrl });
    await client.connect();
    await client.query("delete from tenants where id = $1", [tenantId]);
    await client.query(
      "insert into tenants (id, slug, name) values ($1, $2, $2)",
      [tenantId, "shopify-admin-test"],
    );
    const orders = {} as OrderService; // admin-auth paths never touch orders
    service = new ShopifyService(pool, orders);
  });

  afterAll(async () => {
    await client.query("delete from shopify_connections where tenant_id = $1", [
      tenantId,
    ]);
    await client.query("delete from tenants where id = $1", [tenantId]);
    await client.end();
    await pool.end();
  });

  async function seedWebhookOnlyConnection() {
    await client.query("delete from shopify_connections where tenant_id = $1", [
      tenantId,
    ]);
    await client.query(
      `insert into shopify_connections (tenant_id, shop_domain, webhook_secret)
       values ($1, $2, 'shpss_x')`,
      [tenantId, SHOP],
    );
  }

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
      "select auth_type from shopify_connections where tenant_id = $1",
      [tenantId],
    );
    expect(row.rows[0]!.auth_type).toBeNull();
  });

  it("verifies and saves dev dashboard credentials, then never returns secrets", async () => {
    await seedWebhookOnlyConnection();
    const { impl, calls } = fetchSequence([goodGrant]);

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

    expect(calls).toHaveLength(1);
    expect(saved.authType).toBe("dev_dashboard");
    expect(saved.hasClientCredentials).toBe(true);
    expect(saved.hasAdminToken).toBe(false);
    expect(saved.scopes).toBe("read_orders read_products");
    expect(saved.lastTestAt).not.toBeNull();
    expect(saved.lastTestError).toBeNull();
    // No secret, token or client id ever appears in the view.
    const json = JSON.stringify(saved);
    expect(json).not.toContain("good");
    expect(json).not.toContain("at_new");
    expect(json).not.toContain("cid");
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
    const { impl, calls } = fetchSequence([goodGrant, goodGrant, goodProbe]);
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
      "select last_test_error from shopify_connections where tenant_id = $1",
      [tenantId],
    );
    expect(row.rows[0]!.last_test_error).toBeNull();
  });

  it("testConnection records the failure on a broken link", async () => {
    await seedWebhookOnlyConnection();
    await client.query(
      `update shopify_connections set auth_type = 'legacy_token', admin_token = $2
       where tenant_id = $1`,
      [tenantId, `shpat_${"dead".repeat(8)}`],
    );
    const { impl } = fetchSequence([{ status: 401, body: { errors: "x" } }]);

    await expect(service.testConnection(tenantId, impl)).rejects.toBeInstanceOf(
      ShopifyAdminAuthError,
    );
    const row = await client.query(
      "select last_test_at, last_test_error from shopify_connections where tenant_id = $1",
      [tenantId],
    );
    expect(row.rows[0]!.last_test_at).not.toBeNull();
    expect(row.rows[0]!.last_test_error).toBeTruthy();
  });
});

describe.skipIf(!runDbTests)("AdminTokenManager (DB)", () => {
  const tenant = `00000000-0000-4000-8000-${randomUUID().slice(-12)}`;
  let client: Client;
  let pool: Pool;

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl });
    pool = new Pool({ connectionString: databaseUrl });
    await client.connect();
    await client.query("delete from tenants where id = $1", [tenant]);
    await client.query(
      "insert into tenants (id, slug, name) values ($1, $2, $2)",
      [tenant, "shopify-token-mgr"],
    );
  });

  afterAll(async () => {
    await client.query("delete from shopify_connections where tenant_id = $1", [
      tenant,
    ]);
    await client.query("delete from tenants where id = $1", [tenant]);
    await client.end();
    await pool.end();
  });

  async function seed(fields: Record<string, unknown>) {
    await client.query("delete from shopify_connections where tenant_id = $1", [
      tenant,
    ]);
    const keys = [
      "tenant_id",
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
      "select token, token_scopes, token_expires_at from shopify_connections where tenant_id = $1",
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
