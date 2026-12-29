import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { PgVariantStore } from "../src/contexts/catalog/catalog/pg-store";
import type { AdminTokenManager } from "../src/contexts/integration/integrations/shopify/admin-token";
import { ShopifyPendingWrites } from "../src/contexts/integration/integrations/shopify/pending-writes";
import { ShopifyProductSync } from "../src/contexts/integration/integrations/shopify/product-sync";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { runWithUser } from "../src/infrastructure/supabase/request-context";
import { FakeShopify, manyVariants, type FakeProduct } from "./helpers/fake-shopify-products";

/**
 * Product saves never lose a variant or an edit, against Postgres and a fake
 * Shopify that, like the real one, deletes what a productSet omits and takes at most 250 items.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const tenantId = "00000000-0000-4000-8000-00000000c9a1";
const SHOP = "integrity-test.myshopify.com";

describe.skipIf(!runDbTests)("Shopify products: variants and edits are never lost (DB)", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const tokens = { getAccessToken: async () => "shpat_test" } as unknown as AdminTokenManager;
  let shopify: FakeShopify;
  let sync: ShopifyProductSync;
  let queue: ShopifyPendingWrites;

  async function cleanup() {
    for (const table of [
      "shopify_pending_writes", "shopify_variant_links", "shopify_product_links", "shopify_product_syncs",
      "variants", "products", "shopify_connections",
    ]) {
      await client.query(`delete from ${table} where organization_id = $1`, [tenantId]);
    }
  }

  beforeAll(async () => {
    await client.connect();
    await cleanup();
    await client.query("delete from organizations where id = $1", [tenantId]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'integrity-test', 'integrity-test')", [tenantId]);
  });

  beforeEach(async () => {
    await cleanup();
    await client.query(
      `insert into shopify_connections (organization_id, shop_domain, webhook_secret, active, auth_type, shop_currency)
       values ($1, $2, 'shpss_x', true, 'legacy_token', 'EGP')`,
      [tenantId, SHOP],
    );
    shopify = new FakeShopify();
    sync = new ShopifyProductSync(pool, tokens, shopify.fetch);
    queue = new ShopifyPendingWrites(pool, tokens, { products: sync }, shopify.fetch);
  });

  afterAll(async () => {
    await cleanup();
    await client.query("delete from organizations where id = $1", [tenantId]);
    await client.end();
    await pool.end();
  });

  const skus = async () =>
    (await client.query<{ sku: string }>("select sku from variants where organization_id = $1 order by sku", [tenantId])).rows.map((r) => r.sku);
  const productId = async () =>
    (await client.query<{ id: string }>("select id from products where organization_id = $1", [tenantId])).rows[0]!.id;
  const edits = async () =>
    (
      await client.query<{ id: string; status: string; attempts: number; last_error: string | null; code: string | null; removed: string[] | null; open: boolean }>(
        `select id, status, attempts, last_error, detail ->> 'code' as code, detail -> 'removed_variant_ids' as removed, done_at is null as open
           from shopify_pending_writes where organization_id = $1 order by created_at`,
        [tenantId],
      )
    ).rows;
  const due = () => client.query("update shopify_pending_writes set next_attempt_at = null where organization_id = $1", [tenantId]);

  /** Imports a product, then a person changes its tags in SATURN. */
  async function importAndEdit(variants: number): Promise<{ product: FakeProduct; id: string }> {
    const product = shopify.add("1", manyVariants(variants));
    expect((await sync.runFullSync(tenantId)).status).toBe("success");
    const id = await productId();
    await tag(id, "edited");
    return { product, id };
  }
  const tag = (id: string, value: string) =>
    client.query("update products set tags = $2::jsonb, updated_at = now() where id = $1", [id, JSON.stringify([value])]);

  it.each([100, 101, 250, 251, 260, 600])("%i variants: all are read, only the edit is sent, none is lost on either side", async (count) => {
    const { product, id } = await importAndEdit(count);
    expect(await skus()).toHaveLength(count);
    const before = product.variants.map((v) => v.id).sort();

    const report = await sync.pushOrQueue(tenantId, id, null);
    expect(report).toMatchObject({ status: "success", pushed: 1, error: null });
    expect(shopify.accepted.map((c) => c.op)).toEqual(["syncProductFields"]);
    expect(product.variants.map((v) => v.id).sort()).toEqual(before);
    expect(product.tags).toEqual(["edited"]);
    const links = await client.query("select 1 from shopify_variant_links where organization_id = $1", [tenantId]);
    expect(links.rowCount).toBe(count);

    // The next pull agrees with what was sent.
    const pull = await sync.runFullSync(tenantId, { full: true });
    expect(pull).toMatchObject({ status: "success", updatedProducts: 0, problems: [] });
    expect(await skus()).toHaveLength(count);
  });

  it("new variants placed first in Shopify don't push existing ones out of SATURN", async () => {
    const product = shopify.add("1", manyVariants(100));
    await sync.runFullSync(tenantId);
    shopify.edit(product, (p) => p.variants.unshift(...manyVariants(3, "NEW")));
    await sync.runFullSync(tenantId);
    expect(await skus()).toHaveLength(103);
  });

  describe("a list that can't be read to its end changes nothing", () => {
    const failures: Array<[string, () => Response]> = [
      ["HTTP 500", () => new Response("down", { status: 500 })],
      ["a GraphQL error with partial data", () => Response.json({ data: { product: { updatedAt: "x" } }, errors: [{ message: "Throttled" }] })],
      ["a page without pageInfo", () => Response.json({ data: { product: { updatedAt: "x", variants: { nodes: [] } } } })],
      ["a null product", () => Response.json({ data: { product: null } })],
      ["no data", () => Response.json({})],
    ];
    it.each(failures)("%s on a further page", async (_name, response) => {
      const product = shopify.add("1", manyVariants(300));
      await sync.runFullSync(tenantId);
      const id = await productId();
      // Shopify's copy changes, so the pull has something to apply.
      shopify.edit(product, (p) => (p.title = "Renamed in Shopify"));
      shopify.intercept = (call) => (call.op === "syncProductVariants" ? response() : null);

      const pull = await sync.runFullSync(tenantId, { full: true });
      expect(pull.problems.map((p) => p.code)).toEqual(["product-failed"]);
      expect(pull).toMatchObject({ archived: 0, updatedProducts: 0 });
      expect(await skus()).toHaveLength(300);

      await tag(id, "edited");
      const push = await sync.pushOrQueue(tenantId, id, null);
      expect(push?.status).toBe("failed");
      expect(shopify.writes).toBe(0);
      expect(product.variants).toHaveLength(300);
      expect(await edits()).toMatchObject([{ status: "pending", open: true, last_error: push!.error }]);

      // Shopify answers again: the same edit goes, whole.
      shopify.intercept = null;
      expect(await queue.run(tenantId, SHOP)).toMatchObject({ sent: 1, failed: 0 });
      expect(product.variants).toHaveLength(300);
      expect(product.tags).toEqual(["edited"]);
    });

    it("a shorter list than Shopify counts, though it says there are no more pages", async () => {
      const { product, id } = await importAndEdit(5);
      shopify.intercept = async (call) => {
        if (call.op !== "syncProductNode" && call.op !== "syncProducts") return null;
        const all = product.variants;
        product.variants = all.slice(0, 3);
        shopify.intercept = null;
        const body = (await (await shopify.fetch("x", { body: JSON.stringify(call) })).json()) as {
          data: { product?: { variantsCount: { count: number } }; products?: { nodes: Array<{ variantsCount: { count: number } }> } };
        };
        product.variants = all;
        for (const node of [body.data.product, ...(body.data.products?.nodes ?? [])]) if (node) node.variantsCount.count = all.length;
        return Response.json(body);
      };
      const push = await sync.pushOrQueue(tenantId, id, null);
      expect(push).toMatchObject({ status: "failed", errorCode: "variants-incomplete" });
      expect(shopify.writes).toBe(0);
      expect(product.variants).toHaveLength(5);
    });

    it("a product list that says there is more but gives no cursor archives nothing", async () => {
      await importAndEdit(2);
      shopify.intercept = (call) =>
        call.op === "syncProducts"
          ? Response.json({ data: { shop: { currencyCode: "EGP" }, products: { pageInfo: { hasNextPage: true, endCursor: null }, nodes: [] } } })
          : null;
      expect(await sync.runFullSync(tenantId, { full: true })).toMatchObject({ status: "failed", archived: 0 });
      const r = await client.query("select status from products where organization_id = $1", [tenantId]);
      expect(r.rows).toEqual([{ status: "active" }]);
    });
  });

  it("a variant SATURN doesn't have blocks the save, is brought in, and the edit then goes complete", async () => {
    const { product, id } = await importAndEdit(3);
    await client.query("update variants set price_minor = 5500 where organization_id = $1 and sku = 'SKU-0001'", [tenantId]);
    shopify.edit(product, (p) => p.variants.push(...manyVariants(1, "LATE")));

    const first = await sync.pushOrQueue(tenantId, id, null);
    expect(first).toMatchObject({ status: "failed", errorCode: "variants-missing-in-saturn", pushed: 0 });
    expect(first!.error).toContain("LATE-0001");
    expect(shopify.writes).toBe(0);
    expect(product.variants).toHaveLength(4);
    expect(await skus()).toContain("LATE-0001");

    expect(await queue.run(tenantId, SHOP)).toMatchObject({ sent: 1, failed: 0 });
    expect(product.variants.map((v) => v.sku)).toEqual(expect.arrayContaining(["LATE-0001", "SKU-0001", "SKU-0002", "SKU-0003"]));
    expect(product.variants).toHaveLength(4);
    // The person's own changes were not overwritten on the way.
    expect(product.tags).toEqual(["edited"]);
    expect(product.variants.find((v) => v.sku === "SKU-0001")!.price).toBe("55.00");
  });

  it("while an edit waits, a variant deleted in Shopify is dropped here, so the edit can go", async () => {
    const { product, id } = await importAndEdit(3);
    await sync.queueEdits(tenantId, [id], null);
    shopify.edit(product, (p) => p.variants.pop());
    await sync.runFullSync(tenantId, { full: true });
    expect(await skus()).toEqual(["SKU-0001", "SKU-0002"]);
    expect(await queue.run(tenantId, SHOP)).toMatchObject({ sent: 1 });
    expect(product.tags).toEqual(["edited"]);
  });

  describe("variants without a SKU", () => {
    it("one SATURN never had: nothing is sent and it stays in the store", async () => {
      const { product, id } = await importAndEdit(2);
      shopify.edit(product, (p) => p.variants.push({ id: "gid://shopify/ProductVariant/blank", sku: null, price: "10.00", size: "Blank" }));
      const report = await sync.pushOrQueue(tenantId, id, null);
      expect(report).toMatchObject({ status: "failed", errorCode: "variant-without-sku" });
      expect(report!.error).toContain("Blank");
      expect(shopify.writes).toBe(0);
      expect(product.variants).toHaveLength(3);
      expect(await edits()).toMatchObject([{ status: "pending", code: "variant-without-sku" }]);
    });

    it("one whose SKU was cleared in Shopify is not deleted in SATURN, and blocks the save", async () => {
      const { product, id } = await importAndEdit(3);
      shopify.edit(product, (p) => (p.variants[1]!.sku = ""));
      await sync.runFullSync(tenantId, { full: true });
      expect(await skus()).toEqual(["SKU-0001", "SKU-0002", "SKU-0003"]);
      const report = await sync.pushOrQueue(tenantId, id, null);
      expect(report?.errorCode).toBe("variant-without-sku");
      expect(shopify.writes).toBe(0);

      // Given a SKU again, the save goes through.
      shopify.edit(product, (p) => (p.variants[1]!.sku = "SKU-0002"));
      expect((await sync.pushOrQueue(tenantId, id, null))?.status).toBe("success");
      expect(product.variants).toHaveLength(3);
    });
  });

  describe("a variant a person deletes in SATURN", () => {
    const remove = async (sku: string) => {
      const r = await client.query<{ id: string }>("select id from variants where organization_id = $1 and sku = $2", [tenantId, sku]);
      return (await new PgVariantStore(pool).delete(tenantId, r.rows[0]!.id))!;
    };

    it("is deleted in Shopify, and only that one", async () => {
      const { product, id } = await importAndEdit(120);
      const gone = await remove("SKU-0110");
      expect(gone.shopifyVariantId).toBe("gid://shopify/ProductVariant/SKU110");
      expect((await sync.pushOrQueue(tenantId, id, null, { variantIds: [gone.shopifyVariantId!] }))?.status).toBe("success");
      expect(product.variants).toHaveLength(119);
      expect(product.variants.some((v) => v.sku === "SKU-0110")).toBe(false);
    });

    it("is remembered when the send fails, across later saves and pulls", async () => {
      const { product, id } = await importAndEdit(4);
      shopify.rejectWith = "Try later";
      const a = await remove("SKU-0002");
      await sync.pushOrQueue(tenantId, id, null, { variantIds: [a.shopifyVariantId!] });
      const b = await remove("SKU-0003");
      await sync.pushOrQueue(tenantId, id, null, { variantIds: [b.shopifyVariantId!] });
      await sync.pushOrQueue(tenantId, id, null);
      expect(await edits()).toMatchObject([{ removed: [a.shopifyVariantId, b.shopifyVariantId] }]);
      await sync.runFullSync(tenantId, { full: true });
      expect(await skus()).toEqual(["SKU-0001", "SKU-0004"]);

      shopify.rejectWith = null;
      expect(await queue.run(tenantId, SHOP)).toMatchObject({ sent: 1 });
      expect(product.variants.map((v) => v.sku)).toEqual(["SKU-0001", "SKU-0004"]);
    });
  });

  describe("an edit Shopify refuses", () => {
    it("is kept with Shopify's reason, never marked succeeded, and a person's retry sends it once", async () => {
      const { product, id } = await importAndEdit(2);
      shopify.rejectWith = "Title is too long";
      const report = await sync.pushOrQueue(tenantId, id, null);
      expect(report).toMatchObject({ status: "failed", errorCode: "push-rejected", pushed: 0 });
      expect(await edits()).toMatchObject([{ status: "pending", open: true, code: "push-rejected" }]);
      expect((await edits())[0]!.last_error).toContain("Title is too long");

      for (let i = 0; i < 5; i += 1) {
        expect(await queue.run(tenantId, SHOP)).toMatchObject({ sent: 0, skipped: 0, failed: 1 });
        await due();
      }
      expect(await edits()).toMatchObject([{ status: "failed", open: true, attempts: 5, code: "push-rejected" }]);
      expect((await edits())[0]!.last_error).toContain("Title is too long");
      // A failed edit is not sent again by itself, and a pull doesn't overwrite it.
      expect(await queue.run(tenantId, SHOP)).toMatchObject({ sent: 0, failed: 0 });
      shopify.edit(product, (p) => (p.title = "From Shopify"));
      await sync.runFullSync(tenantId, { full: true });
      const kept = await client.query("select name_en, tags from products where id = $1", [id]);
      expect(kept.rows[0]).toEqual({ name_en: "Tee", tags: ["edited"] });
      expect(await queue.openProductEdit(tenantId, id)).toMatchObject({ status: "failed", code: "push-rejected" });

      shopify.rejectWith = null;
      expect(await queue.retry(tenantId, (await edits())[0]!.id)).toBe(true);
      expect(await queue.run(tenantId, SHOP)).toMatchObject({ sent: 1, failed: 0 });
      expect(await queue.run(tenantId, SHOP)).toMatchObject({ sent: 0, failed: 0 });
      expect(shopify.accepted).toHaveLength(1);
      expect(product.tags).toEqual(["edited"]);
      expect(await edits()).toMatchObject([{ status: "succeeded", open: false, last_error: null }]);
      expect(await queue.openProductEdit(tenantId, id)).toBeNull();
    });

    it("is a success only once Shopify returns the product", async () => {
      const { id } = await importAndEdit(2);
      shopify.intercept = (call) =>
        call.op === "syncProductFields" ? Response.json({ data: { productUpdate: { product: null, userErrors: [] } } }) : null;
      expect(await sync.pushOrQueue(tenantId, id, null)).toMatchObject({ status: "failed", pushed: 0 });
      expect(await queue.run(tenantId, SHOP)).toMatchObject({ sent: 0, failed: 1 });
      expect(await edits()).toMatchObject([{ status: "pending", open: true }]);
    });

    it("is replaced, not doubled, by the next save, which closes it when it gets through", async () => {
      const { product, id } = await importAndEdit(2);
      shopify.rejectWith = "No";
      await sync.pushOrQueue(tenantId, id, null);
      await client.query("update shopify_pending_writes set status = 'failed', attempts = 5 where organization_id = $1", [tenantId]);
      await sync.pushOrQueue(tenantId, id, null);
      expect(await edits()).toMatchObject([{ status: "pending", attempts: 0 }]);
      shopify.rejectWith = null;
      await tag(id, "second");
      await sync.pushOrQueue(tenantId, id, null);
      expect(await edits()).toMatchObject([{ status: "succeeded", open: false }]);
      expect(product.tags).toEqual(["second"]);
    });
  });

  it("a save made while the previous one is being sent stays waiting", async () => {
    const { product, id } = await importAndEdit(2);
    await sync.queueEdits(tenantId, [id], null);
    let during: Promise<unknown> | null = null;
    shopify.intercept = async (call) => {
      if (call.op === "syncProductFields" && !during) {
        during = tag(id, "newer").then(() => sync.pushOrQueue(tenantId, id, null));
        await during;
      }
      return null;
    };
    await queue.run(tenantId, SHOP);
    expect(product.tags).toEqual(["edited"]);
    expect(await edits()).toMatchObject([{ status: "pending", open: true }]);
    await due();
    await queue.run(tenantId, SHOP);
    expect(product.tags).toEqual(["newer"]);
    expect(await edits()).toMatchObject([{ status: "succeeded", open: false }]);
  });

  it("a new product is created once, even when reading it back fails", async () => {
    const id = randomUUID();
    await client.query("insert into products (id, organization_id, name_ar, name_en, status) values ($1, $2, 'n', 'New', 'active')", [id, tenantId]);
    // Without a variant yet there is nothing to send, and nothing to complain about.
    expect(await sync.pushOrQueue(tenantId, id, null)).toMatchObject({ status: "success", pushed: 0 });
    expect(await edits()).toMatchObject([{ status: "skipped", open: false }]);
    await client.query(
      `insert into variants (id, organization_id, product_id, sku, price_minor, attributes) values ($1, $2, $3, 'N-1', 1000, '{"Size":"M"}')`,
      [randomUUID(), tenantId, id],
    );
    shopify.intercept = (call) => (call.op === "syncProductNode" ? new Response("", { status: 500 }) : null);
    expect(await sync.pushOrQueue(tenantId, id, null)).toMatchObject({ status: "success", pushed: 1 });
    shopify.intercept = null;
    await sync.runFullSync(tenantId, { full: true });
    expect(await sync.pushOrQueue(tenantId, id, null)).toMatchObject({ status: "success", pushed: 1 });
    expect(shopify.products.size).toBe(1);
    expect([...shopify.products.values()][0]!.variants).toHaveLength(1);
  });

  it("a signed-in person's failed save is really queued (members can't write the queue themselves)", async () => {
    const { id } = await importAndEdit(2);
    const userId = randomUUID();
    await client.query("insert into users (id, email, password_hash, full_name) values ($1, $2, 'x', 'Tester')", [userId, `${userId}@example.test`]);
    await client.query("insert into memberships (organization_id, user_id, role) values ($1, $2, 'owner')", [tenantId, userId]);
    shopify.rejectWith = "No";
    try {
      await runWithUser(userId, () => sync.pushOrQueue(tenantId, id, userId));
      await runWithUser(userId, () => sync.queueEdits(tenantId, [id], userId));
      expect(await edits()).toMatchObject([{ status: "pending", open: true, code: "push-rejected" }]);
      expect(await runWithUser(userId, () => queue.openProductEdit(tenantId, id))).toMatchObject({ code: "push-rejected" });
    } finally {
      await client.query("delete from memberships where user_id = $1", [userId]);
      await client.query("delete from users where id = $1", [userId]);
    }
  });
});
