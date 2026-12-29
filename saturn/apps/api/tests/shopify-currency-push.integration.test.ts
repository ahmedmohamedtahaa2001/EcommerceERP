import { randomUUID } from "node:crypto";

import { Client, Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { AdminTokenManager } from "../src/contexts/integration/integrations/shopify/admin-token";
import { ShopifyCostSync } from "../src/contexts/integration/integrations/shopify/cost-sync";
import { MoneyPushBlockedError } from "../src/contexts/integration/integrations/shopify/currency-guard";
import { ShopifyPendingWrites } from "../src/contexts/integration/integrations/shopify/pending-writes";
import { ShopifyProductSync } from "../src/contexts/integration/integrations/shopify/product-sync";
import type { FinanceService } from "../src/contexts/finance/finance/service";

const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const tenantId = "00000000-0000-4000-8000-00000000c9e1";
const SHOP = "currency.myshopify.com";

/** The linked product as Shopify has it, at another price than SATURN's. */
const PRODUCT_901 = {
  id: "gid://shopify/Product/901", title: "Linen shirt", descriptionHtml: "", vendor: "", productType: "", tags: [], status: "ACTIVE",
  updatedAt: "2026-12-01T00:00:00Z",
  media: { nodes: [] },
  variantsCount: { count: 1, precision: "EXACT" },
  variants: {
    pageInfo: { hasNextPage: false, endCursor: null },
    nodes: [{
      id: "gid://shopify/ProductVariant/901", sku: "CUR-1", barcode: null, price: "250.00", compareAtPrice: null,
      inventoryItem: { id: "gid://shopify/InventoryItem/901" }, selectedOptions: [{ name: "Title", value: "Default Title" }],
    }],
  },
};

/** A fake Shopify that records every call; a productSet or a cost update is a price sent. */
function fakeShopify() {
  const queries: string[] = [];
  /** Whole bodies of the changes sent. */
  const sent: string[] = [];
  const impl = (async (_url: string | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { query: string };
    queries.push(body.query);
    if (/^\s*mutation/.test(body.query)) sent.push(String(init?.body));
    const json = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });
    if (body.query.includes("productSet(")) {
      return json({
        productSet: {
          product: { id: "gid://shopify/Product/901", updatedAt: "2026-12-21T12:00:00Z", variants: { nodes: [] } },
          userErrors: [],
        },
      });
    }
    if (body.query.includes("inventoryItemUpdate")) return json({ inventoryItemUpdate: { userErrors: [] } });
    if (/query syncProductNode/.test(body.query)) return json({ shop: { currencyCode: "USD" }, product: PRODUCT_901 });
    const op = /mutation (sync\w+)/.exec(body.query)?.[1];
    if (op) return json({ [op]: { product: { id: PRODUCT_901.id, updatedAt: PRODUCT_901.updatedAt }, userErrors: [] } });
    throw new Error(`Unexpected Shopify call: ${body.query.slice(0, 80)}`);
  }) as typeof fetch;
  // Any change counts: product saves use several mutations, not only productSet.
  const sentPrice = () => sent.length > 0;
  return { impl, queries, sent, sentPrice };
}

describe.skipIf(!runDbTests)("No price in another currency reaches Shopify (DB)", () => {
  let client: Client;
  let pool: Pool;
  const tokens = { getAccessToken: async () => "shpat_test" } as unknown as AdminTokenManager;
  const ids = { product: randomUUID(), variant: randomUUID() };

  async function cleanup() {
    for (const table of [
      "shopify_pending_writes",
      "variant_costs",
      "shopify_variant_links",
      "shopify_product_links",
      "shopify_product_syncs",
      "variants",
      "products",
      "shopify_connections",
    ]) {
      await client.query(`delete from ${table} where organization_id = $1`, [tenantId]);
    }
    await client.query("delete from organizations where id = $1", [tenantId]);
  }

  async function setCurrencies(business: string, shop: string | null, variant: string) {
    await client.query("update organizations set default_currency = $2 where id = $1", [tenantId, business]);
    await client.query("update shopify_connections set shop_currency = $2 where organization_id = $1", [tenantId, shop]);
    await client.query("update variants set currency = $2 where id = $1", [ids.variant, variant]);
  }

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl });
    await client.connect();
    pool = new Pool({ connectionString: databaseUrl });
    await cleanup();
    await client.query("insert into organizations (id, slug, name) values ($1, 'currency-a', 'Currency Tenant')", [tenantId]);
    await client.query(
      `insert into shopify_connections (organization_id, shop_domain, webhook_secret, auth_type, active)
       values ($1, $2, 'shpss_x', 'legacy_token', true)`,
      [tenantId, SHOP],
    );
    await client.query(
      `insert into products (id, organization_id, name_ar, name_en, status) values ($1, $2, 'قميص', 'Linen shirt', 'active')`,
      [ids.product, tenantId],
    );
    await client.query(
      `insert into variants (id, organization_id, product_id, sku, price_minor, currency) values ($1, $2, $3, 'CUR-1', 27500, 'EGP')`,
      [ids.variant, tenantId, ids.product],
    );
    await client.query(
      `insert into shopify_product_links (organization_id, product_id, shopify_product_id, synced_at)
       values ($1, $2, 'gid://shopify/Product/901', now() - interval '1 day')`,
      [tenantId, ids.product],
    );
    await client.query(
      `insert into shopify_variant_links (organization_id, variant_id, shopify_variant_id, inventory_item_id, synced_at)
       values ($1, $2, 'gid://shopify/ProductVariant/901', 'gid://shopify/InventoryItem/901', now() - interval '1 day')`,
      [tenantId, ids.variant],
    );
  });

  beforeEach(async () => {
    await client.query("delete from shopify_pending_writes where organization_id = $1", [tenantId]);
    await client.query("delete from variant_costs where organization_id = $1", [tenantId]);
  });

  afterAll(async () => {
    await cleanup();
    await client.end();
    await pool.end();
  });

  it("refuses an EGP price for a USD store: E£275 is never sent as $275", async () => {
    await setCurrencies("USD", "USD", "EGP");
    const shopify = fakeShopify();
    const report = await new ShopifyProductSync(pool, tokens, shopify.impl).pushProduct(tenantId, ids.product);
    expect(shopify.sentPrice()).toBe(false);
    // Not even read first: the pre-push merge would write USD amounts into an EGP variant.
    expect(shopify.queries).toHaveLength(0);
    const problem = report?.problems.find((p) => p.code === "push-currency-mismatch");
    expect(problem?.detail).toContain("EGP");
    expect(problem?.detail).toContain("Edit the price in SATURN");
    const variant = await client.query("select price_minor, currency from variants where id = $1", [ids.variant]);
    expect(variant.rows[0]).toEqual({ price_minor: 27500, currency: "EGP" });
  });

  it("sends nothing while the store's currency has never been read", async () => {
    await setCurrencies("USD", null, "USD");
    const shopify = fakeShopify();
    const report = await new ShopifyProductSync(pool, tokens, shopify.impl).pushProduct(tenantId, ids.product);
    expect(shopify.sentPrice()).toBe(false);
    expect(report?.problems.map((p) => p.code)).toContain("push-currency-unknown");
  });

  it("sends nothing after the store's currency changed in Shopify, until the link is saved again", async () => {
    await setCurrencies("EGP", "USD", "EGP");
    const shopify = fakeShopify();
    const report = await new ShopifyProductSync(pool, tokens, shopify.impl).pushProduct(tenantId, ids.product);
    expect(shopify.sentPrice()).toBe(false);
    expect(report?.problems.map((p) => p.code)).toContain("push-store-currency-changed");
  });

  it("a queued product edit refused for currency is skipped with the reason, not retried", async () => {
    await setCurrencies("USD", "USD", "EGP");
    await client.query("insert into shopify_pending_writes (organization_id, kind, entity_id) values ($1, 'product', $2)", [
      tenantId,
      ids.product,
    ]);
    const shopify = fakeShopify();
    const products = new ShopifyProductSync(pool, tokens, shopify.impl);
    const writes = new ShopifyPendingWrites(pool, tokens, { products }, shopify.impl);
    const report = await writes.run(tenantId, SHOP);
    expect(report).toMatchObject({ sent: 0, skipped: 1, failed: 0 });
    const row = await client.query("select status, last_error from shopify_pending_writes where organization_id = $1", [tenantId]);
    expect(row.rows[0].status).toBe("skipped");
    expect(row.rows[0].last_error).toContain("Edit the price in SATURN");
    expect(shopify.sentPrice()).toBe(false);
  });

  it.each([
    ["not read yet", null],
    ["changed in Shopify", "EGP"],
  ] as const)("an edit made while the store currency is %s waits, and is sent once it agrees", async (_why, shop) => {
    // Both sides last agreed on 250.00; a person then set 275.00 in SATURN.
    const edited = async () => {
      await client.query("update variants set price_minor = 27500 where id = $1", [ids.variant]);
      await client.query("update shopify_variant_links set synced_price_minor = 25000, prices_synced_at = now() - interval '1 day' where organization_id = $1", [tenantId]);
    };
    await setCurrencies("USD", shop, "USD");
    await edited();
    await client.query("insert into shopify_pending_writes (organization_id, kind, entity_id) values ($1, 'product', $2)", [tenantId, ids.product]);
    const shopify = fakeShopify();
    const writes = new ShopifyPendingWrites(pool, tokens, { products: new ShopifyProductSync(pool, tokens, shopify.impl) }, shopify.impl);
    for (let i = 0; i < 7; i++) expect(await writes.run(tenantId, SHOP)).toMatchObject({ sent: 0, skipped: 1, failed: 0 });
    const row = async () => (await client.query("select status, attempts, done_at from shopify_pending_writes where organization_id = $1", [tenantId])).rows[0];
    expect(await row()).toMatchObject({ status: "pending", attempts: 0, done_at: null });
    expect(shopify.sentPrice()).toBe(false);
    await setCurrencies("USD", "USD", "USD");
    await writes.run(tenantId, SHOP);
    expect(shopify.sent.some((body) => body.includes('"275.00"'))).toBe(true);
    await edited();
  });

  it("refuses a cost in another currency; a queued cost edit is skipped with the reason", async () => {
    await setCurrencies("USD", "USD", "USD");
    await client.query(
      "insert into variant_costs (organization_id, variant_id, unit_cost_minor, currency) values ($1, $2, 9000, 'EGP')",
      [tenantId, ids.variant],
    );
    const shopify = fakeShopify();
    const costs = new ShopifyCostSync(pool, tokens, {} as FinanceService, shopify.impl);
    await expect(costs.pushOne(tenantId, SHOP, ids.variant)).rejects.toBeInstanceOf(MoneyPushBlockedError);
    await client.query("insert into shopify_pending_writes (organization_id, kind, entity_id) values ($1, 'cost', $2)", [
      tenantId,
      ids.variant,
    ]);
    const report = await new ShopifyPendingWrites(pool, tokens, { costs }, shopify.impl).run(tenantId, SHOP);
    expect(report).toMatchObject({ sent: 0, skipped: 1, failed: 0 });
    expect(shopify.sentPrice()).toBe(false);
  });

  it("sends once the price is in the store's currency", async () => {
    await setCurrencies("USD", "USD", "USD");
    await client.query(
      "insert into variant_costs (organization_id, variant_id, unit_cost_minor, currency) values ($1, $2, 9000, 'USD')",
      [tenantId, ids.variant],
    );
    // Both sides last agreed on 250.00; a person then set 275.00 in SATURN.
    await client.query(
      "update shopify_variant_links set synced_price_minor = 25000, prices_synced_at = now() - interval '1 day' where organization_id = $1",
      [tenantId],
    );
    const shopify = fakeShopify();
    const report = await new ShopifyProductSync(pool, tokens, shopify.impl).pushProduct(tenantId, ids.product);
    expect(report?.problems.filter((p) => p.code.startsWith("push-currency"))).toEqual([]);
    expect(shopify.sent.some((body) => body.includes('"275.00"')), JSON.stringify(report?.problems)).toBe(true);
    const costs = new ShopifyCostSync(pool, tokens, {} as FinanceService, shopify.impl);
    expect(await costs.pushOne(tenantId, SHOP, ids.variant)).toBe(true);
    expect(shopify.queries.some((q) => q.includes("inventoryItemUpdate"))).toBe(true);
  });
});
