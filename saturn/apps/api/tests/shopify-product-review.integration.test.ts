import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { AdminTokenManager } from "../src/contexts/integration/integrations/shopify/admin-token";
import type { FinanceService } from "../src/contexts/finance/finance/service";
import { ShopifyCostSync } from "../src/contexts/integration/integrations/shopify/cost-sync";
import { ShopifyPendingWrites } from "../src/contexts/integration/integrations/shopify/pending-writes";
import { ShopifyProductSync } from "../src/contexts/integration/integrations/shopify/product-sync";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { FakeShopify, manyVariants, type FakeProduct } from "./helpers/fake-shopify-products";

/**
 * Review of the product-save fixes (docs/plans/2026-12-28-product-save-review.md).
 *
 * Everything here must hold, except the `it.fails` tests. Those are gaps still
 * open: each states the behaviour we want, so it turns red the day the gap is
 * closed; make it a plain `it` then.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const tenantId = "00000000-0000-4000-8000-00000000c9a3";
const SHOP = "review-test.myshopify.com";

describe.skipIf(!runDbTests)("Shopify product saves: review (DB)", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const tokens = { getAccessToken: async () => "shpat_test" } as unknown as AdminTokenManager;
  let shopify: FakeShopify;
  let sync: ShopifyProductSync;
  let queue: ShopifyPendingWrites;

  async function cleanup() {
    for (const table of [
      "shopify_pending_writes", "variant_costs", "shopify_variant_links", "shopify_product_links", "shopify_product_syncs",
      "variants", "products", "shopify_connections",
    ]) {
      await client.query(`delete from ${table} where organization_id = $1`, [tenantId]);
    }
  }
  const realFetch = globalThis.fetch;
  beforeAll(async () => {
    // Every class here gets a fake; one that falls back to the network must fail, not call out.
    globalThis.fetch = (() => Promise.reject(new Error("No network in this test"))) as typeof fetch;
    await client.connect();
    await cleanup();
    await client.query("delete from organizations where id = $1", [tenantId]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'review-test', 'review-test')", [tenantId]);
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
    globalThis.fetch = realFetch;
    await cleanup();
    await client.query("delete from organizations where id = $1", [tenantId]);
    await client.end();
    await pool.end();
  });

  const local = async () =>
    (
      await client.query<{ id: string; name_en: string; tags: string[]; images: string[]; status: string; skus: string[] }>(
        `select id, name_en, tags, images, status,
                (select coalesce(array_agg(sku order by sku), '{}') from variants v where v.product_id = p.id) as skus
           from products p where organization_id = $1`,
        [tenantId],
      )
    ).rows[0]!;
  const edits = async () =>
    (await client.query<{ status: string; open: boolean }>(
      "select status, done_at is null as open from shopify_pending_writes where organization_id = $1", [tenantId])).rows;
  const tag = (id: string, value: string) =>
    client.query("update products set tags = $2::jsonb, updated_at = now() where id = $1", [id, JSON.stringify([value])]);
  const due = () => client.query("update shopify_pending_writes set next_attempt_at = null where organization_id = $1", [tenantId]);

  async function imported(count: number, prepare: (p: FakeProduct) => void = () => undefined) {
    const product = shopify.add("1", manyVariants(count));
    shopify.edit(product, prepare);
    expect(await sync.runFullSync(tenantId)).toMatchObject({ status: "success", problems: [] });
    return { product, id: (await local()).id };
  }

  describe("every call, every failure: nothing is destroyed and nothing is called a success", () => {
    const failures: Record<string, () => Response> = {
      "HTTP 500": () => new Response("down", { status: 500 }),
      "HTTP 401": () => new Response("{}", { status: 401 }),
      "HTTP 429": () => new Response("{}", { status: 429 }),
      "a body that isn't JSON": () => new Response("<html>", { status: 200 }),
      "an empty object": () => Response.json({}),
      "data: null": () => Response.json({ data: null }),
      "data without the field": () => Response.json({ data: {} }),
      "an error next to data": () => Response.json({ data: { product: null, products: null, productSet: null }, errors: [{ message: "Throttled" }] }),
      "a broken connection": () => {
        throw new TypeError("fetch failed");
      },
    };
    const image = { id: "gid://shopify/MediaImage/1", url: "https://cdn.example/1.jpg" };
    const matrix = (ops: string[]) => ops.flatMap((op) => Object.keys(failures).map((name) => [op, name] as const));

    it.each(matrix(["syncProductNode", "syncProductVariants", "syncVariantsUpdate", "syncProductMedia", "syncProductSet", "syncProductFields"]))("sending, %s answers %s", async (op, name) => {
      const { product, id } = await imported(260, (p) => p.media.push({ ...image }));
      // One save that needs every kind of call.
      await tag(id, "edited");
      await client.query("update products set images = images || '[\"https://cdn.example/new.jpg\"]'::jsonb where id = $1", [id]);
      await client.query("update variants set price_minor = 12345 where product_id = $1", [id]);
      shopify.intercept = (call) => (call.op === op ? failures[name]!() : null);
      const report = await sync.pushOrQueue(tenantId, id, null);
      expect(report).toMatchObject({ status: "failed", pushed: 0 });
      expect(await queue.run(tenantId, SHOP)).toMatchObject({ sent: 0, skipped: 0, failed: 1 });
      expect(await edits()).toEqual([{ status: "pending", open: true }]);
      expect(product.variants).toHaveLength(260);
      expect(product.media).toContainEqual(image);
      if (op !== "syncProductFields") expect(product.tags).toEqual([]);
      expect((await local()).skus).toHaveLength(260);

      shopify.intercept = null;
      await due();
      expect(await queue.run(tenantId, SHOP)).toMatchObject({ sent: 1 });
      expect(product.tags).toEqual(["edited"]);
      expect(product.variants).toHaveLength(260);
      expect(product.variants.every((v) => v.price === "123.45")).toBe(true);
      expect(product.media.map((m) => m.url)).toEqual([image.url, "https://cdn.example/new.jpg"]);
    });

    it.each(matrix(["syncProducts", "syncProductVariants"]))("pulling, %s answers %s", async (op, name) => {
      const { product, id } = await imported(260);
      shopify.edit(product, (p) => (p.title = "Renamed"));
      shopify.intercept = (call) => (call.op === op ? failures[name]!() : null);
      const report = await sync.runFullSync(tenantId, { full: true });
      expect(report.status === "failed" || report.problems.some((p) => p.code === "product-failed")).toBe(true);
      expect(await local()).toMatchObject({ id, name_en: "Tee", status: "active" });
      expect((await local()).skus).toHaveLength(260);

      shopify.intercept = null;
      await sync.runFullSync(tenantId);
      expect((await local()).name_en).toBe("Renamed");
    });
  });

  it("a new variant whose answer was lost is linked by the retries, not created twice", async () => {
    const { product, id } = await imported(2);
    await client.query(
      `insert into variants (id, organization_id, product_id, sku, price_minor, attributes) values ($1, $2, $3, 'NEW-1', 1000, '{"Size":"NEW"}')`,
      [randomUUID(), tenantId, id],
    );
    shopify.intercept = (call) => {
      if (call.op !== "syncVariantsCreate") return null;
      shopify.intercept = null;
      shopify.apply(call);
      return new Response("", { status: 504 });
    };
    expect(await sync.pushOrQueue(tenantId, id, null)).toMatchObject({ status: "failed" });
    // The first retry finds a variant it has no id for and links it; the second one sends.
    expect(await queue.run(tenantId, SHOP)).toMatchObject({ sent: 0, failed: 1 });
    await due();
    expect(await queue.run(tenantId, SHOP)).toMatchObject({ sent: 1, failed: 0 });
    expect(product.variants.map((v) => v.sku)).toEqual(["SKU-0001", "SKU-0002", "NEW-1"]);
    expect((await local()).skus).toEqual(["NEW-1", "SKU-0001", "SKU-0002"]);
  });

  /** A cost a person sets, its queue, and the costs Shopify received. */
  async function costQueue(whileSending: () => Promise<void> = async () => undefined) {
    const variant = (await client.query<{ id: string }>("select id from variants where organization_id = $1", [tenantId])).rows[0]!.id;
    const person = randomUUID();
    const sent: string[] = [];
    const setCost = async (minor: number) => {
      await client.query("begin");
      await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: person, role: "authenticated" })]);
      await client.query(
        "insert into variant_costs (organization_id, variant_id, unit_cost_minor, effective_from) values ($1, $2, $3, clock_timestamp())",
        [tenantId, variant, minor],
      );
      await client.query("commit");
    };
    const costFetch = (async (_url: string | URL, init?: RequestInit) => {
      sent.push((JSON.parse(String(init?.body)) as { variables: { input: { cost: string } } }).variables.input.cost);
      await whileSending();
      return Response.json({ data: { inventoryItemUpdate: { userErrors: [] } } });
    }) as typeof fetch;
    const costs = new ShopifyPendingWrites(pool, tokens, { costs: new ShopifyCostSync(pool, tokens, {} as FinanceService, costFetch) }, costFetch);
    return { setCost, sent, costs };
  }

  describe("large and mixed saves", () => {
    const addVariant = (id: string, sku: string, size: string) =>
      client.query(
        `insert into variants (id, organization_id, product_id, sku, price_minor, attributes) values ($1, $2, $3, $4, 1000, jsonb_build_object('Size', $5::text))`,
        [randomUUID(), tenantId, id, sku, size],
      );

    it("600 variants: one group fails, the edit stays, the retry sends only the rest", async () => {
      const { product, id } = await imported(600);
      await client.query("update variants set price_minor = 12345, updated_at = now() where product_id = $1", [id]);
      await addVariant(id, "BRAND-NEW", "NEW");
      let updates = 0;
      shopify.intercept = (call) => (call.op === "syncVariantsUpdate" && ++updates === 2 ? new Response("down", { status: 502 }) : null);
      expect(await sync.pushOrQueue(tenantId, id, null)).toMatchObject({ status: "failed", pushed: 0 });
      expect(await edits()).toEqual([{ status: "pending", open: true }]);
      expect(product.variants.filter((v) => v.price === "123.45")).toHaveLength(250);
      shopify.intercept = null;
      shopify.calls.length = 0;
      expect(await queue.run(tenantId, SHOP)).toMatchObject({ sent: 1 });
      expect(shopify.count("syncVariantsUpdate")).toBe(2);
      expect(product.variants).toHaveLength(601);
      expect(product.variants.filter((v) => v.price === "123.45")).toHaveLength(600);
      expect(await sync.runFullSync(tenantId, { full: true })).toMatchObject({ updatedProducts: 0, problems: [] });
    });

    it("a new product with 600 variants is created whole, once, though the first group's answer is lost", async () => {
      const id = randomUUID();
      await client.query("insert into products (id, organization_id, name_ar, name_en, status) values ($1, $2, 'n', 'Big', 'active')", [id, tenantId]);
      await client.query(
        `insert into variants (id, organization_id, product_id, sku, price_minor, attributes)
         select gen_random_uuid(), $1, $2, 'B-' || n, 1000, jsonb_build_object('Size', 'S' || n) from generate_series(1, 600) n`,
        [tenantId, id],
      );
      shopify.intercept = (call) => {
        if (call.op !== "syncProductSet") return null;
        shopify.intercept = null;
        shopify.apply(call);
        return new Response("", { status: 504 });
      };
      expect(await sync.pushOrQueue(tenantId, id, null)).toMatchObject({ status: "failed" });
      expect(await queue.run(tenantId, SHOP)).toMatchObject({ sent: 1 });
      expect(shopify.products.size).toBe(1);
      expect([...shopify.products.values()][0]!.variants).toHaveLength(600);
      const links = await client.query("select 1 from shopify_variant_links where organization_id = $1", [tenantId]);
      expect(links.rowCount).toBe(600);
    });

    it("a deletion removes exactly that variant, even while another is added in Shopify", async () => {
      const { product, id } = await imported(3);
      const gone = product.variants[1]!;
      await client.query("delete from shopify_variant_links where organization_id = $1 and shopify_variant_id = $2", [tenantId, gone.id]);
      await client.query("delete from variants where organization_id = $1 and sku = $2", [tenantId, gone.sku]);
      shopify.intercept = (call) => {
        if (call.op === "syncVariantsDelete") {
          shopify.intercept = null;
          shopify.edit(product, (p) => p.variants.push(...manyVariants(1, "LATE").map((v) => ({ ...v, size: "XL" }))));
        }
        return null;
      };
      expect(await sync.pushOrQueue(tenantId, id, null, { variantIds: [gone.id] })).toMatchObject({ status: "success" });
      expect(product.variants.map((v) => v.sku)).toEqual(["SKU-0001", "SKU-0003", "LATE-0001"]);
      await sync.runFullSync(tenantId);
      expect((await local()).skus).toEqual(["LATE-0001", "SKU-0001", "SKU-0003"]);
    });

    it("a renamed size is added to the option first, then used", async () => {
      const { product, id } = await imported(2);
      await client.query(`update variants set attributes = '{"Size":"Extra large"}' where organization_id = $1 and sku = 'SKU-0002'`, [tenantId]);
      expect(await sync.pushOrQueue(tenantId, id, null)).toMatchObject({ status: "success" });
      expect(product.variants.map((v) => v.size)).toEqual(["S1", "Extra large"]);
    });

    it("an image a person removes goes; the video and the other images stay", async () => {
      const media = [
        { id: "gid://shopify/MediaImage/1", url: "https://cdn.example/1.jpg" },
        { id: "gid://shopify/Video/1", url: null },
        { id: "gid://shopify/MediaImage/2", url: "https://cdn.example/2.jpg" },
      ];
      const { product, id } = await imported(1, (p) => p.media.push(...media));
      await client.query(`update products set images = '["https://cdn.example/1.jpg"]' where id = $1`, [id]);
      shopify.rejectWith = "Later";
      await sync.pushOrQueue(tenantId, id, null, { imageUrls: [media[2]!.url!] });
      shopify.rejectWith = null;
      expect(await queue.run(tenantId, SHOP)).toMatchObject({ sent: 1 }); // the wish is kept with the edit
      expect(product.media.map((m) => m.id)).toEqual([media[0]!.id, media[1]!.id]);
    });
  });

  describe("gaps G1 to G12", () => {
    it("G1: a variant added in Shopify between the check and the send survives", async () => {
      const { product, id } = await imported(3);
      await tag(id, "edited");
      shopify.intercept = (call) => {
        if (call.op === "syncProductFields") {
          shopify.intercept = null;
          shopify.edit(product, (p) => p.variants.push(...manyVariants(1, "LATE")));
        }
        return null;
      };
      await sync.pushOrQueue(tenantId, id, null);
      expect(product.variants.map((v) => v.sku)).toContain("LATE-0001");
    });

    it("G2: a product with more than 250 variants can be saved under Shopify's 250-item input limit", async () => {
      const { product, id } = await imported(251);
      await tag(id, "edited");
      await sync.pushOrQueue(tenantId, id, null);
      expect(product.tags).toEqual(["edited"]);
    });

    it("G3: changing a tag keeps the formatted description", async () => {
      const html = "<h2>Care</h2><ul><li>Wash <b>cold</b></li></ul>";
      const { product, id } = await imported(1, (p) => (p.descriptionHtml = html));
      await tag(id, "edited");
      await sync.pushOrQueue(tenantId, id, null);
      expect(product.descriptionHtml).toBe(html);
    });

    it("G4: adding an image keeps the product's video", async () => {
      const { product, id } = await imported(1, (p) => p.media.push({ id: "gid://shopify/Video/1", url: null }));
      await client.query(`update products set images = '["https://cdn.example/new.jpg"]' where id = $1`, [id]);
      await sync.pushOrQueue(tenantId, id, null);
      expect(product.media.map((m) => m.id)).toContain("gid://shopify/Video/1");
    });

    it("G4: adding an image keeps the images after the 50th", async () => {
      const media = Array.from({ length: 60 }, (_, i) => ({ id: `gid://shopify/MediaImage/${i}`, url: `https://cdn.example/${i}.jpg` }));
      const { product, id } = await imported(1, (p) => p.media.push(...media));
      await client.query(`update products set images = images || '["https://cdn.example/new.jpg"]'::jsonb where id = $1`, [id]);
      await sync.pushOrQueue(tenantId, id, null);
      expect(product.media).toHaveLength(61);
    });

    it.each(["data without the field", "a null product"])("G4: images survive when the media read answers with %s", async (answer) => {
      const media = [{ id: "gid://shopify/MediaImage/1", url: "https://cdn.example/1.jpg" }];
      const { product, id } = await imported(1, (p) => p.media.push(...media));
      await client.query(`update products set images = images || '["https://cdn.example/new.jpg"]'::jsonb where id = $1`, [id]);
      shopify.intercept = (call) =>
        call.op === "syncProductMedia" ? Response.json({ data: answer === "a null product" ? { product: null } : {} }) : null;
      await sync.pushOrQueue(tenantId, id, null);
      expect(product.media.map((m) => m.id)).toEqual(["gid://shopify/MediaImage/1"]);
    });

    it("G5: an unlisted product stays unlisted after a save", async () => {
      const { product, id } = await imported(1, (p) => (p.status = "UNLISTED"));
      await tag(id, "edited");
      await sync.pushOrQueue(tenantId, id, null);
      expect(product.status).toBe("UNLISTED");
    });

    it.fails("G6: a title changed in Shopify while a tag edit waits is kept", async () => {
      const { product, id } = await imported(1);
      await tag(id, "edited");
      await sync.queueEdits(tenantId, [id], null);
      shopify.edit(product, (p) => (p.title = "New title from Shopify"));
      await sync.runFullSync(tenantId, { full: true });
      await queue.run(tenantId, SHOP);
      expect(product.tags).toEqual(["edited"]);
      expect(product.title).toBe("New title from Shopify");
    });

    it("G7: a new product whose answer was lost is not created a second time", async () => {
      const id = randomUUID();
      await client.query("insert into products (id, organization_id, name_ar, name_en, status) values ($1, $2, 'n', 'New', 'active')", [id, tenantId]);
      await client.query(
        `insert into variants (id, organization_id, product_id, sku, price_minor, attributes) values ($1, $2, $3, 'N-1', 1000, '{"Size":"M"}')`,
        [randomUUID(), tenantId, id],
      );
      shopify.intercept = (call) => {
        if (call.op !== "syncProductSet") return null;
        shopify.intercept = null;
        shopify.apply(call); // Shopify did it…
        return new Response("", { status: 504 }); // …but the answer never came back.
      };
      await sync.pushOrQueue(tenantId, id, null);
      await queue.run(tenantId, SHOP);
      expect(shopify.products.size).toBe(1);
    });

    it("G8: a save survives the server stopping before the send", async () => {
      const { product, id } = await imported(1);
      // What the save route does first; then the product is saved and the process stops.
      await sync.noteEdit(tenantId, id, null);
      await tag(id, "edited");
      shopify.edit(product, (p) => (p.title = "Renamed"));
      await sync.runFullSync(tenantId);
      expect((await local()).tags).toEqual(["edited"]);
      await due();
      expect(await queue.run(tenantId, SHOP)).toMatchObject({ sent: 1 });
      expect(product.tags).toEqual(["edited"]);
    });

    it("G8: a save that was refused leaves no edit behind, and never removes one that was waiting", async () => {
      const { id } = await imported(1);
      await (await sync.noteEdit(tenantId, id, null))();
      expect(await edits()).toEqual([]);
      await sync.queueEdits(tenantId, [id], null);
      await (await sync.noteEdit(tenantId, id, null))();
      expect(await edits()).toEqual([{ status: "pending", open: true }]);
    });

    it("G9 (setup): a cost edit is sent, and a later one after it is queued again", async () => {
      await imported(1);
      const { setCost, sent, costs } = await costQueue();
      await setCost(1000);
      await costs.run(tenantId, SHOP);
      await setCost(2000);
      await costs.run(tenantId, SHOP);
      expect(sent).toEqual(["10.00", "20.00"]);
    });

    it.fails("G9: a cost changed again while the first one is being sent reaches Shopify", async () => {
      await imported(1);
      const { setCost, sent, costs } = await costQueue(async () => {
        if (sent.length === 1) await setCost(2000);
      });
      await setCost(1000);
      await costs.run(tenantId, SHOP);
      await costs.run(tenantId, SHOP);
      expect(sent).toEqual(["10.00", "20.00"]);
    });

    it("G11: with two servers, an older send that ends last does not overwrite a newer save", async () => {
      const { product, id } = await imported(1);
      // The "a sync is running" guard is memory of one process; a second copy of the module is a second server.
      vi.resetModules();
      const other = await import("../src/contexts/integration/integrations/shopify/product-sync");
      const secondServer = new other.ShopifyProductSync(pool, tokens, shopify.fetch);
      await tag(id, "older");
      shopify.intercept = async (call) => {
        if (call.op !== "syncProductFields") return null;
        shopify.intercept = null;
        await tag(id, "newer");
        // It has to wait: the lock is in the database, so every server sees it.
        expect(await secondServer.pushOrQueue(tenantId, id, null)).toBeNull();
        return null;
      };
      await sync.pushOrQueue(tenantId, id, null);
      expect(product.tags).toEqual(["older"]);
      expect(await edits()).toEqual([{ status: "pending", open: true }]);
      expect(await queue.run(tenantId, SHOP)).toMatchObject({ sent: 1 });
      await sync.runFullSync(tenantId, { full: true });
      expect(product.tags).toEqual(["newer"]);
      expect((await local()).tags).toEqual(["newer"]);
    });

    it.fails("G12: an edit still goes by itself after Shopify was down for five tries", async () => {
      const { product, id } = await imported(1);
      await tag(id, "edited");
      await sync.queueEdits(tenantId, [id], null);
      shopify.intercept = () => new Response("down", { status: 503 });
      for (let i = 0; i < 5; i += 1) {
        await due();
        await queue.run(tenantId, SHOP);
      }
      shopify.intercept = null;
      await due();
      await queue.run(tenantId, SHOP);
      expect(product.tags).toEqual(["edited"]);
    });

    it("G10: a variant added in Shopify just after a send is brought in by the next pull", async () => {
      const { product, id } = await imported(2);
      await tag(id, "edited");
      let sentAlready = false;
      shopify.intercept = (call) => {
        if (call.op === "syncProductFields") sentAlready = true;
        else if (sentAlready && call.op === "syncProductNode") {
          shopify.intercept = null;
          shopify.edit(product, (p) => p.variants.push(...manyVariants(1, "LATE")));
        }
        return null;
      };
      await sync.pushOrQueue(tenantId, id, null);
      await sync.runFullSync(tenantId, { full: true });
      expect((await local()).skus).toContain("LATE-0001");
    });
  });
});
