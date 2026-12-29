import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AdminTokenManager } from "../src/contexts/integration/integrations/shopify/admin-token";
import { ShopifyProductSync } from "../src/contexts/integration/integrations/shopify/product-sync";

const databaseUrl =
  process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const tenantId = "00000000-0000-4000-8000-00000000c801";

const PRODUCT = {
  id: "gid://shopify/Product/801",
  title: "Pull Tee",
  descriptionHtml: "<p>Soft</p>",
  vendor: "SATURN",
  productType: "Shirts",
  tags: [],
  status: "ACTIVE",
  updatedAt: "2026-12-01T09:00:00Z",
  media: { nodes: [] },
  variants: {
    pageInfo: { hasNextPage: false, endCursor: null },
    nodes: [
      {
        id: "gid://shopify/ProductVariant/8011",
        sku: "PULL-TEE-1",
        barcode: null,
        price: "250.00",
        inventoryItem: { id: "gid://shopify/InventoryItem/8011" },
        selectedOptions: [{ name: "Title", value: "Default Title" }],
      },
    ],
  },
};

/** Answers the product listing; records the search filter of each call. */
function fakeShopify(listing: () => unknown[]) {
  const filters: Array<string | null> = [];
  const impl = (async (_url: string | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { variables: { q?: string | null } };
    filters.push(body.variables.q ?? null);
    return new Response(
      JSON.stringify({
        data: {
          shop: { currencyCode: "EGP" },
          products: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: listing() },
        },
      }),
      { status: 200 },
    );
  }) as typeof fetch;
  return { impl, filters };
}

describe.skipIf(!runDbTests)("Shopify product pull: incremental with daily full listing (DB)", () => {
  let client: Client;
  let pool: Pool;
  const tokens = { getAccessToken: async () => "shpat_test" } as unknown as AdminTokenManager;

  async function cleanup() {
    await client.query("delete from shopify_variant_links where organization_id = $1", [tenantId]);
    await client.query("delete from shopify_product_links where organization_id = $1", [tenantId]);
    await client.query("delete from shopify_product_syncs where organization_id = $1", [tenantId]);
    await client.query("delete from variants where organization_id = $1", [tenantId]);
    await client.query("delete from products where organization_id = $1", [tenantId]);
    await client.query("delete from shopify_connections where organization_id = $1", [tenantId]);
    await client.query("delete from organizations where id = $1", [tenantId]);
  }

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl });
    await client.connect();
    pool = new Pool({ connectionString: databaseUrl });
    await cleanup();
    await client.query(
      "insert into organizations (id, slug, name) values ($1, 'pull-a', 'Pull Tenant')",
      [tenantId],
    );
    await client.query(
      `insert into shopify_connections (organization_id, shop_domain, webhook_secret, auth_type)
       values ($1, 'pull.myshopify.com', 'shpss_x', 'legacy_token')`,
      [tenantId],
    );
  });

  afterAll(async () => {
    await cleanup();
    await client.end();
    await pool.end();
  });

  async function marks() {
    const r = await client.query<{ products_pulled_at: Date | null; products_full_at: Date | null }>(
      "select products_pulled_at, products_full_at from shopify_connections where organization_id = $1",
      [tenantId],
    );
    return r.rows[0]!;
  }

  it("lists everything first, then only changes, without archiving unlisted products", async () => {
    let listing: unknown[] = [PRODUCT];
    const shopify = fakeShopify(() => listing);
    const sync = new ShopifyProductSync(pool, tokens, shopify.impl);

    const first = await sync.runFullSync(tenantId);
    expect(first.status).toBe("success");
    expect(first.createdProducts).toBe(1);
    expect(shopify.filters).toEqual([null]);
    const afterFirst = await marks();
    expect(afterFirst.products_full_at).not.toBeNull();
    expect(afterFirst.products_pulled_at).toEqual(afterFirst.products_full_at);

    // Nothing changed in Shopify since: the incremental listing is empty.
    listing = [];
    const second = await sync.runFullSync(tenantId);
    expect(second.status).toBe("success");
    expect(second.fetched).toBe(0);
    expect(second.archived).toBe(0);
    expect(shopify.filters[1]).toMatch(/^updated_at:>='/);
    const afterSecond = await marks();
    expect(afterSecond.products_pulled_at!.getTime()).toBeGreaterThan(
      afterFirst.products_pulled_at!.getTime(),
    );
    expect(afterSecond.products_full_at).toEqual(afterFirst.products_full_at);
    const status = await client.query<{ status: string }>(
      "select status from products where organization_id = $1",
      [tenantId],
    );
    expect(status.rows.map((r) => r.status)).toEqual(["active"]);

    // A forced full listing that no longer includes it archives it.
    const third = await sync.runFullSync(tenantId, { full: true });
    expect(third.status).toBe("success");
    expect(shopify.filters[2]).toBeNull();
    expect(third.archived).toBe(1);
  });
});
