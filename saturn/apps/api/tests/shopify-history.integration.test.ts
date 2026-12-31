import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AuditWriter } from "../src/contexts/platform/audit/types";
import type { EventBus } from "../src/infrastructure/realtime/event-bus";
import { INTERRUPTED_REASON, SyncService } from "../src/contexts/integration/sync/sync-service";

import { PgVariantStore } from "../src/contexts/catalog/catalog/pg-store";
import type { AdminTokenManager } from "../src/contexts/integration/integrations/shopify/admin-token";
import { ShopifyOrderBackfill } from "../src/contexts/integration/integrations/shopify/order-backfill";
import { ShopifyService } from "../src/contexts/integration/integrations/shopify/service";
import { PgOrderEventStore } from "../src/contexts/sales/orders/pg-order-event-store";
import { PgOrderStore } from "../src/contexts/sales/orders/pg-store";
import { OrderService } from "../src/contexts/sales/orders/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { businessCurrencyReader } from "../src/contexts/platform/company/business-currency";

const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const tenantId = "00000000-0000-4000-8000-00000000c7a1";
const SHOP = "history-test.myshopify.com";
const DAY = 86_400_000;
const TOTAL = 120;

/** 120 Shopify orders, one every 12 hours going back from now. */
const now = Date.now();
const shopifyOrders = Array.from({ length: TOTAL }, (_, i) => {
  const createdAt = new Date(now - (i + 1) * 12 * 3_600_000).toISOString();
  return {
    id: `gid://shopify/Order/${9000 + i}`,
    name: `#${9000 + i}`,
    createdAt,
    updatedAt: createdAt,
    email: null,
    phone: "01012345678",
    currencyCode: "EGP",
    displayFinancialStatus: "PENDING",
    currentSubtotalPriceSet: { shopMoney: { amount: "100.00" } },
    currentTotalDiscountsSet: { shopMoney: { amount: "10.00" } },
    currentShippingPriceSet: { shopMoney: { amount: "50.00" } },
    currentTotalTaxSet: { shopMoney: { amount: "0.00" } },
    currentTotalPriceSet: { shopMoney: { amount: "140.00" } },
    cancelledAt: null,
    displayFulfillmentStatus: "UNFULFILLED",
    totalRefundedSet: { shopMoney: { amount: "0.00" } },
    fulfillments: [],
    customer: { firstName: "Mona", lastName: "Ali", phone: "01012345678" },
    shippingAddress: {
      firstName: "Mona", lastName: "Ali", address1: "1 Nile St", city: "Cairo",
      province: "Cairo", phone: "01012345678", zip: null, country: "Egypt",
    },
    billingAddress: null,
    lineItems: {
      pageInfo: { hasNextPage: false, endCursor: null },
      nodes: [{ id: "gid://shopify/LineItem/1", sku: "HIST-SKU", title: "Old dress", quantity: 1, originalUnitPriceSet: { shopMoney: { amount: "100.00" } } }],
    },
  };
});

/** Answers the order query the way Shopify does: search, sort, pages of 50. */
const requests: Array<{ q: string | null; sort: string; reverse: boolean }> = [];
const byIdRequests: string[][] = [];
const fakeShopify = (async (_url: string, init: RequestInit) => {
  const { variables } = JSON.parse(String(init.body)) as {
    variables: { cursor: string | null; q: string | null; sort: string; reverse: boolean; ids?: string[] };
  };
  if (variables.ids) {
    byIdRequests.push(variables.ids);
    const nodes = variables.ids.map((id) => shopifyOrders.find((o) => o.id === id) ?? null);
    return new Response(JSON.stringify({ data: { nodes } }), { status: 200, headers: { "content-type": "application/json" } });
  }
  requests.push({ q: variables.q, sort: variables.sort, reverse: variables.reverse });
  let rows = [...shopifyOrders];
  const created = /created_at:<='([^']+)'/.exec(variables.q ?? "");
  if (created) rows = rows.filter((o) => o.createdAt <= created[1]!);
  const updated = /updated_at:>='([^']+)'/.exec(variables.q ?? "");
  if (updated) rows = rows.filter((o) => o.updatedAt >= updated[1]!);
  const key = variables.sort === "CREATED_AT" ? "createdAt" : "updatedAt";
  rows.sort((a, b) => a[key].localeCompare(b[key]) * (variables.reverse ? -1 : 1));
  const start = variables.cursor ? Number(variables.cursor) : 0;
  const nodes = rows.slice(start, start + 50);
  const end = start + nodes.length;
  return new Response(
    JSON.stringify({
      data: { orders: { pageInfo: { hasNextPage: end < rows.length, endCursor: String(end) }, nodes } },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}) as unknown as typeof fetch;

describe.skipIf(!runDbTests)("Shopify order history, newest first", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const orders = new OrderService({
    store: new PgOrderStore(pool),
    variants: new PgVariantStore(pool), businessCurrency: businessCurrencyReader(pool),
    events: new PgOrderEventStore(pool),
  });
  const shopify = new ShopifyService(pool, orders);
  const tokens = { getAccessToken: async () => "test-token" } as unknown as AdminTokenManager;
  const backfill = new ShopifyOrderBackfill(pool, tokens, shopify, fakeShopify);

  async function cleanup() {
    for (const table of [
      "sync_runs", "order_events", "shopify_order_imports", "shopify_connections", "order_lines", "payments",
      "orders", "order_number_counters", "addresses", "customers", "variants", "products",
    ]) {
      await client.query(`delete from ${table} where organization_id = $1`, [tenantId]);
    }
  }

  beforeAll(async () => {
    await client.connect();
    await cleanup();
    await client.query("delete from organizations where id = $1", [tenantId]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'history-test', 'history-test')", [tenantId]);
    await client.query(
      `insert into shopify_connections
         (organization_id, shop_domain, webhook_secret, active, auth_type, client_id, client_secret)
       values ($1, $2, '', true, 'dev_dashboard', 'client-id', 'secret')`,
      [tenantId, SHOP],
    );
  });

  afterAll(async () => {
    await cleanup();
    await client.query("delete from organizations where id = $1", [tenantId]);
    await client.end();
    await pool.end();
  });

  it("a store with unread history is pending; a run closes runs a restart left 'running'", async () => {
    const sync = new SyncService({
      pool,
      events: { publish: async () => {}, changed: () => {} } as unknown as EventBus,
      audit: { record: async () => {} } as unknown as AuditWriter,
    });
    expect(await sync.historyPendingTenants()).toContain(tenantId);
    await client.query(
      `insert into sync_runs (id, organization_id, trigger, status, started_at)
       values (gen_random_uuid(), $1, 'scheduled', 'running', now() - interval '5 minutes')`,
      [tenantId],
    );
    await sync.run(tenantId, "manual", null);
    const left = await client.query<{ status: string; error: string | null }>(
      `select status, error from sync_runs where organization_id = $1 order by started_at`,
      [tenantId],
    );
    expect(left.rows[0]).toMatchObject({ status: "interrupted", error: INTERRUPTED_REASON });
    expect(left.rows.filter((r) => r.status === "running")).toHaveLength(0);
    await client.query("delete from sync_runs where organization_id = $1", [tenantId]);
  });

  it("first sync imports the newest page, dated as in Shopify, and remembers where it stopped", async () => {
    let progress = 0;
    const report = await backfill.run(tenantId, { historyBudgetMs: 0, onProgress: () => (progress += 1) });
    expect(report).toMatchObject({ status: "success", imported: 50, failed: 0, historyComplete: false });
    expect(report.historyFrom).toBe(shopifyOrders[49]!.createdAt);
    expect(progress).toBe(1);
    // No change pass on the first sync; history newest first.
    expect(requests).toEqual([{ q: null, sort: "CREATED_AT", reverse: true }]);

    const newest = await client.query<{ created_at: Date }>(
      `select o.created_at from orders o where o.organization_id = $1 and o.external_order_id = '9000'`,
      [tenantId],
    );
    expect(newest.rows[0]!.created_at.toISOString()).toBe(shopifyOrders[0]!.createdAt);
  });

  it("later syncs read changes, then continue back until all history is in, without duplicates", async () => {
    requests.length = 0;
    const report = await backfill.run(tenantId);
    expect(report).toMatchObject({ status: "success", failed: 0, historyComplete: true, historyFrom: null });
    expect(report.imported).toBe(TOTAL - 50);
    expect(requests[0]).toMatchObject({ sort: "UPDATED_AT", reverse: false });
    expect(requests.at(-1)).toMatchObject({ sort: "CREATED_AT", reverse: true });

    const count = await client.query<{ n: number }>(
      `select count(*)::int as n from orders where organization_id = $1`,
      [tenantId],
    );
    expect(count.rows[0]!.n).toBe(TOTAL);
  });

  it("a finished history is not read again", async () => {
    requests.length = 0;
    await backfill.run(tenantId);
    expect(requests.every((r) => r.sort === "UPDATED_AT")).toBe(true);
  });

  it("an order imported with the wrong date or total gets Shopify's on the history walk", async () => {
    await client.query(
      `update orders set created_at = now(), total_minor = 10000 where organization_id = $1 and external_order_id = '9100'`,
      [tenantId],
    );
    await client.query(
      `update shopify_connections set orders_history_before = null, orders_history_done = false where organization_id = $1`,
      [tenantId],
    );
    await backfill.run(tenantId);
    const fixed = await client.query<{ created_at: Date; total_minor: number; shipping_fee_minor: number }>(
      `select created_at, total_minor, shipping_fee_minor from orders where organization_id = $1 and external_order_id = '9100'`,
      [tenantId],
    );
    expect(fixed.rows[0]!.created_at.toISOString()).toBe(shopifyOrders[100]!.createdAt);
    expect(fixed.rows[0]).toMatchObject({ total_minor: 14_000, shipping_fee_minor: 5_000 });
  });

  it("an order whose status cannot be taken is asked for once a run, until it works", async () => {
    let fails = true;
    let asked = 0;
    const own = Object.create(backfill, { orderSync: { value: { applyPull: async (_t: string, id: string) => {
      if (id !== "9115") return false;
      asked += 1;
      if (fails) throw new Error("no answer from the database");
      return true;
    } } } }) as typeof backfill;
    const open = async () => (await client.query("select facts_checked_at from shopify_order_imports where organization_id = $1 and shopify_order_id = '9115'", [tenantId])).rows[0].facts_checked_at === null;
    await client.query("update shopify_order_imports set facts_checked_at = null where organization_id = $1 and shopify_order_id = '9115'", [tenantId]);
    await own.run(tenantId);
    expect([asked, await open()]).toEqual([1, true]);
    fails = false;
    await own.run(tenantId);
    expect([asked, await open()]).toEqual([2, false]);
  });

  it("an order showing its import time takes the time it was placed, without walking history again", async () => {
    // e.g. imported this morning by a version that did not keep order dates
    await client.query(
      `update orders set created_at = now(), total_minor = 1 where organization_id = $1 and external_order_id = '9110'`,
      [tenantId],
    );
    await client.query(
      `update shopify_order_imports set facts_checked_at = null where organization_id = $1 and shopify_order_id = '9110'`,
      [tenantId],
    );
    byIdRequests.length = 0;
    requests.length = 0;
    const report = await backfill.run(tenantId);
    expect(report.rechecked).toBe(1);
    expect(byIdRequests).toEqual([["gid://shopify/Order/9110"]]);
    expect(requests.every((q) => q.sort === "UPDATED_AT")).toBe(true); // history stays done
    const fixed = await client.query<{ created_at: Date; total_minor: number }>(
      `select created_at, total_minor from orders where organization_id = $1 and external_order_id = '9110'`,
      [tenantId],
    );
    expect(fixed.rows[0]!.created_at.toISOString()).toBe(shopifyOrders[110]!.createdAt);
    expect(fixed.rows[0]!.total_minor).toBe(14_000);
    // checked once: the next sync asks for nothing by id
    byIdRequests.length = 0;
    await backfill.run(tenantId);
    expect(byIdRequests).toEqual([]);
  });

  it("summary and list read one date window, exactly", async () => {
    const since = new Date(now - 10 * DAY).toISOString();
    const inWindow = shopifyOrders.filter((o) => o.createdAt >= since).length;
    const summary = await orders.summary(tenantId, { since });
    expect(summary.currency).toBe("EGP");
    expect(summary.statuses.reduce((n, s) => n + s.count, 0)).toBe(inWindow);
    // Shopify's total (100 − 10 discount + 50 shipping), not the line sum.
    expect(summary.statuses.reduce((n, s) => n + s.totalMinor, 0)).toBe(inWindow * 14_000);

    const page = await orders.list(tenantId, { since, limit: 100 });
    expect(page).toHaveLength(inWindow);
    const found = await orders.list(tenantId, { search: "#9005", limit: 10 });
    expect(found.map((o) => o.externalOrderId)).toEqual(["9005"]);
    const byPhone = await orders.summary(tenantId, { search: "0101234" });
    expect(byPhone.statuses.reduce((n, s) => n + s.count, 0)).toBe(TOTAL);
  });
});
