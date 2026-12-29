import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { PgProductStore, PgVariantStore } from "../src/contexts/catalog/catalog/pg-store";
import { CatalogService } from "../src/contexts/catalog/catalog/service";
import type { AdminTokenManager } from "../src/contexts/integration/integrations/shopify/admin-token";
import { ShopifyPendingWrites } from "../src/contexts/integration/integrations/shopify/pending-writes";
import { ShopifyProductSync } from "../src/contexts/integration/integrations/shopify/product-sync";
import { ShopifyService } from "../src/contexts/integration/integrations/shopify/service";
import { PgAuditWriter } from "../src/contexts/platform/audit/pg";
import { PgUserDirectory } from "../src/contexts/platform/auth/pg-directory";
import { AuthService } from "../src/contexts/platform/auth/service";
import type { OrderService } from "../src/contexts/sales/orders/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { FakeClock, FakeHasher, FakeSessions, SESSION_TTL_SECONDS } from "./fakes";
import { FakeShopify, manyVariants } from "./helpers/fake-shopify-products";

/** What a signed-in person sees when they save a product, through the real routes. */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-00000000c9a2";

describe.skipIf(!runDbTests)("saving a product through the API (DB)", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const shopify = new FakeShopify();
  const tokens = { getAccessToken: async () => "shpat_test" } as unknown as AdminTokenManager;
  const sync = new ShopifyProductSync(pool, tokens, shopify.fetch);
  const pendingWrites = new ShopifyPendingWrites(pool, tokens, { products: sync }, shopify.fetch);
  const userId = randomUUID();
  const email = `save-${userId}@saturn.test`;
  const soon: string[] = [];
  let app: ReturnType<typeof buildApp>;
  let headers: Record<string, string>;
  let productId = "";

  async function cleanup() {
    for (const table of ["shopify_pending_writes", "shopify_variant_links", "shopify_product_links", "shopify_product_syncs", "variants", "products", "shopify_connections"]) {
      await client.query(`delete from ${table} where organization_id = $1`, [ORG]);
    }
    await client.query("delete from users where id = $1", [userId]);
    await client.query("delete from organizations where id = $1", [ORG]);
  }

  beforeAll(async () => {
    await client.connect();
    await cleanup();
    const hasher = new FakeHasher();
    const clock = new FakeClock();
    await client.query("insert into organizations (id, slug, name) values ($1, 'save-routes', 'save-routes')", [ORG]);
    await client.query("insert into users (id, email, password_hash, full_name) values ($1, $2, $3, 'Manager')", [userId, email, await hasher.hash("a-long-test-password")]);
    // A manager may edit products but not the integration's edit queue.
    await client.query("insert into memberships (organization_id, user_id, role) values ($1, $2, 'manager')", [ORG, userId]);
    await client.query(
      `insert into shopify_connections (organization_id, shop_domain, webhook_secret, active, auth_type, shop_currency)
       values ($1, 'save-routes.myshopify.com', 'shpss_x', true, 'legacy_token', 'EGP')`,
      [ORG],
    );
    app = buildApp({
      logger: false,
      audit: new PgAuditWriter(pool),
      catalog: new CatalogService({ products: new PgProductStore(pool), variants: new PgVariantStore(pool), businessCurrency: async () => "EGP", clock: { now: () => new Date() } }),
      shopify: new ShopifyService(pool, {} as OrderService, shopify.fetch),
      productSync: sync,
      pendingWrites,
      sync: { scheduler: { requestSoon: (org: string) => soon.push(org) } } as never,
      auth: new AuthService({
        users: new PgUserDirectory(pool),
        passwords: hasher,
        sessions: new FakeSessions(clock),
        limiter: { blockedFor: async () => 0, recordFailure: async () => {}, reset: async () => {} },
        clock,
        sessionTtlSeconds: SESSION_TTL_SECONDS,
      }),
    });
    const login = await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email, password: "a-long-test-password" } });
    headers = { authorization: `Bearer ${login.json<{ token: string }>().token}` };

    shopify.add("1", manyVariants(105));
    await sync.runFullSync(ORG);
    productId = (await client.query<{ id: string }>("select id from products where organization_id = $1", [ORG])).rows[0]!.id;
  });

  afterAll(async () => {
    await cleanup();
    await client.end();
    await pool.end();
    await app.close();
  });

  const inStore = () => [...shopify.products.values()][0]!;
  const save = (payload: object) => app.inject({ method: "PATCH", url: `/v1/products/${productId}`, headers, payload });
  const pendingEdit = async () =>
    (await app.inject({ method: "GET", url: `/v1/integrations/shopify/products/${productId}/pending-edit`, headers })).json<{ edit: { status: string; code: string; reason: string } | null }>().edit;

  it("a save Shopify accepts leaves nothing waiting and keeps all 105 variants", async () => {
    expect((await save({ tags: ["one"] })).statusCode).toBe(200);
    expect(await pendingEdit()).toBeNull();
    expect(inStore().tags).toEqual(["one"]);
    expect(inStore().variants).toHaveLength(105);
  });

  it("deleting one variant removes exactly that one from the store", async () => {
    const v = await client.query<{ id: string }>("select id from variants where organization_id = $1 and sku = 'SKU-0103'", [ORG]);
    const r = await app.inject({ method: "DELETE", url: `/v1/variants/${v.rows[0]!.id}`, headers });
    expect(r.statusCode).toBe(204);
    expect(await pendingEdit()).toBeNull();
    expect(inStore().variants).toHaveLength(104);
    expect(inStore().variants.some((x) => x.sku === "SKU-0103")).toBe(false);
  });

  it("a save Shopify refuses is kept with its reason, and 'Send again' sends it", async () => {
    shopify.rejectWith = "Vendor is not allowed";
    expect((await save({ tags: ["two"] })).statusCode).toBe(200);
    expect(await pendingEdit()).toMatchObject({ status: "pending", code: "push-rejected", reason: "Shopify refused the product: Vendor is not allowed" });
    const push = () => app.inject({ method: "POST", url: `/v1/integrations/shopify/products/${productId}/push`, headers });
    expect((await push()).json()).toMatchObject({ status: "failed" });
    expect(await pendingEdit()).not.toBeNull();

    shopify.rejectWith = null;
    expect((await push()).json()).toMatchObject({ status: "success", pushed: 1 });
    expect(await pendingEdit()).toBeNull();
    expect(inStore().tags).toEqual(["two"]);
  });

  it("a save blocked by a variant SATURN lacks asks for a sync soon, which then sends it", async () => {
    shopify.edit(inStore(), (p) => p.variants.push(...manyVariants(1, "LATE")));
    await save({ tags: ["three"] });
    expect(await pendingEdit()).toMatchObject({ code: "variants-missing-in-saturn" });
    expect(inStore().tags).toEqual(["two"]);
    expect(soon).toEqual([ORG]);
    await pendingWrites.run(ORG, "save-routes.myshopify.com");
    expect(await pendingEdit()).toBeNull();
    expect(inStore().tags).toEqual(["three"]);
    expect(inStore().variants).toHaveLength(105);
  });

  it("a server that stops right after saving loses nothing: the edit is already on record", async () => {
    const send = sync.pushOrQueue.bind(sync);
    sync.pushOrQueue = () => Promise.reject(new Error("the process stopped here"));
    expect((await save({ tags: ["four"] })).statusCode).toBe(200);
    sync.pushOrQueue = send;
    expect(await pendingEdit()).toMatchObject({ status: "pending" });
    // Shopify's copy changes before the edit goes: the pull leaves SATURN's save alone.
    shopify.edit(inStore(), (p) => (p.title = "Renamed"));
    await sync.runFullSync(ORG);
    expect((await client.query("select tags from products where id = $1", [productId])).rows).toEqual([{ tags: ["four"] }]);
    await client.query("update shopify_pending_writes set next_attempt_at = null where organization_id = $1", [ORG]);
    await pendingWrites.run(ORG, "save-routes.myshopify.com");
    expect(inStore().tags).toEqual(["four"]);
  });

  it("a save SATURN itself refuses leaves no edit waiting", async () => {
    expect((await save({ status: "nonsense" })).statusCode).toBeGreaterThanOrEqual(400);
    expect(await pendingEdit()).toBeNull();
  });

  it("removing an image in SATURN removes that image from the store, and not the video", async () => {
    const image = (n: number) => ({ id: `gid://shopify/MediaImage/${n}`, url: `https://cdn.example/${n}.jpg` });
    const video = { id: "gid://shopify/Video/1", url: null };
    shopify.edit(inStore(), (p) => p.media.push(image(1), video, image(2)));
    await sync.runFullSync(ORG, { full: true });
    expect((await save({ images: [image(1).url] })).statusCode).toBe(200);
    expect(await pendingEdit()).toBeNull();
    expect(inStore().media).toEqual([image(1), video]);
  });

  it("the waiting edit is private to the business and needs a real product id", async () => {
    expect((await app.inject({ method: "GET", url: `/v1/integrations/shopify/products/${productId}/pending-edit` })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/v1/integrations/shopify/products/nope/pending-edit", headers })).statusCode).toBe(404);
  });
});
