import { OperixPool } from "../src/infrastructure/supabase/pool";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PgProductStore, PgVariantStore } from "../src/contexts/catalog/catalog/pg-store";
import { PgCustomerStore } from "../src/contexts/customers/customers/pg-store";
import { PgOrderEventStore } from "../src/contexts/sales/orders/pg-order-event-store";
import { PgOrderStore } from "../src/contexts/sales/orders/pg-store";
import { OrderService } from "../src/contexts/sales/orders/service";
import { businessCurrencyReader } from "../src/contexts/platform/company/business-currency";

const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const tenant = "00000000-0000-4000-8000-000000001391";
const userId = "00000000-0000-4000-8000-000000001302";
const SINCE = "2000-01-01T00:00:00Z";

const pool = new OperixPool({ connectionString: databaseUrl });
const client = new Client({ connectionString: databaseUrl });
const store = new PgOrderStore(pool);
const events = new PgOrderEventStore(pool);
const service = new OrderService({ store, variants: new PgVariantStore(pool), businessCurrency: businessCurrencyReader(pool) });

async function cleanup() {
  for (const table of [
    "shopify_order_imports",
    "shipments",
    "order_events",
    "order_lines",
    "payments",
    "orders",
    "order_number_counters",
    "addresses",
    "customers",
    "variants",
    "products",
    "memberships",
  ]) {
    await client.query(`delete from ${table} where organization_id = $1`, [tenant]);
  }
  await client.query("delete from users where id = $1", [userId]);
  await client.query("delete from organizations where id = $1", [tenant]);
}

async function placeOrder(phone: string, priceMinor: number, sku: string): Promise<string> {
  const created = await service.createOrder(tenant, randomUUID(), {
    customer: { phone, fullName: `Customer ${phone.slice(-3)}` },
    address: { line1: "1 Test St", governorate: "Cairo" },
    lines: [{ sku, quantity: 1, unitPriceMinor: priceMinor, currency: "EGP" }],
    payment: { method: "cod" },
  });
  return created.result.order.id;
}

describe.skipIf(!runDbTests)("Order timeline events and list filters (DB)", () => {
  let skuA: string;
  let skuB: string;
  let paid: string;
  let refunded: string;
  let plain: string;

  beforeAll(async () => {
    await client.connect();
    await cleanup();
    await client.query("insert into organizations (id, slug, name) values ($1, 'timeline-a', 'Timeline Tenant')", [tenant]);
    await client.query("insert into users (id, email, full_name, password_hash) values ($1, 'sara@example.com', 'Sara', 'x')", [userId]);
    await client.query("insert into memberships (organization_id, user_id, role) values ($1, $2, 'owner')", [tenant, userId]);
    // Two products: one single-variant on sale, one with two variants and no compare-at price.
    const p1 = randomUUID();
    const p2 = randomUUID();
    await client.query(
      `insert into products (id, organization_id, kind, name_ar, name_en, status) values
         ($1, $3, 'simple', 'تيشيرت', 'Sale Tee', 'active'), ($2, $3, 'simple', 'بنطلون', 'Two Pants', 'active')`,
      [p1, p2, tenant],
    );
    skuA = `TL-A-${Date.now()}`;
    skuB = `TL-B-${Date.now()}`;
    await client.query(
      `insert into variants (id, organization_id, product_id, sku, price_minor, compare_at_price_minor, currency) values
         ($1, $4, $5, $2, 19999, 25000, 'EGP'),
         ($3, $4, $6, $7, 30000, null, 'EGP'),
         (gen_random_uuid(), $4, $6, $8, 32000, null, 'EGP')`,
      [randomUUID(), skuA, randomUUID(), tenant, p1, p2, skuB, `${skuB}-L`],
    );

    paid = await placeOrder("01011111111", 19999, skuA);
    refunded = await placeOrder("01022222222", 30000, skuB);
    plain = await placeOrder("01033333333", 30000, skuB);
    const imports = [
      [paid, "paid", 0, "Bosta"],
      [refunded, "partially_refunded", 5000, null],
    ] as const;
    for (const [orderId, financial, refundedMinor, tracking] of imports) {
      await client.query(
        `insert into shopify_order_imports (organization_id, shopify_order_id, status, order_id, payload, refunded_minor, tracking_company)
         values ($1, $2, 'imported', $3, $4::jsonb, $5, $6)`,
        [tenant, randomUUID(), orderId, JSON.stringify({ financial_status: financial }), refundedMinor, tracking],
      );
    }
  });

  afterAll(async () => {
    await cleanup();
    await client.end();
    await pool.end();
  });

  it("an order created in SATURN starts with one 'created' event from SATURN", async () => {
    const list = await events.list(tenant, plain, {});
    expect(list.map((e) => [e.fromStatus, e.toStatus, e.source, e.implied])).toEqual([[null, "pending", "system", false]]);
  });

  it("records who caused a change; a repeat of the same status writes nothing (retried webhook, two syncs)", async () => {
    await store.updateStatus(tenant, plain, "validated", { type: "user", id: userId });
    await store.updateStatus(tenant, plain, "validated", null, "again", { source: "shopify" });
    await store.updateStatus(tenant, plain, "cancelled", null, "Synced from Shopify (cancelled)", {
      source: "shopify",
      at: new Date(Date.now() + 3_600_000), // a time in the future is clamped to now
    });
    const list = await events.list(tenant, plain, {});
    expect(list.map((e) => [e.toStatus, e.source, e.actorType])).toEqual([
      ["pending", "system", null],
      ["validated", "user", "user"],
      ["cancelled", "shopify", null],
    ]);
    expect(list[1]!.actorName).toBe("Sara");
    expect(list[2]!.createdAt.getTime()).toBeGreaterThanOrEqual(list[0]!.createdAt.getTime());
  });

  it("a courier's later state marks the steps it walked through as implied, at the courier's time", async () => {
    await store.updateStatus(tenant, paid, "validated", { type: "user", id: userId });
    // Bosta's own time: after the order was placed, before SATURN hears of it.
    const placed = await client.query<{ created_at: Date }>("select created_at from orders where id = $1", [paid]);
    const reported = new Date(placed.rows[0]!.created_at.getTime() + 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    for (const [index, step] of (["confirmed", "allocated", "label_created", "shipped"] as const).entries()) {
      await store.updateStatus(tenant, paid, step, null, "Bosta: Picked up", {
        source: "carrier",
        at: reported,
        implied: index < 3,
      });
    }
    const list = await events.list(tenant, paid, {});
    const carrier = list.filter((e) => e.source === "carrier");
    expect(carrier.map((e) => [e.toStatus, e.implied])).toEqual([
      ["confirmed", true],
      ["allocated", true],
      ["label_created", true],
      ["shipped", false],
    ]);
    // Every step carries Bosta's time, not the moment SATURN wrote it.
    expect(carrier.every((e) => e.createdAt.getTime() === reported.getTime())).toBe(true);
    expect(carrier.every((e) => e.recordedAt!.getTime() > reported.getTime())).toBe(true);
  });

  it("filters orders by Shopify payment status, courier and team notes; the summary agrees", async () => {
    // Through the service, as the API calls it (it passes on only the filters it knows).
    const ids = async (filter: object) =>
      (await service.list(tenant, { since: SINCE, limit: 100, ...filter })).map((o) => o.id).sort();
    expect(await ids({ financialStatuses: ["paid"] })).toEqual([paid]);
    expect(await ids({ financialStatuses: ["refunded", "partially_refunded"] })).toEqual([refunded]);
    expect(await ids({ courier: "bosta" })).toEqual([paid]);
    expect(await ids({ courier: "none" })).toEqual([plain, refunded].sort());
    await events.addNote(tenant, refunded, "Call before delivery", false, { type: "user", id: userId });
    expect(await ids({ hasNote: true })).toEqual([refunded]);
    expect(await ids({ hasNote: false, courier: "none" })).toEqual([plain]);
    const summary = await service.summary(tenant, { since: SINCE, courier: "none" });
    expect(summary.statuses.reduce((n, s) => n + s.count, 0)).toBe(2);
  });

  it("the payment status follows Shopify when the sync refreshes it, not only the first import", async () => {
    await client.query(
      "update shopify_order_imports set financial_status = 'refunded' where organization_id = $1 and order_id = $2",
      [tenant, paid],
    );
    const list = await store.list(tenant, { since: SINCE, limit: 100, cursor: null, financialStatuses: ["paid"] } as never);
    expect(list).toHaveLength(0);
  });

  it("filters customers by cancelled / refunded orders, order count and average order value", async () => {
    const customers = new PgCustomerStore(pool);
    const phones = async (filter: object) =>
      (await customers.list(tenant, { limit: 100, ...filter } as never)).map((c) => c.phone).sort();
    expect(await phones({ hasCancelled: true })).toEqual(["+201033333333"]);
    expect(await phones({ hasRefunded: true })).toEqual(["+201011111111", "+201022222222"]);
    // Average order value counts only orders that weren't cancelled.
    expect(await phones({ minAvgMinor: 25000 })).toEqual(["+201022222222"]);
    expect(await phones({ maxAvgMinor: 25000 })).toEqual(["+201011111111"]);
    expect(await phones({ q: "0103333" })).toEqual(["+201033333333"]);
  });

  it("lists products with their price range, sale price and stock, and filters on them", async () => {
    const products = new PgProductStore(pool);
    const rows = await products.list(tenant, {});
    const byName = Object.fromEntries(rows.map((p) => [p.nameEn, p.summary]));
    expect(byName["Sale Tee"]).toMatchObject({ variantCount: 1, minPriceMinor: 19999, maxPriceMinor: 19999, compareAtMinor: 25000, currency: "EGP" });
    expect(byName["Two Pants"]).toMatchObject({ variantCount: 2, minPriceMinor: 30000, maxPriceMinor: 32000, compareAtMinor: null });
    const names = async (filter: object) => (await products.list(tenant, filter as never)).map((p) => p.nameEn).sort();
    expect(await names({ sale: "on" })).toEqual(["Sale Tee"]);
    expect(await names({ sale: "none" })).toEqual(["Two Pants"]);
    expect(await names({ variants: "multiple" })).toEqual(["Two Pants"]);
    expect(await names({ variants: "single", sale: "on", minPriceMinor: 19999, maxPriceMinor: 19999 })).toEqual(["Sale Tee"]);
    expect(await names({ maxUnits: 0 })).toEqual(["Sale Tee", "Two Pants"]);
  });
});
