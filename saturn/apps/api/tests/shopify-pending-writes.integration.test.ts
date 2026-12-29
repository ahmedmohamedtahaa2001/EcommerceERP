import { randomUUID } from "node:crypto";

import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MoneyPushBlockedError } from "../src/contexts/integration/integrations/shopify/currency-guard";
import { ShopifyPendingWrites } from "../src/contexts/integration/integrations/shopify/pending-writes";
import { guardShopifyWrites, mayWrite } from "../src/contexts/integration/integrations/shopify/write-guard";

const databaseUrl = process.env.DATABASE_URL;
const runDbTests = process.env.RUN_DB_TESTS === "1" && databaseUrl !== undefined;

const tenantId = "00000000-0000-4000-8000-00000000c7b1";
const SHOP = "edits-test.myshopify.com";

describe.skipIf(!runDbTests)("People's edits go to Shopify; background work does not", () => {
  const pool = new Pool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const userId = randomUUID();
  const ids = {
    customer: randomUUID(),
    address: randomUUID(),
    order: randomUUID(),
    product: randomUUID(),
    variant: randomUUID(),
    shopLocation: randomUUID(),
    ownLocation: randomUUID(),
  };

  /** Runs SQL as a signed-in person (the session SATURN opens for requests). */
  async function asUser<T>(work: () => Promise<T>): Promise<T> {
    await client.query("begin");
    await client.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: userId, role: "authenticated" })]);
    try {
      const out = await work();
      await client.query("commit");
      return out;
    } catch (error) {
      await client.query("rollback");
      throw error;
    }
  }

  async function queued() {
    const r = await client.query<{ kind: string; entity_id: string; detail: Record<string, unknown> }>(
      `select kind, entity_id, detail from shopify_pending_writes where organization_id = $1 and done_at is null order by created_at`,
      [tenantId],
    );
    return r.rows;
  }

  async function cleanup() {
    for (const table of [
      "shopify_pending_writes", "order_events", "shopify_order_imports", "orders", "addresses",
      "stock_movements", "variant_costs", "shopify_variant_links", "variants", "products",
      "customers", "locations", "shopify_connections",
    ]) {
      await client.query(`delete from ${table} where organization_id = $1`, [tenantId]);
    }
    await client.query("delete from organizations where id = $1", [tenantId]);
  }

  beforeAll(async () => {
    await client.connect();
    await cleanup();
    await client.query("insert into organizations (id, slug, name) values ($1, 'edits-test', 'edits-test')", [tenantId]);
    await client.query(
      `insert into shopify_connections (organization_id, shop_domain, webhook_secret, active, auth_type, client_id, client_secret)
       values ($1, $2, '', true, 'dev_dashboard', 'id', 'secret')`,
      [tenantId, SHOP],
    );
    await client.query(`insert into customers (id, organization_id, phone, full_name) values ($1, $2, '+201012345678', 'Old Name')`, [ids.customer, tenantId]);
    await client.query(`insert into addresses (id, organization_id, customer_id, line1) values ($1, $2, $3, 'x')`, [ids.address, tenantId, ids.customer]);
    await client.query(
      `insert into orders (id, organization_id, order_number, customer_id, address_id, status) values ($1, $2, 'ED-1', $3, $4, 'pending')`,
      [ids.order, tenantId, ids.customer, ids.address],
    );
    await client.query(
      `insert into shopify_order_imports (organization_id, shopify_order_id, status, payload, order_id) values ($1, '777', 'imported', '{}', $2)`,
      [tenantId, ids.order],
    );
    await client.query(`insert into products (id, organization_id, name_ar, name_en) values ($1, $2, 'p', 'p')`, [ids.product, tenantId]);
    await client.query(`insert into variants (id, organization_id, product_id, sku) values ($1, $2, $3, 'ED-SKU')`, [ids.variant, tenantId, ids.product]);
    await client.query(
      `insert into shopify_variant_links (organization_id, variant_id, shopify_variant_id, inventory_item_id, synced_at)
       values ($1, $2, 'gid://shopify/ProductVariant/1', 'gid://shopify/InventoryItem/55', now())`,
      [tenantId, ids.variant],
    );
    await client.query(
      `insert into locations (id, organization_id, type, name, code) values ($1, $3, 'warehouse', 'Shopify', 'SHOPIFY-9'), ($2, $3, 'warehouse', 'Own', 'WH-1')`,
      [ids.shopLocation, ids.ownLocation, tenantId],
    );
  });

  afterAll(async () => {
    await cleanup();
    await client.end();
    await pool.end();
  });

  it("queues nothing for Shopify pulls, carrier updates or the stock sync", async () => {
    // no signed-in session, no actor: what the sync and Bosta do
    await client.query(
      `insert into order_events (organization_id, order_id, event_type, from_status, to_status) values ($1, $2, 'status_changed', 'pending', 'cancelled')`,
      [tenantId, ids.order],
    );
    await client.query(`update customers set full_name = 'From Shopify' where id = $1`, [ids.customer]);
    await client.query(`insert into variant_costs (organization_id, variant_id, unit_cost_minor) values ($1, $2, 900)`, [tenantId, ids.variant]);
    await asUser(() =>
      // the stock sync, even when a person pressed "sync"
      client.query(
        `insert into stock_movements (organization_id, variant_id, location_id, delta, reason, reference, actor_type, actor_id)
         values ($1, $2, $3, 4, 'CORRECTION', 'shopify-stock-sync', 'user', $4)`,
        [tenantId, ids.variant, ids.shopLocation, userId],
      ),
    );
    expect(await queued()).toEqual([]);
  });

  it("queues a person's order status, stock count, customer edit and cost", async () => {
    await asUser(async () => {
      await client.query(
        `insert into order_events (organization_id, order_id, event_type, from_status, to_status, actor_type, actor_id)
         values ($1, $2, 'status_changed', 'pending', 'cancelled', 'user', $3)`,
        [tenantId, ids.order, userId],
      );
      await client.query(
        `insert into stock_movements (organization_id, variant_id, location_id, delta, reason, actor_type, actor_id)
         values ($1, $2, $3, -2, 'DAMAGE', 'user', $4), ($1, $2, $5, 7, 'FOUND', 'user', $4)`,
        [tenantId, ids.variant, ids.shopLocation, userId, ids.ownLocation],
      );
      await client.query(`update customers set full_name = 'New Name' where id = $1`, [ids.customer]);
      await client.query(`insert into variant_costs (organization_id, variant_id, unit_cost_minor) values ($1, $2, 1200)`, [tenantId, ids.variant]);
    });
    const rows = await queued();
    expect(rows.map((r) => r.kind).sort()).toEqual(["cost", "customer", "order", "stock"]);
    // only the Shopify location's movement, with its delta
    expect(rows.find((r) => r.kind === "stock")!.detail).toMatchObject({ delta: -2, location_id: ids.shopLocation });
  });

  it("sends each queued edit once, as that person's edit, and marks it done", async () => {
    const sent: Array<{ query: string; variables: Record<string, unknown> }> = [];
    const shopify = (async (_url: unknown, init?: RequestInit) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ data: { inventoryAdjustQuantities: { userErrors: [], inventoryAdjustmentGroup: { id: "g" } } } }));
    }) as unknown as typeof fetch;
    const guarded = guardShopifyWrites(shopify, mayWrite({} as NodeJS.ProcessEnv));
    const calls: string[] = [];
    const writes = new ShopifyPendingWrites(
      pool,
      { getAccessToken: async () => "token" },
      {
        orders: { push: async (_t, _s, only) => { calls.push(`order:${only?.join()}`); return { pushed: 1, failed: 0, errors: [] }; } },
        customers: { pushOne: async (_t, _s, id) => { calls.push(`customer:${id}`); return true; } },
        costs: { pushOne: async (_t, _s, id) => { calls.push(`cost:${id}`); return true; } },
      },
      guarded,
    );
    const report = await writes.run(tenantId, SHOP);
    expect(report).toMatchObject({ sent: 4, failed: 0 });
    expect(calls.sort()).toEqual([`cost:${ids.variant}`, `customer:${ids.customer}`, `order:${ids.order}`]);
    // stock goes as the same delta, at the Shopify location, with an idempotency key
    expect(sent).toHaveLength(1);
    expect(sent[0]!.variables).toMatchObject({
      input: { name: "available", changes: [{ delta: -2, inventoryItemId: "gid://shopify/InventoryItem/55", locationId: "gid://shopify/Location/9" }] },
    });
    expect(await queued()).toEqual([]);
    expect((await writes.run(tenantId, SHOP)).sent).toBe(0);
  });

  it("200 edits that must wait for the store's currency don't hold back a later one", async () => {
    await client.query(
      `insert into shopify_pending_writes (organization_id, kind, entity_id, detail, requested_by, created_at)
       select $1, 'cost', gen_random_uuid(), '{}', $2, now() - interval '1 hour' from generate_series(1, 200)`, [tenantId, userId]);
    await client.query(
      `insert into shopify_pending_writes (organization_id, kind, entity_id, detail, requested_by) values ($1, 'order', $2, '{}', $3)`, [tenantId, ids.order, userId]);
    let orders = 0;
    const writes = new ShopifyPendingWrites(pool, { getAccessToken: async () => "token" }, {
      orders: { push: async () => { orders += 1; return { pushed: 1, failed: 0, errors: [] }; } },
      costs: { pushOne: async () => { throw new MoneyPushBlockedError({ code: "push-currency-unknown", detail: "wait" }); } },
    });
    await writes.run(tenantId, SHOP);
    await writes.run(tenantId, SHOP);
    expect(orders).toBe(1);
    expect(await queued()).toHaveLength(200); // kept, not lost
    await client.query("delete from shopify_pending_writes where organization_id = $1", [tenantId]);
  });

  it("the stock of a new product is sent after the product, also when that must wait", async () => {
    const [product, variant] = [randomUUID(), randomUUID()];
    await client.query(`insert into products (id, organization_id, name_ar, name_en) values ($1, $2, 'n', 'n')`, [product, tenantId]);
    await client.query(`insert into variants (id, organization_id, product_id, sku) values ($1, $2, $3, 'ED-NEW')`, [variant, tenantId, product]);
    // As `pushOrQueue` leaves it: tried once already. Then the person enters the stock.
    await client.query(
      `insert into shopify_pending_writes (organization_id, kind, entity_id, detail, requested_by, created_at, last_attempt_at)
       values ($1, 'product', $2, '{}', $3, now() - interval '2 minutes', now() - interval '2 minutes')`, [tenantId, product, userId]);
    await client.query(
      `insert into shopify_pending_writes (organization_id, kind, entity_id, detail, requested_by, created_at)
       values ($1, 'stock', $2, $3::jsonb, $4, now() - interval '1 minute')`,
      [tenantId, variant, JSON.stringify({ delta: 7, location_id: ids.shopLocation }), userId]);
    const sent: string[] = [];
    let inShopify = false;
    let wrongCurrency = false;
    const writes = new ShopifyPendingWrites(pool, { getAccessToken: async () => "token" }, {
      products: { pushProduct: (async () => {
        if (wrongCurrency) throw new MoneyPushBlockedError({ code: "push-currency-mismatch", detail: "USD price" });
        if (!inShopify) throw new Error("Shopify is busy");
        sent.push("product");
        await client.query(
          `insert into shopify_variant_links (organization_id, variant_id, shopify_variant_id, inventory_item_id, synced_at)
           values ($1, $2, 'gid://shopify/ProductVariant/2', 'gid://shopify/InventoryItem/56', now())`, [tenantId, variant]);
        return { pushed: 1, problems: [] };
      }) as never },
    }, (async () => {
      sent.push("stock");
      return new Response(JSON.stringify({ data: { inventoryAdjustQuantities: { userErrors: [] } } }));
    }) as typeof fetch);
    await writes.run(tenantId, SHOP);
    expect(sent).toEqual([]);
    expect((await queued()).map((q) => q.kind).sort()).toEqual(["product", "stock"]);
    // Refused for its price: the person corrects it later, and the stock is still there.
    wrongCurrency = true;
    await client.query("update shopify_pending_writes set next_attempt_at = null where organization_id = $1", [tenantId]);
    await writes.run(tenantId, SHOP);
    await writes.run(tenantId, SHOP);
    expect((await queued()).map((q) => q.kind)).toEqual(["stock"]);
    wrongCurrency = false;
    inShopify = true;
    await client.query("insert into shopify_pending_writes (organization_id, kind, entity_id, detail, requested_by) values ($1, 'product', $2, '{}', $3)", [tenantId, product, userId]);
    await writes.run(tenantId, SHOP);
    await writes.run(tenantId, SHOP);
    expect(sent).toEqual(["product", "stock"]);
    expect(await queued()).toEqual([]);
    await client.query("delete from shopify_pending_writes where organization_id = $1", [tenantId]);
  });

  it("first stock at a Shopify location that doesn't stock the item: activates it there, then applies the change", async () => {
    await asUser(() =>
      client.query(
        `insert into stock_movements (organization_id, variant_id, location_id, delta, reason, actor_type, actor_id)
         values ($1, $2, $3, 5, 'FOUND', 'user', $4)`,
        [tenantId, ids.variant, ids.shopLocation, userId],
      ),
    );
    const sent: Array<{ query: string; variables: Record<string, unknown> }> = [];
    let adjusts = 0;
    const shopify = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, unknown> };
      sent.push(body);
      if (body.query.includes("inventoryActivate")) {
        return new Response(JSON.stringify({ data: { inventoryActivate: { userErrors: [], inventoryLevel: { id: "l" } } } }));
      }
      adjusts += 1;
      const userErrors = adjusts === 1
        ? [{ field: ["input"], message: "The specified inventory item is not stocked at the location.", code: "ITEM_NOT_STOCKED_AT_LOCATION" }]
        : [];
      return new Response(JSON.stringify({ data: { inventoryAdjustQuantities: { userErrors, inventoryAdjustmentGroup: null } } }));
    }) as unknown as typeof fetch;
    const writes = new ShopifyPendingWrites(pool, { getAccessToken: async () => "token" }, {}, guardShopifyWrites(shopify, mayWrite({} as NodeJS.ProcessEnv)));
    expect(await writes.run(tenantId, SHOP)).toMatchObject({ sent: 1, failed: 0 });
    expect(sent.map((b) => (b.query.includes("inventoryActivate") ? "activate" : "adjust"))).toEqual(["adjust", "activate", "adjust"]);
    expect(sent[1]!.variables).toEqual({ inventoryItemId: "gid://shopify/InventoryItem/55", locationId: "gid://shopify/Location/9" });
    // the retried change carries its own idempotency key and the same delta
    expect(sent[2]!.variables.key).not.toBe(sent[0]!.variables.key);
    expect(sent[2]!.variables).toMatchObject({ input: { changes: [{ delta: 5 }] } });
    expect(await queued()).toEqual([]);
  });

  it("a failing edit waits longer each time, shows as failed after 5 tries, and comes back on retry or a new edit", async () => {
    await asUser(() => client.query(`update customers set full_name = 'Edit That Fails' where id = $1`, [ids.customer]));
    let tries = 0;
    const writes = new ShopifyPendingWrites(pool, { getAccessToken: async () => "token" }, {
      customers: { pushOne: async () => { tries += 1; throw new Error("Shopify said no"); } },
    });
    const state = async () =>
      (await client.query<{ id: string; status: string; attempts: number; due: boolean }>(
        `select id, status, attempts, (next_attempt_at is null or next_attempt_at <= now()) as due
           from shopify_pending_writes where organization_id = $1 and kind = 'customer' and done_at is null`,
        [tenantId],
      )).rows[0]!;

    expect((await writes.run(tenantId, SHOP)).failed).toBe(1);
    expect(await state()).toMatchObject({ status: "pending", attempts: 1, due: false });
    // Not due yet: the next sync leaves it alone.
    await writes.run(tenantId, SHOP);
    expect(tries).toBe(1);

    for (let i = 0; i < 4; i += 1) {
      await client.query(`update shopify_pending_writes set next_attempt_at = now() - interval '1 second' where organization_id = $1`, [tenantId]);
      await writes.run(tenantId, SHOP);
    }
    const failed = await state();
    expect(failed).toMatchObject({ status: "failed", attempts: 5 });
    expect((await writes.openCounts(tenantId)).failed).toBe(1);
    expect((await writes.list(tenantId, { status: "failed" })).map((w) => w.id)).toEqual([failed.id]);

    // A person presses retry: it goes again at the next sync.
    expect(await writes.retry(tenantId, failed.id)).toBe(true);
    expect(await state()).toMatchObject({ status: "pending", attempts: 0, due: true });

    // Failing again to the end, then a new edit of the same customer revives it (no silent drop).
    for (let i = 0; i < 5; i += 1) {
      await client.query(`update shopify_pending_writes set next_attempt_at = null where organization_id = $1`, [tenantId]);
      await writes.run(tenantId, SHOP);
    }
    expect((await state()).status).toBe("failed");
    await asUser(() => client.query(`update customers set full_name = 'Edited Again' where id = $1`, [ids.customer]));
    expect(await state()).toMatchObject({ status: "pending", attempts: 0 });
  });
});
