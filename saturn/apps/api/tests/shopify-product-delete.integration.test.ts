import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { AdminTokenManager } from "../src/contexts/integration/integrations/shopify/admin-token";
import { ShopifyProductSync } from "../src/contexts/integration/integrations/shopify/product-sync";
import { OperixPool } from "../src/infrastructure/supabase/pool";

/**
 * `products/delete` against Postgres: a product is archived (never deleted)
 * only when Shopify no longer returns it, only in the business the webhook
 * belongs to, and a resend changes nothing.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const A = "00000000-0000-4000-8000-00000000d801";
const B = "00000000-0000-4000-8000-00000000d802";
// The same Shopify product id in two businesses (two stores can reuse ids in tests).
const GID = "gid://shopify/Product/9001";

describe.skipIf(!runDbTests)("Shopify product delete webhook (DB)", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const tokens = { getAccessToken: async () => "shpat_test" } as unknown as AdminTokenManager;
  const products: Record<string, string> = {};
  let shopifyHas = false;
  let shopifyCalls = 0;
  const fetchImpl = (async () => {
    shopifyCalls += 1;
    return new Response(JSON.stringify({ data: { product: shopifyHas ? { id: GID } : null } }), { status: 200 });
  }) as unknown as typeof fetch;
  const sync = new ShopifyProductSync(pool, tokens, fetchImpl);

  async function cleanup() {
    for (const t of [A, B]) {
      for (const table of ["shopify_product_links", "products", "shopify_connections"]) {
        await client.query(`delete from ${table} where organization_id = $1`, [t]);
      }
    }
  }

  async function status(tenant: string) {
    const r = await client.query<{ status: string }>(`select status from products where id = $1`, [products[tenant]]);
    return r.rows[0]?.status ?? "missing";
  }

  beforeAll(async () => {
    await client.connect();
    await cleanup();
    for (const [id, slug] of [[A, "delete-a"], [B, "delete-b"]] as const) {
      await client.query("delete from organizations where id = $1", [id]);
      await client.query("insert into organizations (id, slug, name) values ($1, $2, $2)", [id, slug]);
    }
  });

  beforeEach(async () => {
    await cleanup();
    shopifyHas = false;
    shopifyCalls = 0;
    for (const [tenant, shop] of [[A, "delete-a.myshopify.com"], [B, "delete-b.myshopify.com"]] as const) {
      await client.query(
        `insert into shopify_connections (organization_id, shop_domain, webhook_secret, active, auth_type, client_id, client_secret)
         values ($1, $2, '', true, 'dev_dashboard', 'cid', 'secret')`,
        [tenant, shop],
      );
      products[tenant] = randomUUID();
      await client.query(
        `insert into products (id, organization_id, kind, name_ar, name_en, status) values ($1, $2, 'simple', 'قميص', 'Shirt', 'active')`,
        [products[tenant], tenant],
      );
      await client.query(
        `insert into shopify_product_links (organization_id, product_id, shopify_product_id, synced_at) values ($1, $2, $3, now())`,
        [tenant, products[tenant], GID],
      );
    }
  });

  afterAll(async () => {
    await cleanup();
    await client.query("delete from organizations where id in ($1, $2)", [A, B]);
    await client.end();
    await pool.end();
  });

  it("archives the product (never deletes it) when Shopify no longer has it, in that business only", async () => {
    expect(await sync.archiveDeletedInShopify(A, GID)).toBe("archive");
    expect(await status(A)).toBe("archived");
    // The link stays, so orders and stock history keep pointing at it.
    expect((await client.query(`select 1 from shopify_product_links where product_id = $1`, [products[A]])).rowCount).toBe(1);
    expect(await status(B)).toBe("active");
  });

  it("a resend of the same delete changes nothing", async () => {
    await sync.archiveDeletedInShopify(A, GID);
    expect(await sync.archiveDeletedInShopify(A, GID)).toBe("already-archived");
    expect(await status(A)).toBe("archived");
  });

  it("a late or false delete for a product Shopify still returns archives nothing", async () => {
    shopifyHas = true;
    expect(await sync.archiveDeletedInShopify(A, GID)).toBe("still-in-shopify");
    expect(await status(A)).toBe("active");
  });

  it("a product SATURN never linked is left alone", async () => {
    expect(await sync.archiveDeletedInShopify(A, "gid://shopify/Product/424242")).toBe("not-linked");
    expect(await status(A)).toBe("active");
  });

  it("after the app is uninstalled, Shopify is not called and nothing changes", async () => {
    await client.query(`update shopify_connections set active = false, uninstalled_at = now() where organization_id = $1`, [A]);
    expect(await sync.archiveDeletedInShopify(A, GID)).toBe("not-connected");
    expect(shopifyCalls).toBe(0);
    expect(await status(A)).toBe("active");
  });
});
