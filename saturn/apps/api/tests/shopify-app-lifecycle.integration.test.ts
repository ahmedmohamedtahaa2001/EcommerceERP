import { createHmac, randomUUID } from "node:crypto";

import type { FastifyInstance } from "fastify";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { PgVariantStore } from "../src/contexts/catalog/catalog/pg-store";
import { AdminTokenManager } from "../src/contexts/integration/integrations/shopify/admin-token";
import { ShopifyAppLifecycle, UNINSTALLED_EDIT_NOTE } from "../src/contexts/integration/integrations/shopify/app-lifecycle";
import { ShopifyService } from "../src/contexts/integration/integrations/shopify/service";
import { SyncService } from "../src/contexts/integration/sync/sync-service";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { PgOrderEventStore } from "../src/contexts/sales/orders/pg-order-event-store";
import { PgOrderStore } from "../src/contexts/sales/orders/pg-store";
import { OrderService } from "../src/contexts/sales/orders/service";
import { FakeAuditWriter } from "./fakes";
import { businessCurrencyReader } from "../src/contexts/platform/company/business-currency";

/**
 * `app/uninstalled` against Postgres: the link goes off, tokens are dropped,
 * business data stays, duplicates and late deliveries change nothing, a
 * re-link brings it back, and another business is never touched.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";

const A = "00000000-0000-4000-8000-00000000d601";
const B = "00000000-0000-4000-8000-00000000d602";
const SHOP_A = "uninstall-a.myshopify.com";
const SHOP_B = "uninstall-b.myshopify.com";
const SECRET_A = "app-secret-a";
const SECRET_B = "app-secret-b";

const sign = (body: string, secret: string) => createHmac("sha256", secret).update(body, "utf8").digest("base64");

/** Shopify's client-credentials grant, faked: optionally held until `release`. */
function fakeGrant() {
  let release: (() => void) | null = null;
  let hold = false;
  const fetchImpl = (async (url: string | URL) => {
    if (hold) await new Promise<void>((resolve) => (release = resolve));
    // The link check after the grant reads the shop's name and currency.
    const body = String(url).includes("/graphql.json")
      ? { data: { shop: { name: "Shop A", currencyCode: "EGP" } } }
      : { access_token: "shpat_new_token", scope: "read_products", expires_in: 86399 };
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return {
    fetchImpl,
    holdNext: () => (hold = true),
    release: () => {
      hold = false;
      release?.();
    },
  };
}

describe.skipIf(!runDbTests)("Shopify app uninstall and reinstall against Postgres", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const service = new ShopifyService(
    pool,
    new OrderService({
      store: new PgOrderStore(pool),
      variants: new PgVariantStore(pool),
      businessCurrency: businessCurrencyReader(pool),
      events: new PgOrderEventStore(pool),
    }),
  );
  const lifecycle = new ShopifyAppLifecycle(pool);
  const sync = new SyncService({ pool } as unknown as ConstructorParameters<typeof SyncService>[0]);
  let app: FastifyInstance;
  let productA: string;

  async function cleanup() {
    for (const t of [A, B]) {
      for (const table of ["shopify_pending_writes", "shopify_connections", "products"]) {
        await client.query(`delete from ${table} where organization_id = $1`, [t]);
      }
    }
  }

  async function link(tenant: string, shop: string, secret: string) {
    await client.query(
      `insert into shopify_connections
         (organization_id, shop_domain, webhook_secret, active, auth_type, client_id, client_secret,
          token, token_expires_at, linked_at, products_full_at)
       values ($1, $2, '', true, 'dev_dashboard', 'client-id', $3, 'shpat_cached', now() + interval '1 hour',
               '2026-12-01T00:00:00Z', now())`,
      [tenant, shop, secret],
    );
  }

  async function connection(tenant: string) {
    const r = await client.query<{
      active: boolean;
      uninstalled_at: Date | null;
      linked_at: Date | null;
      token: string | null;
      client_secret: string | null;
      products_full_at: Date | null;
    }>(
      `select active, uninstalled_at, linked_at, token, client_secret, products_full_at
         from shopify_connections where organization_id = $1`,
      [tenant],
    );
    return r.rows[0]!;
  }

  function uninstallWebhook(tenant: string, shop: string, secret: string, triggeredAt = new Date().toISOString(), deliveryId: string = randomUUID()) {
    const body = JSON.stringify({ id: 1, domain: shop });
    return app.inject({
      method: "POST",
      url: `/v1/webhooks/shopify/${tenant}/app`,
      headers: {
        "content-type": "application/json",
        "x-shopify-topic": "app/uninstalled",
        "x-shopify-hmac-sha256": sign(body, secret),
        "x-shopify-shop-domain": shop,
        "x-shopify-triggered-at": triggeredAt,
        "x-shopify-webhook-id": deliveryId,
      },
      payload: body,
    });
  }

  beforeAll(async () => {
    await client.connect();
    await cleanup();
    for (const [id, slug] of [[A, "uninstall-a"], [B, "uninstall-b"]] as const) {
      await client.query("delete from organizations where id = $1", [id]);
      await client.query("insert into organizations (id, slug, name) values ($1, $2, $2)", [id, slug]);
    }
    app = buildApp({ logger: false, shopify: service, audit: new FakeAuditWriter(), shopifyLifecycle: lifecycle });
  });

  beforeEach(async () => {
    await cleanup();
    await link(A, SHOP_A, SECRET_A);
    await link(B, SHOP_B, SECRET_B);
    productA = randomUUID();
    await client.query(
      `insert into products (id, organization_id, kind, name_ar, name_en) values ($1, $2, 'simple', 'قميص', 'Shirt')`,
      [productA, A],
    );
    // One edit waiting to go to Shopify, one already sent.
    await client.query(
      `insert into shopify_pending_writes (organization_id, kind, entity_id, status) values ($1, 'product', $2, 'pending')`,
      [A, productA],
    );
    await client.query(
      `insert into shopify_pending_writes (organization_id, kind, entity_id, status, done_at)
       values ($1, 'cost', $2, 'succeeded', now())`,
      [A, randomUUID()],
    );
  });

  afterAll(async () => {
    await app.close();
    await cleanup();
    await client.query("delete from organizations where id in ($1, $2)", [A, B]);
    await client.end();
    await pool.end();
  });

  it("switches the link off, drops the tokens, holds waiting edits and keeps every record", async () => {
    const res = await uninstallWebhook(A, SHOP_A, SECRET_A);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, decision: "uninstall" });

    const c = await connection(A);
    expect(c.active).toBe(false);
    expect(c.uninstalled_at).not.toBeNull();
    expect(c.token).toBeNull();
    // The app secret stays (sealed or not): it verifies later duplicates and re-links.
    expect(c.client_secret).not.toBeNull();

    // Business data is untouched.
    expect((await client.query(`select 1 from products where id = $1`, [productA])).rowCount).toBe(1);
    const writes = await client.query<{ kind: string; status: string; last_error: string | null; done_at: Date | null }>(
      `select kind, status, last_error, done_at from shopify_pending_writes where organization_id = $1 order by kind`,
      [A],
    );
    expect(writes.rows).toEqual([
      expect.objectContaining({ kind: "cost", status: "succeeded" }),
      // Still open (protects the local edit from being overwritten by a pull), not sent.
      expect.objectContaining({ kind: "product", status: "failed", last_error: UNINSTALLED_EDIT_NOTE, done_at: null }),
    ]);

    // Nothing syncs it any more, and no Shopify token can be had.
    expect((await sync.connections(A)).shopify).toBe(false);
    expect(await sync.syncableTenants()).not.toContain(A);
    await expect(new AdminTokenManager(pool).getAccessToken(A)).rejects.toThrow();
    // New edits are not queued for a store that is not linked.
    await client.query(`select queue_shopify_write($1, 'customer', $2, null, null)`, [A, randomUUID()]);
    expect((await client.query(`select 1 from shopify_pending_writes where organization_id = $1 and kind = 'customer'`, [A])).rowCount).toBe(0);
    // Order and change webhooks are refused from now on.
    const order = JSON.stringify({ id: 9 });
    const orders = await app.inject({
      method: "POST",
      url: `/v1/webhooks/shopify/${A}/orders`,
      headers: { "content-type": "application/json", "x-shopify-topic": "orders/create", "x-shopify-hmac-sha256": sign(order, SECRET_A), "x-shopify-shop-domain": SHOP_A },
      payload: order,
    });
    expect(orders.statusCode).toBe(404);
  });

  it("answers duplicates with 200 and changes nothing, even two at once", async () => {
    const [first, second] = await Promise.all([
      uninstallWebhook(A, SHOP_A, SECRET_A, "2026-12-19T10:00:00Z", "d-1"),
      uninstallWebhook(A, SHOP_A, SECRET_A, "2026-12-19T10:00:00Z", "d-1"),
    ]);
    expect([first.statusCode, second.statusCode]).toEqual([200, 200]);
    expect([first.json().decision, second.json().decision].sort()).toEqual(["already-uninstalled", "uninstall"]);
    const after = await connection(A);
    const third = await uninstallWebhook(A, SHOP_A, SECRET_A, "2026-12-19T10:05:00Z", "d-2");
    expect(third.json()).toEqual({ ok: true, decision: "already-uninstalled" });
    expect((await connection(A)).uninstalled_at).toEqual(after.uninstalled_at);
  });

  it("refuses a forged uninstall and one signed for another business", async () => {
    expect((await uninstallWebhook(A, SHOP_A, "wrong-secret")).statusCode).toBe(401);
    // B's own valid signature, sent to A's address.
    expect((await uninstallWebhook(A, SHOP_B, SECRET_B)).statusCode).toBe(401);
    expect((await connection(A)).active).toBe(true);
  });

  it("an uninstall of one business never touches another", async () => {
    await uninstallWebhook(A, SHOP_A, SECRET_A);
    const b = await connection(B);
    expect(b.active).toBe(true);
    expect(b.uninstalled_at).toBeNull();
    expect(b.token).not.toBeNull();
    expect((await sync.connections(B)).shopify).toBe(true);
    expect(await sync.syncableTenants()).toContain(B);
  });

  it("a token renewal in flight during the uninstall cannot write a token back", async () => {
    await client.query(`update shopify_connections set token = null, token_expires_at = null where organization_id = $1`, [A]);
    const grant = fakeGrant();
    grant.holdNext();
    const renewal = new AdminTokenManager(pool, grant.fetchImpl).getAccessToken(A);
    await new Promise((resolve) => setTimeout(resolve, 100)); // the lookup has read the active link
    expect((await uninstallWebhook(A, SHOP_A, SECRET_A)).json().decision).toBe("uninstall");
    grant.release();
    await renewal;
    expect((await connection(A)).token).toBeNull();
  });

  it("re-linking (Shopify accepts the credentials) reactivates it once, without duplicating records", async () => {
    await uninstallWebhook(A, SHOP_A, SECRET_A, "2026-12-19T10:00:00Z");
    const grant = fakeGrant();
    const saved = await service.saveConnection(
      A,
      { shopDomain: SHOP_A, adminAuth: { authType: "dev_dashboard", clientId: "client-id" } },
      grant.fetchImpl,
    );
    expect(saved).toMatchObject({ active: true, uninstalledAt: null });
    const c = await connection(A);
    expect(c.token).not.toBeNull();
    expect(c.linked_at!.getTime()).toBeGreaterThan(new Date("2026-12-19T10:00:00Z").getTime());
    // One complete product listing next, to archive products deleted meanwhile.
    expect(c.products_full_at).toBeNull();
    expect((await sync.connections(A)).shopify).toBe(true);
    expect((await client.query(`select 1 from shopify_connections where organization_id = $1`, [A])).rowCount).toBe(1);
    expect((await client.query(`select 1 from products where organization_id = $1`, [A])).rowCount).toBe(1);

    // A late copy of the old uninstall does not switch the new install off.
    const late = await uninstallWebhook(A, SHOP_A, SECRET_A, "2026-12-19T10:00:00Z", "late-copy");
    expect(late.json()).toEqual({ ok: true, decision: "stale" });
    expect((await connection(A)).active).toBe(true);

    // A real uninstall after the re-link still works.
    const again = await uninstallWebhook(A, SHOP_A, SECRET_A, new Date(Date.now() + 1000).toISOString());
    expect(again.json().decision).toBe("uninstall");
  });

  it("a re-link Shopify refuses leaves the store uninstalled", async () => {
    await uninstallWebhook(A, SHOP_A, SECRET_A);
    const refused = (async () => new Response(JSON.stringify({ error: "invalid_client" }), { status: 400 })) as unknown as typeof fetch;
    await expect(
      service.saveConnection(A, { shopDomain: SHOP_A, adminAuth: { authType: "dev_dashboard", clientId: "client-id" } }, refused),
    ).rejects.toThrow();
    const c = await connection(A);
    expect(c.active).toBe(false);
    expect(c.uninstalled_at).not.toBeNull();
  });

  it("members cannot clear the uninstall themselves (only the service context)", async () => {
    await uninstallWebhook(A, SHOP_A, SECRET_A);
    // The guard trigger rejects lifecycle columns for a signed-in member.
    const member = randomUUID();
    await expect(
      client.query(
        `begin;
         select set_config('request.jwt.claims', json_build_object('sub', $1::text)::text, true);
         update shopify_connections set uninstalled_at = null, linked_at = now() where organization_id = $2;
         commit;`.replace(/\$1/g, `'${member}'`).replace(/\$2/g, `'${A}'`),
      ),
    ).rejects.toThrow(/platform administrator/);
    await client.query("rollback").catch(() => undefined);
  });
});
