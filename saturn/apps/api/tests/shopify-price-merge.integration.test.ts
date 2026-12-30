import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AdminTokenManager } from "../src/contexts/integration/integrations/shopify/admin-token";
import { ShopifyProductSync } from "../src/contexts/integration/integrations/shopify/product-sync";

const databaseUrl =
  process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const tenantId = "00000000-0000-4000-8000-00000000c802";

interface Variant {
  id: string;
  sku: string;
  price: string;
  compareAtPrice: string | null;
}

function productNode(updatedAt: string, variants: Variant[], tags: string[] = []) {
  return {
    id: "gid://shopify/Product/802",
    title: "Merge Tee",
    descriptionHtml: "",
    vendor: "SATURN",
    productType: "Shirts",
    tags,
    status: "ACTIVE",
    updatedAt,
    media: { nodes: [] },
    variants: {
      pageInfo: { hasNextPage: false, endCursor: null },
      nodes: variants.map((v) => ({
        id: v.id,
        sku: v.sku,
        barcode: null,
        price: v.price,
        compareAtPrice: v.compareAtPrice,
        inventoryItem: { id: v.id.replace("ProductVariant", "InventoryItem") },
        selectedOptions: [{ name: "Size", value: v.sku.endsWith("S") ? "S" : "M" }],
      })),
    },
  };
}

type SentVariant = { id: string; price?: string; compareAtPrice?: string | null };

/** A fake Shopify: the product as it is now in Shopify, and the variant changes it received. */
function fakeShopify(current: () => ReturnType<typeof productNode>) {
  const sent: SentVariant[] = [];
  let writes = 0;
  const impl = (async (_url: string | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, unknown> };
    const json = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });
    if (/^\s*mutation/.test(body.query)) {
      writes += 1;
      if (body.query.includes("productVariantsBulkUpdate(")) sent.push(...(body.variables.variants as SentVariant[]));
      return json({ change: { product: { id: current().id, updatedAt: "2026-12-20T12:00:00Z" }, userErrors: [] } });
    }
    if (body.query.includes("products(")) {
      return json({
        shop: { currencyCode: "EGP" },
        products: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [current()] },
      });
    }
    return json({ product: current() });
  }) as typeof fetch;
  return { impl, sent, writes: () => writes };
}

describe.skipIf(!runDbTests)("Shopify prices merge field by field (DB)", () => {
  let client: Client;
  let pool: Pool;
  const tokens = { getAccessToken: async () => "shpat_test" } as unknown as AdminTokenManager;

  async function cleanup() {
    for (const table of [
      "shopify_pending_writes",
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

  async function saturnPrices() {
    const r = await client.query<{ sku: string; price_minor: number; compare_at_price_minor: number | null }>(
      "select sku, price_minor, compare_at_price_minor from variants where organization_id = $1 order by sku",
      [tenantId],
    );
    return Object.fromEntries(r.rows.map((row) => [row.sku, [row.price_minor, row.compare_at_price_minor]]));
  }

  async function productId(): Promise<string> {
    const r = await client.query<{ id: string }>("select id from products where organization_id = $1", [tenantId]);
    return r.rows[0]!.id;
  }

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl });
    await client.connect();
    pool = new Pool({ connectionString: databaseUrl });
    await cleanup();
    await client.query("insert into organizations (id, slug, name) values ($1, 'merge-a', 'Merge Tenant')", [tenantId]);
    await client.query(
      `insert into shopify_connections (organization_id, shop_domain, webhook_secret, auth_type)
       values ($1, 'merge.myshopify.com', 'shpss_x', 'legacy_token')`,
      [tenantId],
    );
  });

  afterAll(async () => {
    await cleanup();
    await client.end();
    await pool.end();
  });

  it("imports exact prices (decimals, compare-at, several variants) and records them as the agreed baseline", async () => {
    const shopify = fakeShopify(() =>
      productNode("2026-12-01T09:00:00Z", [
        { id: "gid://shopify/ProductVariant/8021", sku: "MERGE-S", price: "199.99", compareAtPrice: "250.00" },
        { id: "gid://shopify/ProductVariant/8022", sku: "MERGE-M", price: "210", compareAtPrice: null },
      ]),
    );
    const sync = new ShopifyProductSync(pool, tokens, shopify.impl);
    const report = await sync.runFullSync(tenantId);
    expect(report.status).toBe("success");
    expect(await saturnPrices()).toEqual({ "MERGE-M": [21000, null], "MERGE-S": [19999, 25000] });
    const baseline = await client.query(
      `select synced_price_minor, synced_compare_at_minor, prices_synced_at is not null as known
         from shopify_variant_links where organization_id = $1 order by shopify_variant_id`,
      [tenantId],
    );
    expect(baseline.rows).toEqual([
      { synced_price_minor: 19999, synced_compare_at_minor: 25000, known: true },
      { synced_price_minor: 21000, synced_compare_at_minor: null, known: true },
    ]);
  });

  it("a queued SATURN edit keeps a price changed in Shopify meanwhile (pull, then send)", async () => {
    const id = await productId();
    // A person changes a tag and one compare-at price in SATURN; the send fails and is queued.
    await client.query("update products set tags = '[\"summer\"]'::jsonb, updated_at = now() where id = $1", [id]);
    await client.query(
      "update variants set compare_at_price_minor = 26000, updated_at = now() where organization_id = $1 and sku = 'MERGE-S'",
      [tenantId],
    );
    await client.query(
      "insert into shopify_pending_writes (organization_id, kind, entity_id) values ($1, 'product', $2)",
      [tenantId, id],
    );
    // Meanwhile Shopify's price of both variants changes.
    let now = productNode("2026-12-02T09:00:00Z", [
      { id: "gid://shopify/ProductVariant/8021", sku: "MERGE-S", price: "205.00", compareAtPrice: "250.00" },
      { id: "gid://shopify/ProductVariant/8022", sku: "MERGE-M", price: "220.00", compareAtPrice: null },
    ]);
    const shopify = fakeShopify(() => now);
    const sync = new ShopifyProductSync(pool, tokens, shopify.impl);

    // The pull keeps the person's edit (it waits) but takes Shopify's prices.
    await sync.runFullSync(tenantId, { full: true });
    expect(await saturnPrices()).toEqual({ "MERGE-M": [22000, null], "MERGE-S": [20500, 26000] });
    // The change history knows which side each value came from.
    const history = await client.query(
      "select sku, field, old_value, new_value, source from catalog_changes where organization_id = $1 and field like '%price_minor' order by id", [tenantId]);
    expect(history.rows).toHaveLength(3);
    expect(history.rows).toEqual(expect.arrayContaining([
      { sku: "MERGE-S", field: "compare_at_price_minor", old_value: "25000", new_value: "26000", source: "program" },
      { sku: "MERGE-S", field: "price_minor", old_value: "19999", new_value: "20500", source: "shopify" },
      { sku: "MERGE-M", field: "price_minor", old_value: "21000", new_value: "22000", source: "shopify" },
    ]));

    // Shopify changes MERGE-M again before the queued edit is sent: the send
    // reads it first, so it doesn't overwrite it with SATURN's older value.
    now = productNode("2026-12-03T09:00:00Z", [
      { id: "gid://shopify/ProductVariant/8021", sku: "MERGE-S", price: "205.00", compareAtPrice: "250.00" },
      { id: "gid://shopify/ProductVariant/8022", sku: "MERGE-M", price: "230.00", compareAtPrice: null },
    ]);
    const pushed = await sync.pushProduct(tenantId, id);
    expect(pushed?.status).toBe("success");
    // MERGE-M's newer price is Shopify's own, so nothing about it is sent; only the person's change is.
    expect(shopify.sent).toEqual([{ id: "gid://shopify/ProductVariant/8021", compareAtPrice: "260.00" }]);
    // Both sides now agree: SATURN shows what was sent, and that is the new baseline.
    expect(await saturnPrices()).toEqual({ "MERGE-M": [23000, null], "MERGE-S": [20500, 26000] });
    const baseline = await client.query(
      "select synced_price_minor, synced_compare_at_minor from shopify_variant_links where organization_id = $1 order by shopify_variant_id",
      [tenantId],
    );
    expect(baseline.rows).toEqual([
      { synced_price_minor: 20500, synced_compare_at_minor: 26000 },
      { synced_price_minor: 23000, synced_compare_at_minor: null },
    ]);
  });

  it("a person's own price edit in SATURN is sent, not replaced by Shopify's older one", async () => {
    const id = await productId();
    await client.query(
      "update variants set price_minor = 19900, updated_at = now() where organization_id = $1 and sku = 'MERGE-M'",
      [tenantId],
    );
    const shopify = fakeShopify(() =>
      productNode("2026-12-03T09:00:00Z", [
        { id: "gid://shopify/ProductVariant/8021", sku: "MERGE-S", price: "205.00", compareAtPrice: "260.00" },
        { id: "gid://shopify/ProductVariant/8022", sku: "MERGE-M", price: "230.00", compareAtPrice: null },
      ]),
    );
    const sync = new ShopifyProductSync(pool, tokens, shopify.impl);
    await sync.pushProduct(tenantId, id);
    expect(shopify.sent).toEqual([{ id: "gid://shopify/ProductVariant/8022", price: "199.00" }]);
  });

  it("a variant without a price is never sent as 0.00", async () => {
    const id = await productId();
    await client.query("update variants set price_minor = null where organization_id = $1 and sku = 'MERGE-M'", [tenantId]);
    // Its baseline is unknown too, so the merge cannot fill it in from Shopify.
    await client.query("update shopify_variant_links set prices_synced_at = null where organization_id = $1", [tenantId]);
    const shopify = fakeShopify(() =>
      productNode("2026-12-03T09:00:00Z", [
        { id: "gid://shopify/ProductVariant/8021", sku: "MERGE-S", price: "205.00", compareAtPrice: "260.00" },
        { id: "gid://shopify/ProductVariant/8022", sku: "MERGE-M", price: "230.00", compareAtPrice: null },
      ]),
    );
    const sync = new ShopifyProductSync(pool, tokens, shopify.impl);
    const report = await sync.pushProduct(tenantId, id);
    expect(shopify.writes()).toBe(0);
    expect(report?.problems.map((p) => p.code)).toContain("push-no-price");
  });
});
