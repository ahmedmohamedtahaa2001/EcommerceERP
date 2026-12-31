import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { PgVariantStore } from "../src/contexts/catalog/catalog/pg-store";
import type { AdminTokenManager } from "../src/contexts/integration/integrations/shopify/admin-token";
import { ShopifyOrderBackfill } from "../src/contexts/integration/integrations/shopify/order-backfill";
import { ShopifyOrderEdits } from "../src/contexts/integration/integrations/shopify/order-edits";
import { ShopifyOrderSync } from "../src/contexts/integration/integrations/shopify/order-sync";
import { ShopifyService } from "../src/contexts/integration/integrations/shopify/service";
import { cashToAsk } from "../src/contexts/finance/payments/deposits";
import { businessCurrencyReader } from "../src/contexts/platform/company/business-currency";
import { PgOrderEventStore } from "../src/contexts/sales/orders/pg-order-event-store";
import { PgOrderStore } from "../src/contexts/sales/orders/pg-store";
import { OrderService } from "../src/contexts/sales/orders/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { withOrg } from "../src/infrastructure/supabase/with-org";

/**
 * Orders larger than one page of Shopify's lists, and how far back the order
 * history goes: read whole or not taken at all, and never called complete
 * without proof. The store is an imitation; nothing leaves this computer.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const tenantId = "00000000-0000-4000-8000-00000000c7b2";
const SHOP = "long-orders.myshopify.com";
const HOUR = 3_600_000;

interface Line { id: string; sku: string; title: string; quantity: number; currentQuantity: number; originalUnitPriceSet: { shopMoney: { amount: string } } }
interface Order { id: number; createdAt: string; updatedAt: string; lines: Line[]; cancelledAt: string | null; fulfillments: Array<{ displayStatus: string }> }

const line = (n: number, quantity = 1): Line => ({
  id: `gid://shopify/LineItem/${n}`, sku: `LONG-${n}`, title: `Item ${n}`, quantity, currentQuantity: quantity,
  originalUnitPriceSet: { shopMoney: { amount: "10.00" } },
});
const order = (id: number, lines: number, ageHours: number): Order => ({
  id, lines: Array.from({ length: lines }, (_, i) => line(i + 1)), cancelledAt: null, fulfillments: [],
  createdAt: new Date(Date.now() - ageHours * HOUR).toISOString(), updatedAt: new Date(Date.now() - ageHours * HOUR).toISOString(),
});

type Variables = { cursor?: string | null; q?: string | null; sort?: string; reverse?: boolean; ids?: string[]; id?: string };
type Fault = "http" | "timeout" | "repeat" | "null" | "missing" | "changed";

describe.skipIf(!runDbTests)("orders longer than one page of Shopify's list", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const store = new PgOrderStore(pool);
  const orders = new OrderService({
    store, variants: new PgVariantStore(pool), businessCurrency: businessCurrencyReader(pool), events: new PgOrderEventStore(pool),
  });
  const shopify = new ShopifyService(pool, orders);
  const tokens = { getAccessToken: async () => "test-token" } as unknown as AdminTokenManager;

  let shop: Order[] = [];
  /** What goes wrong with the further pages of an order's items. */
  let faults = new Map<number, Fault>();
  let refuse: string | null = null;
  /** Without `read_all_orders` Shopify silently leaves older orders out. */
  let oldestVisible = 0;
  let calls: string[] = [];

  /** Payment fields of an order; without them it is a plain unpaid one. */
  const money = new Map<number, Record<string, unknown>>();

  const header = (o: Order) => ({
    id: `gid://shopify/Order/${o.id}`, name: `#${o.id}`, createdAt: o.createdAt, updatedAt: o.updatedAt, email: null, phone: "01012345678",
    currencyCode: "EGP", displayFinancialStatus: "PENDING", cancelledAt: o.cancelledAt, displayFulfillmentStatus: "UNFULFILLED",
    totalRefundedSet: { shopMoney: { amount: "0.00" } }, fulfillments: o.fulfillments.slice(0, 5).map((f) => ({ ...f, trackingInfo: [] })),
    currentTotalPriceSet: { shopMoney: { amount: (o.lines.length * 10).toFixed(2) } },
    customer: { firstName: "Mona", lastName: "Ali", phone: "01012345678" }, billingAddress: null,
    shippingAddress: { firstName: "Mona", lastName: "Ali", address1: "1 Nile St", city: "Cairo", province: "Cairo", phone: "01012345678", zip: null, country: "Egypt" },
    lineItems: { pageInfo: { hasNextPage: o.lines.length > 100, endCursor: "100" }, nodes: o.lines.slice(0, 100) },
    ...money.get(o.id),
  });

  const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fakeShopify = (async (_url: string, init: RequestInit) => {
    const { query, variables: v } = JSON.parse(String(init.body)) as { query: string; variables: Variables };
    const name = /(?:query|mutation) (\w+)/.exec(query)![1]!;
    calls.push(name);
    if (refuse && new RegExp(`\\b${refuse}\\b`).test(query)) {
      return answer({ data: null, errors: [{ message: `This app is not approved to use the ${refuse} field.` }] });
    }
    const visible = shop.filter((o) => Date.parse(o.createdAt) >= oldestVisible);
    if (name === "repairOrders") return answer({ data: { nodes: v.ids!.map((id) => { const o = visible.find((x) => id.endsWith(`/${x.id}`)); return o ? header(o) : null; }) } });
    if (name === "orderFulfillments") {
      const o = shop.find((x) => v.id!.endsWith(`/${x.id}`))!;
      return answer({ data: { order: { fulfillments: o.fulfillments.map((f) => ({ ...f, trackingInfo: [] })) } } });
    }
    if (name === "orderLines") {
      const o = shop.find((x) => v.id!.endsWith(`/${x.id}`))!;
      const from = Number(v.cursor);
      const page = { pageInfo: { hasNextPage: from + 250 < o.lines.length, endCursor: String(from + 250) }, nodes: o.lines.slice(from, from + 250) };
      switch (faults.get(o.id)) {
        case "http": return answer({}, 502);
        case "timeout": throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
        case "repeat": return answer({ data: { order: { updatedAt: o.updatedAt, lineItems: { ...page, pageInfo: { hasNextPage: true, endCursor: v.cursor } } } } });
        case "null": return answer({ data: { order: null } });
        case "missing": return answer({ data: { order: { updatedAt: o.updatedAt } } });
        case "changed": return answer({ data: { order: { updatedAt: new Date().toISOString(), lineItems: page } } });
        default: return answer({ data: { order: { updatedAt: o.updatedAt, lineItems: page } } });
      }
    }
    let rows = visible;
    const created = /created_at:<='([^']+)'/.exec(v.q ?? "");
    if (created) rows = rows.filter((o) => o.createdAt <= created[1]!);
    const updated = /updated_at:>='([^']+)'/.exec(v.q ?? "");
    if (updated) rows = rows.filter((o) => o.updatedAt >= updated[1]!);
    const key = v.sort === "CREATED_AT" ? "createdAt" : "updatedAt";
    rows = [...rows].sort((a, b) => a[key].localeCompare(b[key]) * (v.reverse ? -1 : 1));
    const start = Number(v.cursor ?? 0);
    return answer({ data: { orders: { pageInfo: { hasNextPage: start + 50 < rows.length, endCursor: String(start + 50) }, nodes: rows.slice(start, start + 50).map(header) } } });
  }) as unknown as typeof fetch;
  const orderSync = new ShopifyOrderSync(pool, tokens, store, { releaseForOrder: async () => ({}) } as never, fakeShopify);
  let backfill: ShopifyOrderBackfill;

  const one = async <T>(sql: string, params: unknown[] = []) => (await client.query(sql, [tenantId, ...params])).rows[0] as T;
  const saved = (id: number) => one<{ lines: number; distinct: number; orders: number }>(
    `select count(l.id)::int as lines, count(distinct l.sku)::int as distinct, count(distinct o.id)::int as orders
       from orders o left join order_lines l on l.order_id = o.id where o.organization_id = $1 and o.external_order_id = $2`, [String(id)]);
  const row = (id: number) => one<{ id: string; status: string; error_code: string | null; error_detail: string | null; attempts: number; n: number; phone: string; order_id: string | null }>(
    `select id, status, error_code, error_detail, attempts, order_id, jsonb_array_length(payload -> 'line_items') as n, payload ->> 'phone' as phone
       from shopify_order_imports where organization_id = $1 and shopify_order_id = $2`, [String(id)]);
  const link = (set: string) => client.query(`update shopify_connections set ${set} where organization_id = $1`, [tenantId]);
  const anHourLater = () => client.query("update shopify_order_imports set updated_at = now() - interval '2 hours' where organization_id = $1", [tenantId]);

  async function cleanup() {
    for (const table of [
      "exceptions", "order_events", "shopify_pending_writes", "shopify_order_imports", "shopify_connections", "shopify_stock_state",
      "shopify_variant_links", "order_lines", "payments", "orders", "order_number_counters", "addresses", "customers", "variants", "products", "locations",
    ]) await client.query(`delete from ${table} where organization_id = $1`, [tenantId]);
  }

  beforeAll(async () => {
    await client.connect();
    await cleanup();
    await client.query("delete from organizations where id = $1", [tenantId]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'long-orders', 'long-orders')", [tenantId]);
  });
  beforeEach(async () => {
    await cleanup();
    shop = []; faults = new Map(); refuse = null; oldestVisible = 0; calls = [];
    backfill = new ShopifyOrderBackfill(pool, tokens, shopify, fakeShopify, orderSync);
    await client.query(
      `insert into shopify_connections (organization_id, shop_domain, webhook_secret, active, auth_type, client_id, client_secret, token_scopes, orders_pulled_at)
       values ($1, $2, '', true, 'dev_dashboard', 'client-id', 'secret', 'read_orders,read_products', now() - interval '3 hours')`, [tenantId, SHOP]);
  });
  afterAll(async () => {
    await cleanup();
    await client.query("delete from organizations where id = $1", [tenantId]);
    await client.end();
    await pool.end();
  });

  it.each([[99, 0], [100, 0], [101, 1], [250, 1], [600, 2]])("an order of %i items is imported whole, with %i more calls", async (n, more) => {
    shop = [order(1, n, 1)];
    const report = await backfill.run(tenantId, { phase: "changes" });
    expect(report).toMatchObject({ status: "success", imported: 1, failed: 0, incomplete: [], error: null });
    expect(await saved(1)).toEqual({ lines: n, distinct: n, orders: 1 });
    expect(calls.filter((c) => c === "orderLines")).toHaveLength(more);
  });

  it.each<[Fault, RegExp]>([
    ["http", /502/], ["timeout", /timeout/], ["repeat", /no way to read the next page/], ["null", /stopped giving this order/],
    ["missing", /part of the answer was missing/], ["changed", /changed in Shopify/],
  ])("%s on the second page: nothing partial is kept, the rest goes on, and the retry reads Shopify again", async (fault, why) => {
    shop = [order(1, 3, 2.5), order(2, 260, 2), order(3, 3, 1)];
    faults.set(2, fault);
    const before = Date.now();
    const report = await backfill.run(tenantId, { phase: "changes" });
    expect(report).toMatchObject({ status: "success", imported: 2, failed: 1, incomplete: ["#2"] });
    expect(report.error).toMatch(/1 order\(s\) could not be read completely.*#2/);
    expect((await saved(2)).orders).toBe(0);
    expect((await saved(3)).lines).toBe(3);
    const held = await row(2);
    expect(held).toMatchObject({ status: "failed", error_code: "shopify-order-incomplete", n: 0, attempts: 1, phone: "01012345678" });
    expect(held.error_detail).toMatch(why);
    expect((await shopify.listHeld(tenantId)).imports.map((i) => i.shopifyOrderName)).toEqual(["#2"]);
    // The mark moved on: the order is found by its id, not by the change list.
    expect((await one<{ at: Date }>("select orders_pulled_at as at from shopify_connections where organization_id = $1")).at.getTime()).toBeGreaterThanOrEqual(before);

    // Still failing: counted, still visible, still without a partial order.
    await link("orders_pulled_at = now() + interval '1 hour'");
    await anHourLater();
    await backfill.run(tenantId, { phase: "changes" });
    expect(await row(2)).toMatchObject({ status: "failed", error_code: "shopify-order-incomplete", attempts: 2, n: 0 });

    faults.clear();
    await anHourLater();
    calls = [];
    expect((await backfill.run(tenantId, { phase: "changes" })).retried).toBe(1);
    expect(calls).toContain("repairOrders");
    expect(await row(2)).toMatchObject({ status: "imported", error_code: null });
    expect(await saved(2)).toEqual({ lines: 260, distinct: 260, orders: 1 });
    await shopify.retryImport(tenantId, held.id);
    expect(await saved(2)).toEqual({ lines: 260, distinct: 260, orders: 1 });
  });

  it("an order changed once while it is read is read again at once", async () => {
    shop = [order(1, 150, 1)];
    const flaky = (async (url: string, init: RequestInit) => {
      const first = String(init.body).includes("orderLines") && !calls.includes("orderLines");
      if (first) shop[0]!.updatedAt = new Date().toISOString();
      return fakeShopify(url, init);
    }) as typeof fetch;
    const report = await new ShopifyOrderBackfill(pool, tokens, shopify, flaky).run(tenantId, { phase: "changes" });
    expect(report).toMatchObject({ imported: 1, incomplete: [] });
    expect((await saved(1)).lines).toBe(150);
  });

  it("a field Shopify refuses is left out of the further pages and the read by id too", async () => {
    refuse = "currentQuantity";
    shop = [order(1, 120, 1)];
    const report = await backfill.run(tenantId, { phase: "changes" });
    expect(report).toMatchObject({ imported: 1, incomplete: [] });
    expect(report.error).toMatch(/not approved.*currentQuantity/);
    expect((await saved(1)).lines).toBe(120);
    expect(await backfill.run(tenantId, { phase: "history" })).toMatchObject({ status: "success", rechecked: 1 });

    // Refused only when the next page is asked for.
    await cleanupOrders();
    refuse = null;
    const late = (async (url: string, init: RequestInit) => {
      if (/query orderLines[\s\S]*currentQuantity/.test(String(init.body))) return answer({ data: null, errors: [{ message: "This app is not approved to use the currentQuantity field." }] });
      return fakeShopify(url, init);
    }) as typeof fetch;
    await link("orders_pulled_at = now() - interval '3 hours'");
    expect(await new ShopifyOrderBackfill(pool, tokens, shopify, late).run(tenantId, { phase: "changes" })).toMatchObject({ imported: 1, incomplete: [] });
    expect((await saved(1)).lines).toBe(120);
  });
  const cleanupOrders = async () => {
    for (const t of ["order_events", "shopify_order_imports", "order_lines", "payments", "orders"]) await client.query(`delete from ${t} where organization_id = $1`, [tenantId]);
  };

  it("an order already here keeps its items when a refresh is incomplete, still takes a cancellation, and is asked for again", async () => {
    shop = [order(1, 120, 1), order(2, 2, 1)];
    await backfill.run(tenantId, { phase: "changes" });
    await client.query("update shopify_order_imports set facts_checked_at = now() where organization_id = $1", [tenantId]);
    // An item more in Shopify, and the second page fails.
    shop[0]!.lines.push(line(121));
    shop[0]!.updatedAt = shop[1]!.updatedAt = new Date().toISOString();
    shop[1]!.lines.push(line(3));
    faults.set(1, "http");
    const report = await backfill.run(tenantId, { phase: "changes" });
    expect(report).toMatchObject({ status: "success", failed: 1, refreshed: 1, incomplete: ["#1"] });
    expect((await saved(1)).lines).toBe(120);
    expect((await saved(2)).lines).toBe(3);
    expect(await row(1)).toMatchObject({ status: "imported", n: 120 });
    // The next history step asks for it by id.
    faults.clear();
    expect(await backfill.run(tenantId, { phase: "history" })).toMatchObject({ rechecked: 1, incomplete: [] });
    expect((await saved(1)).lines).toBe(121);

    faults.set(1, "http");
    shop[0]!.cancelledAt = shop[0]!.updatedAt = new Date().toISOString();
    await backfill.run(tenantId, { phase: "changes" });
    expect((await one<{ status: string }>("select status from orders where organization_id = $1 and external_order_id = '1'")).status).toBe("cancelled");
    expect((await saved(1)).lines).toBe(121);
  });

  it("the sixth shipment counts: a delivery past the list's five is seen", async () => {
    shop = [order(1, 1, 1)];
    shop[0]!.fulfillments = [...Array.from({ length: 5 }, () => ({ displayStatus: "IN_TRANSIT" })), { displayStatus: "DELIVERED" }];
    await backfill.run(tenantId, { phase: "changes" });
    expect((await one<{ s: string }>("select shopify_status as s from shopify_order_imports where organization_id = $1")).s).toBe("delivered");
  });

  it("a page that breaks off keeps the mark of what was done; a repeated page cursor ends the run", async () => {
    shop = Array.from({ length: 120 }, (_, i) => order(i + 1, 1, 2.5 - i / 100));
    let page = 0;
    const breaks = (async (url: string, init: RequestInit) => {
      if (String(init.body).includes("query backfillOrders") && (page += 1) === 2) return answer({}, 502);
      return fakeShopify(url, init);
    }) as typeof fetch;
    const mark = async () => (await one<{ at: Date }>("select orders_pulled_at as at from shopify_connections where organization_id = $1")).at.toISOString();
    expect(await new ShopifyOrderBackfill(pool, tokens, shopify, breaks).run(tenantId, { phase: "changes" })).toMatchObject({ status: "failed", imported: 50 });
    expect(await mark()).toBe(shop[49]!.updatedAt);

    page = 0;
    const circles = (async (url: string, init: RequestInit) => {
      const r = await fakeShopify(url, init);
      if (!String(init.body).includes("query backfillOrders")) return r;
      if ((page += 1) > 5) throw new Error("read in circles");
      const body = (await r.json()) as { data: { orders: { pageInfo: object } } };
      body.data.orders.pageInfo = { hasNextPage: true, endCursor: "50" };
      return answer(body);
    }) as typeof fetch;
    expect((await new ShopifyOrderBackfill(pool, tokens, shopify, circles).run(tenantId, { phase: "changes" })).error).toMatch(/no way to read the next page/);
    expect(page).toBe(2);
  });

  it("orders that wait to be checked again are said to wait", async () => {
    shop = [order(1, 1, 1)];
    await backfill.run(tenantId, { phase: "changes" });
    expect(await backfill.run(tenantId, { phase: "history", recheckBudgetMs: 0 })).toMatchObject({ moreToRecheck: true, rechecked: 0 });
    expect(await backfill.run(tenantId, { phase: "history" })).toMatchObject({ moreToRecheck: false, rechecked: 1 });
  });

  describe("how far back the history goes", () => {
    const history = () => backfill.run(tenantId, { phase: "history" });
    const sixtyDays = () => (oldestVisible = Date.now() - 60 * 24 * HOUR);

    it("without read_all_orders it is limited; when the scope is granted it walks back to the first order by itself", async () => {
      shop = [order(1, 1, 1), order(2, 1, 24 * 50), order(3, 1, 24 * 400)];
      sixtyDays();
      const limited = await history();
      expect(limited).toMatchObject({ historyComplete: true, imported: 2, coverage: { verdict: "limited_60_days", access: "last_60_days", oldestReadAt: shop[1]!.createdAt } });
      expect(limited.coverage.finishedAt).not.toBeNull();
      // Same access: not walked again, and still not called complete.
      calls = [];
      expect((await history()).coverage.verdict).toBe("limited_60_days");
      expect(calls).not.toContain("backfillOrders");

      oldestVisible = 0;
      await link("token_scopes = 'read_all_orders read_orders'");
      expect(await history()).toMatchObject({ imported: 1, historyComplete: true, coverage: { verdict: "complete", access: "all", oldestReadAt: shop[2]!.createdAt } });
      expect((await saved(3)).orders).toBe(1);
      calls = [];
      expect((await history()).coverage.verdict).toBe("complete");
      expect(calls).not.toContain("backfillOrders");
      // Taken away later: what was read is still here.
      await link("token_scopes = 'read_orders'");
      expect((await history()).coverage.verdict).toBe("complete");
    });

    it("unknown scopes give no promise; part of the way is in progress; another store starts over", async () => {
      shop = Array.from({ length: 60 }, (_, i) => order(i + 1, 1, i + 1));
      await link("token_scopes = null");
      expect((await backfill.run(tenantId, { phase: "history", historyBudgetMs: 0 })).coverage).toMatchObject({ verdict: "in_progress", access: null, finishedAt: null });
      expect((await history()).coverage).toMatchObject({ verdict: "unknown", access: "unknown" });
      await link("token_scopes = 'read_orders'");
      expect((await history()).coverage.verdict).toBe("limited_60_days");
      await runSave("other-long-orders.myshopify.com");
      expect(await one("select orders_history_done as done, orders_history_access as access, orders_history_oldest_at as oldest, orders_pulled_at as pulled from shopify_connections where organization_id = $1"))
        .toEqual({ done: false, access: null, oldest: null, pulled: null });
    });
    it("history read first after linking: an order placed before the first full run is not lost", async () => {
      shop = [order(1, 1, 24)];
      await link("orders_pulled_at = null");
      expect((await history()).historyComplete).toBe(true);
      shop.push(order(2, 1, 0));
      await backfill.run(tenantId, { phase: "changes" });
      expect((await saved(2)).orders).toBe(1);
      // A history that was read without the mark is read again.
      await link("orders_pulled_at = null");
      shop.push(order(3, 1, 5));
      await backfill.run(tenantId, { phase: "changes" });
      expect((await history()).historyComplete).toBe(true);
      expect((await saved(3)).orders).toBe(1);
    });
    const runSave = (shopDomain: string) => shopify.saveConnection(tenantId, { shopDomain, webhookSecret: "a-signing-secret" } as never);
  });

  describe("sending to Shopify", () => {
    /** An imported order with SATURN's items, and what Shopify's side holds. */
    async function setUp(status: string, skus: string[]) {
      shop = [order(1, 1, 1)];
      await backfill.run(tenantId, { phase: "changes" });
      const { order_id } = await row(1);
      const product = (await client.query("insert into products (organization_id, name_ar, name_en) values ($1, 'p', 'p') returning id", [tenantId])).rows[0].id;
      await client.query("delete from order_lines where organization_id = $1", [tenantId]);
      await client.query(
        `with v as (insert into variants (organization_id, product_id, sku, price_minor, currency) select $1, $2, s, 1000, 'EGP' from unnest($3::text[]) s returning id, sku),
              k as (insert into shopify_variant_links (organization_id, variant_id, shopify_variant_id, inventory_item_id, synced_at)
                    select $1, id, 'gid://shopify/ProductVariant/' || sku, 'gid://shopify/InventoryItem/' || sku, now() from v)
         insert into order_lines (organization_id, order_id, variant_id, sku, quantity, unit_price_minor, currency) select $1, $4, id, sku, 1, 1000, 'EGP' from v`,
        [tenantId, product, skus, order_id]);
      await client.query("update orders set status = $2 where organization_id = $1", [tenantId, status]);
      return order_id!;
    }
    const paged = <T>(all: T[], cursor: string | null | undefined, size: number) => {
      const from = Number(cursor ?? 0);
      return { pageInfo: { hasNextPage: from + size < all.length, endCursor: String(from + size) }, nodes: all.slice(from, from + size) };
    };

    it("an edit sees the item on line 101: changed there, not added a second time", async () => {
      const orderId = await setUp("pending", ["S-101", "S-1"]);
      const remote = Array.from({ length: 360 }, (_, i) => ({ id: `gid://shopify/CalculatedLineItem/${i + 1}`, sku: `S-${i + 1}`, quantity: i < 1 ? 1 : i === 100 ? 2 : i === 359 ? 1 : 0, variant: null }));
      let broken = true;
      const sent: Array<{ name: string; v: Record<string, unknown> }> = [];
      const edits = new ShopifyOrderEdits(pool, tokens, (async (_u: string, init: RequestInit) => {
        const { query, variables: v } = JSON.parse(String(init.body)) as { query: string; variables: Record<string, string> };
        if (query.includes("orderEditBegin(")) return answer({ data: { orderEditBegin: { calculatedOrder: { id: "gid://shopify/CalculatedOrder/1", lineItems: paged(remote, null, 100) }, userErrors: [] } } });
        if (query.includes("saturnOrderEditLines")) return answer({ data: { node: broken ? null : { lineItems: paged(remote, v.cursor, 250) } } });
        const name = /(orderEdit\w+)\(/.exec(query)![1]!;
        sent.push({ name, v });
        return answer({ data: { [name]: { userErrors: [] } } });
      }) as typeof fetch);
      await expect(edits.sendLines(tenantId, SHOP, orderId)).rejects.toThrow(/could not be read completely/);
      expect(sent).toEqual([]);
      broken = false;
      expect(await edits.sendLines(tenantId, SHOP, orderId)).toBe(true);
      expect(sent).toEqual([
        { name: "orderEditSetQuantity", v: { id: "gid://shopify/CalculatedOrder/1", lineItemId: "gid://shopify/CalculatedLineItem/101", quantity: 1 } },
        { name: "orderEditSetQuantity", v: { id: "gid://shopify/CalculatedOrder/1", lineItemId: "gid://shopify/CalculatedLineItem/360", quantity: 0 } },
        { name: "orderEditCommit", v: { id: "gid://shopify/CalculatedOrder/1" } },
      ]);

      // SATURN's own list may be cut (imported before orders were read whole).
      await client.query("update shopify_order_imports set lines_partial = true where organization_id = $1", [tenantId]);
      sent.length = 0;
      await expect(edits.sendLines(tenantId, SHOP, orderId)).rejects.toThrow(/may not have all items/);
      expect(sent).toEqual([]);
      // Shopify's whole list ends that, also with the refused edit still waiting.
      await client.query("insert into shopify_pending_writes (organization_id, kind, entity_id) values ($1, 'order_lines', $2)", [tenantId, orderId]);
      await client.query("update shopify_order_imports set facts_checked_at = null where organization_id = $1", [tenantId]);
      shop = [order(1, 130, 1)];
      await backfill.run(tenantId, { phase: "history" });
      expect((await saved(1)).lines).toBe(130);
      expect((await one<{ p: boolean }>("select lines_partial as p from shopify_order_imports where organization_id = $1")).p).toBe(false);
    });

    it("12 parts, two places, 130 items in one part: all sent, one call a place, each unit off the baseline once; a lost answer is looked up", async () => {
      const skus = Array.from({ length: 130 }, (_, i) => `F-${i + 1}`);
      const orderId = await setUp("shipped", skus);
      const gid = (s: string) => `gid://shopify/ProductVariant/${s}`;
      for (const code of ["SHOPIFY-1", "SHOPIFY-2"]) {
        await client.query(
          `with l as (insert into locations (organization_id, code, name, type) values ($1, $2, $2, 'warehouse') returning id)
           insert into shopify_stock_state (organization_id, variant_id, location_id, last_quantity) select $1, v.id, l.id, 50 from l, variants v where v.organization_id = $1 and v.sku like 'F-%'`, [tenantId, code]);
      }
      const parts = Array.from({ length: 12 }, (_, i) => ({
        id: `gid://shopify/FulfillmentOrder/${i + 1}`, status: i === 0 ? "CLOSED" : "OPEN", place: i === 11 ? "2" : "1",
        lines: i === 1 ? skus.map((s, n) => ({ id: `gid://shopify/FulfillmentOrderLineItem/1-${n}`, remainingQuantity: 1, variant: { id: gid(s) } }))
          : [{ id: `gid://shopify/FulfillmentOrderLineItem/${i}`, remainingQuantity: 2, variant: { id: gid("F-130") } }],
      }));
      const sent: string[][] = [];
      const delivered: string[] = [];
      let neverArrives = true;
      let loseAnswer = true;
      let cutLines = true;
      let mute = false;
      let arrivesLate = false;
      const sync = new ShopifyOrderSync(pool, tokens, store, {} as never, (async (_u: string, init: RequestInit) => {
        const { query, variables: v } = JSON.parse(String(init.body)) as { query: string; variables: Record<string, unknown> & { cursor?: string | null } };
        if (query.includes("query fos(")) {
          const page = paged(parts, v.cursor, 10);
          return answer({ data: { order: { fulfillmentOrders: { ...page, nodes: page.nodes.map((p) => ({ id: p.id, status: p.status, assignedLocation: { location: { id: `gid://shopify/Location/${p.place}` } }, lineItems: paged(p.lines, null, 100) })) } } } });
        }
        if (query.includes("query foLines(")) return cutLines ? answer({}, 502) : answer({ data: { fulfillmentOrder: { lineItems: paged(parts.find((p) => p.id === v.id)!.lines, v.cursor, 250) } } });
        if (query.includes("query foStatus(")) return mute ? answer({}, 502) : answer({ data: { nodes: (v.ids as string[]).map((id) => ({ id, status: parts.find((p) => p.id === id)!.status })) } });
        if (query.includes("fulfillmentCreate(")) {
          const ids = (v.f as { lineItemsByFulfillmentOrder: Array<{ fulfillmentOrderId: string }> }).lineItemsByFulfillmentOrder.map((x) => x.fulfillmentOrderId);
          const mine = parts.filter((p) => ids.includes(p.id));
          if (new Set(mine.map((p) => p.place)).size > 1) return answer({ data: { fulfillmentCreate: { fulfillment: null, userErrors: [{ message: "All fulfillment orders must be assigned to the same location." }] } } });
          if (arrivesLate) { arrivesLate = false; for (const p of mine) p.status = "CLOSED"; return answer({ data: { fulfillmentCreate: { fulfillment: null, userErrors: [{ message: "Fulfillment order is closed." }] } } }); }
          if (neverArrives) { neverArrives = false; throw new TypeError("fetch failed"); }
          sent.push(ids);
          for (const p of mine) p.status = "CLOSED";
          if (loseAnswer) { loseAnswer = false; throw new DOMException("The operation was aborted due to timeout", "TimeoutError"); }
          return answer({ data: { fulfillmentCreate: { fulfillment: { id: `gid://shopify/Fulfillment/${sent.length}` }, userErrors: [] } } });
        }
        if (query.includes("fulfillmentEventCreate(")) { delivered.push((v.e as { fulfillmentId: string }).fulfillmentId); return answer({ data: { fulfillmentEventCreate: { userErrors: [] } } }); }
        // Twelve shipments, the newest cancelled.
        return answer({ data: { order: { fulfillments: Array.from({ length: 12 }, (_, i) => ({ id: `gid://shopify/Fulfillment/${i + 1}`, status: i === 11 ? "CANCELLED" : "SUCCESS", displayStatus: delivered.length ? "DELIVERED" : "FULFILLED", createdAt: new Date(1e12 + i * HOUR).toISOString() })) } } });
      }) as typeof fetch);
      const left = async (sku: string, code: string) => (await one<{ q: number }>(
        `select s.last_quantity as q from shopify_stock_state s join variants v on v.id = s.variant_id join locations l on l.id = s.location_id where s.organization_id = $1 and v.sku = $2 and l.code = $3`, [sku, code])).q;

      // Not all read: nothing sent, nothing lowered.
      expect(await sync.push(tenantId, SHOP, [orderId])).toMatchObject({ pushed: 0, failed: 1 });
      expect(sent).toEqual([]);
      expect(await left("F-1", "SHOPIFY-1")).toBe(50);
      cutLines = false;
      // Lost before it reached Shopify: the parts are still open there, so nothing is taken as sent.
      expect(await sync.push(tenantId, SHOP, [orderId])).toMatchObject({ pushed: 0, failed: 1, errors: ["fetch failed"] });
      expect(await left("F-1", "SHOPIFY-1")).toBe(50);
      expect(await sync.push(tenantId, SHOP, [orderId])).toMatchObject({ pushed: 1, failed: 0 });
      expect(sent.map((s) => s.length)).toEqual([10, 1]);
      expect([await left("F-1", "SHOPIFY-1"), await left("F-129", "SHOPIFY-1"), await left("F-130", "SHOPIFY-1"), await left("F-130", "SHOPIFY-2")]).toEqual([49, 49, 50 - 1 - 9 * 2, 48]);
      expect(await sync.push(tenantId, SHOP, [orderId])).toMatchObject({ pushed: 0, failed: 0 });
      expect(sent).toHaveLength(2);

      // Delivered: the newest shipment that counts, once.
      await client.query("update orders set status = 'delivered' where id = $1", [orderId]);
      await sync.push(tenantId, SHOP, [orderId]);
      expect(delivered).toEqual(["gid://shopify/Fulfillment/11"]);
      await client.query("update shopify_order_imports set pushed_status = null, shopify_status = 'fulfilled' where organization_id = $1", [tenantId]);
      await sync.push(tenantId, SHOP, [orderId]);
      expect(delivered).toHaveLength(1);

      // The answer and the question after it are both lost: not sent again before Shopify has said, then counted once.
      const attempts = async () => (await client.query("select asked_at from shopify_shipping_attempts where organization_id = $1", [tenantId])).rowCount;
      expect(await attempts()).toBe(0);
      const again = async () => {
        await client.query("update orders set status = 'shipped' where id = $1", [orderId]);
        await client.query("update shopify_order_imports set pushed_status = null, shopify_status = null where organization_id = $1", [tenantId]);
        parts[11]!.status = "OPEN";
        loseAnswer = true; mute = true;
        expect(await sync.push(tenantId, SHOP, [orderId])).toMatchObject({ pushed: 0, failed: 1 });
      };
      await again();
      expect([await attempts(), await left("F-130", "SHOPIFY-2"), sent.length]).toEqual([1, 48, 3]);
      expect((await sync.push(tenantId, SHOP, [orderId])).errors[0]).toMatch(/has not said yet/);
      expect(sent).toHaveLength(3);
      mute = false;
      expect(await sync.push(tenantId, SHOP, [orderId])).toMatchObject({ pushed: 1, failed: 0 });
      expect([await attempts(), await left("F-130", "SHOPIFY-2"), sent.length]).toEqual([0, 46, 3]);
      await sync.settleAttempts(tenantId, SHOP);
      expect(await left("F-130", "SHOPIFY-2")).toBe(46);

      // The same, but the order has moved on before anybody asked.
      await again();
      await client.query("update shopify_order_imports set shopify_status = 'fulfilled' where organization_id = $1", [tenantId]);
      mute = false;
      await sync.push(tenantId, SHOP, []);
      expect([await attempts(), await left("F-130", "SHOPIFY-2")]).toEqual([0, 44]);

      // Never arrived: kept while it may be on its way, then forgotten without counting.
      parts[11]!.status = "OPEN";
      await client.query("insert into shopify_shipping_attempts (organization_id, order_id, location_gid, fulfillment_order_ids, units) values ($1, $2, 'gid://shopify/Location/2', $3, $4)", [tenantId, orderId, [parts[11]!.id], JSON.stringify({ [gid("F-130")]: 2 })]);
      await sync.settleAttempts(tenantId, SHOP);
      expect(await attempts()).toBe(1);
      await client.query("update shopify_shipping_attempts set asked_at = now() - interval '6 minutes' where organization_id = $1", [tenantId]);
      await sync.settleAttempts(tenantId, SHOP);
      expect([await attempts(), await left("F-130", "SHOPIFY-2")]).toEqual([0, 44]);

      // Refused, because the first try arrived meanwhile: that is a yes, counted once.
      const open = async () => {
        await client.query("update shopify_order_imports set pushed_status = null, shopify_status = null where organization_id = $1", [tenantId]);
        parts[11]!.status = "OPEN";
      };
      await open(); arrivesLate = true;
      expect(await sync.push(tenantId, SHOP, [orderId])).toMatchObject({ pushed: 1, failed: 0 });
      expect([await attempts(), await left("F-130", "SHOPIFY-2")]).toEqual([0, 42]);

      // A part Shopify holds is not sent, and not written down as sent.
      await open(); parts[11]!.status = "ON_HOLD";
      const before = sent.length;
      expect(await sync.push(tenantId, SHOP, [orderId])).toMatchObject({ pushed: 0, failed: 1, errors: [expect.stringContaining("Release it in Shopify")] });
      expect(sent).toHaveLength(before);
      parts[11]!.status = "OPEN";
      expect(await sync.push(tenantId, SHOP, [orderId])).toMatchObject({ pushed: 1 });
    });
  });

  it("marks the old program undid between the migration and its replacement are made up for", async () => {
    shop = [order(1, 120, 1), order(2, 120, 1)];
    faults.set(2, "http");
    await backfill.run(tenantId, { phase: "changes" });
    faults.clear();
    // Cut at 100 by the old program, which also ticked it off.
    await client.query("delete from order_lines where organization_id = $1 and sku in ('LONG-101', 'LONG-120')", [tenantId]);
    await client.query("update shopify_order_imports set lines_partial = true, facts_checked_at = now() - interval '21 hours' where organization_id = $1 and shopify_order_id = '1'", [tenantId]);
    // Tried without its items by the old program.
    await client.query("update shopify_order_imports set error_code = 'shopify-no-items' where organization_id = $1 and shopify_order_id = '2'", [tenantId]);
    await backfill.run(tenantId, { phase: "history" });
    expect((await saved(1)).lines).toBe(120);
    expect(await shopify.retryImport(tenantId, (await row(2)).id)).toMatchObject({ status: "imported" });
    expect((await saved(2)).lines).toBe(120);
  });

  it("an order marked only to be sure keeps the items a person changed", async () => {
    shop = [order(1, 60, 1)];
    await backfill.run(tenantId, { phase: "changes" });
    const { order_id } = await row(1);
    await client.query("delete from order_lines where organization_id = $1 and sku = 'LONG-7'", [tenantId]);
    await client.query("insert into shopify_pending_writes (organization_id, kind, entity_id) values ($1, 'order_lines', $2)", [tenantId, order_id]);
    await client.query("update shopify_order_imports set lines_partial = true, facts_checked_at = null where organization_id = $1", [tenantId]);
    await backfill.run(tenantId, { phase: "history" });
    expect((await saved(1)).lines).toBe(59);
    expect(await one("select lines_partial as p from shopify_order_imports where organization_id = $1")).toEqual({ p: false });
  });

  it("items only noted never pass a cut order off as whole: the refused edit does not go out later", async () => {
    shop = [order(1, 100, 1)];
    await backfill.run(tenantId, { phase: "changes" });
    const { order_id } = await row(1);
    const again = async () => {
      await client.query("update shopify_order_imports set facts_checked_at = null where organization_id = $1", [tenantId]);
      await backfill.run(tenantId, { phase: "history" });
    };
    const partial = async () => (await one<{ p: boolean }>("select lines_partial as p from shopify_order_imports where organization_id = $1")).p;
    const notes = async () => (await one<{ n: number }>("select count(*)::int as n from order_events where organization_id = $1 and note like 'Shopify now has%'")).n;
    await client.query("update shopify_order_imports set lines_partial = true where organization_id = $1", [tenantId]);
    await client.query("update orders set status = 'validated' where organization_id = $1", [tenantId]);
    shop = [order(1, 130, 1)];
    await again(); await again();
    expect([(await saved(1)).lines, await partial(), await notes()]).toEqual([100, true, 1]);
    // A person takes one item out; the edit waits.
    await client.query("update orders set status = 'on_hold' where organization_id = $1", [tenantId]);
    await client.query("delete from order_lines where organization_id = $1 and sku = 'LONG-7'", [tenantId]);
    await client.query("insert into shopify_pending_writes (organization_id, kind, entity_id) values ($1, 'order_lines', $2)", [tenantId, order_id]);
    await again();
    expect([(await saved(1)).lines, await partial()]).toEqual([130, false]);
  });

  it("a total left out while a person's items wait is taken once they are settled, without a new change in Shopify", async () => {
    shop = [order(1, 1, 1)];
    await backfill.run(tenantId, { phase: "changes" });
    const { order_id } = await row(1);
    const total = async () => (await one<{ t: number }>("select total_minor as t from orders where organization_id = $1")).t;
    const real = await total();
    await client.query("update orders set total_minor = 1 where organization_id = $1", [tenantId]);
    await client.query("insert into shopify_pending_writes (organization_id, kind, entity_id) values ($1, 'order_lines', $2)", [tenantId, order_id]);
    await backfill.run(tenantId, { phase: "changes" });
    await backfill.run(tenantId, { phase: "history" });
    expect(await total()).toBe(1);
    await client.query("update shopify_pending_writes set done_at = now(), status = 'skipped' where organization_id = $1", [tenantId]);
    shop = [];
    const byId = order(1, 1, 1);
    shop = [byId];
    await link("orders_pulled_at = now() + interval '1 hour'");
    await backfill.run(tenantId, { phase: "history" });
    expect(await total()).toBe(real);
  });

  it("a deposit read with the order comes off the cash only when switched on, and one that arrives after the parcel asks a person", async () => {
    const amount = (n: number) => ({ shopMoney: { amount: n.toFixed(2) } });
    const paid = (received: number, status: string) => ({ displayFinancialStatus: status, totalReceivedSet: amount(received), totalOutstandingSet: amount(50 - received), totalCapturableSet: amount(0) });
    const due = (id: number) => one<{ method: string; amount: number; prepaid: number }>(
      "select p.method, p.amount_minor as amount, p.prepaid_minor as prepaid from payments p join orders o on o.id = p.order_id where p.organization_id = $1 and o.external_order_id = $2", [String(id)]);
    const read = async (id: number) => {
      shop.find((o) => o.id === id)!.updatedAt = new Date().toISOString();
      return backfill.run(tenantId, { phase: "changes" });
    };
    try {
      shop = [order(1, 5, 1), order(2, 5, 1)];
      money.set(1, paid(20, "PARTIALLY_PAID"));
      money.set(2, paid(0, "PENDING"));
      await read(1);
      expect(await due(1)).toMatchObject({ prepaid: 0 });
      const off = await due(2);
      expect(off).toEqual({ method: "cod", amount: 5000, prepaid: 0 });

      await client.query("insert into tenant_settings (organization_id, key, value) values ($1, 'payments.shopify_deposits', '{\"enabled\": true}') on conflict (organization_id, key) do update set value = excluded.value", [tenantId]);
      for (let i = 0; i < 2; i++) { await read(1); expect(await due(1)).toEqual({ method: "cod", amount: 3000, prepaid: 2000 }); }
      // Paid in full before it left: nothing to collect.
      money.set(1, paid(50, "PAID"));
      await read(1);
      expect(await due(1)).toEqual({ method: "prepaid", amount: 5000, prepaid: 0 });

      // On its way with 50 to collect; then 20 is paid in the shop. The courier's amount stays and a person is asked, once.
      await client.query("update orders set status = 'shipped' where organization_id = $1 and external_order_id = '2'", [tenantId]);
      money.set(2, paid(20, "PARTIALLY_PAID"));
      await read(2); await read(2);
      expect(await due(2)).toEqual(off);
      expect((await client.query("select reason_code, status from exceptions where organization_id = $1", [tenantId])).rows).toEqual([{ reason_code: "PAID_AFTER_PARCEL", status: "open" }]);
    } finally {
      money.clear();
      await client.query("delete from tenant_settings where organization_id = $1", [tenantId]);
    }
  });

  it("the migration tells existing stores and orders honestly", async () => {
    const sql = readFileSync(new URL("../../../supabase/migrations/20270107000200_order_history_coverage.sql", import.meta.url), "utf8");
    await client.query("begin");
    try {
      // On copies of the tables as they were, so nobody else waits for a lock.
      await client.query(`create schema coverage_test; set local search_path = coverage_test, public;
        create table coverage_test.shopify_connections (like public.shopify_connections including defaults);
        create table coverage_test.shopify_order_imports (like public.shopify_order_imports including defaults);
        alter table coverage_test.shopify_connections drop column orders_history_finished_at, drop column orders_history_access, drop column orders_history_oldest_at;
        alter table coverage_test.shopify_order_imports drop column lines_partial;`);
      const add = (domain: string, done: boolean, scopes: string | null) => client.query(
        `insert into shopify_connections (organization_id, shop_domain, webhook_secret, orders_history_done, orders_history_before, token_scopes) values (gen_random_uuid(), $1, '', $2, '2026-10-01', $3)`, [domain, done, scopes]);
      await add("a", true, "read_orders, read_products");
      await add("b", true, null);
      await add("c", true, "read_all_orders,read_orders");
      await add("d", false, "read_orders");
      const lines = (n: number) => JSON.stringify({ id: "1", name: "#1", phone: "01012345678", updated_at: "2026-12-01T00:00:00Z", line_items: Array.from({ length: n }, () => ({ quantity: 1, price: "1" })) });
      for (const [id, status, payload] of [["1", "imported", lines(100)], ["2", "imported", lines(3)], ["3", "failed", lines(100)], ["4", "failed", lines(2)], ["5", "imported", "{}"]]) {
        await client.query(`insert into shopify_order_imports (organization_id, shopify_order_id, status, payload, facts_checked_at) values ($1, $2, $3, $4, now())`, [tenantId, id, status, payload]);
      }
      await client.query(sql);
      await client.query(sql); // twice is the same as once
      expect((await client.query("select shop_domain as d, orders_history_access as a, orders_history_finished_at as f, orders_history_oldest_at is not null as o from shopify_connections order by 1")).rows).toEqual([
        { d: "a", a: "last_60_days", f: null, o: true }, { d: "b", a: "unknown", f: null, o: true }, { d: "c", a: "unknown", f: null, o: true }, { d: "d", a: null, f: null, o: true },
      ]);
      expect((await client.query("select shopify_order_id as id, lines_partial as p, facts_checked_at is null as again, error_code as e, payload ->> 'phone' as phone, payload ? 'updated_at' as u, jsonb_array_length(payload -> 'line_items_seen') as seen from shopify_order_imports order by 1")).rows).toEqual([
        { id: "1", p: true, again: true, e: null, phone: "01012345678", u: true, seen: null }, { id: "2", p: false, again: false, e: null, phone: "01012345678", u: true, seen: null },
        { id: "3", p: false, again: false, e: "shopify-order-incomplete", phone: "01012345678", u: false, seen: 100 }, { id: "4", p: false, again: false, e: null, phone: "01012345678", u: true, seen: null },
        { id: "5", p: false, again: false, e: null, phone: null, u: false, seen: null },
      ]);
    } finally {
      await client.query("rollback");
    }
  });

  describe("money of an order SATURN has", () => {
    const amount = (value: string) => ({ shopMoney: { amount: value } });
    const paid = (received: string, rest: string, word: string) =>
      ({ displayFinancialStatus: word, totalReceivedSet: amount(received), totalOutstandingSet: amount(rest), totalCapturableSet: amount("0.00") });
    const known = () => one<{ word: string; received: number; total: number }>(
      `select i.financial_status as word, i.received_minor::int as received, o.total_minor::int as total
         from shopify_order_imports i join orders o on o.id = i.order_id where i.organization_id = $1 and i.shopify_order_id = '901'`);
    const pull = () => { shop[0]!.updatedAt = new Date().toISOString(); return backfill.run(tenantId, { phase: "changes" }); };

    beforeEach(async () => {
      shop = [order(901, 5, 3)];
      money.set(901, paid("0.00", "50.00", "PENDING"));
      await backfill.run(tenantId, { phase: "changes" });
      expect(await known()).toMatchObject({ word: "pending", received: 0, total: 5_000 });
    });
    afterEach(() => { money.delete(901); });

    it.each([false, true])("figures that could not be saved: the word is, nothing is sent with old figures, and they are asked for again (deposits on: %s)", async (on) => {
      if (on) await client.query("insert into tenant_settings (organization_id, key, value) values ($1, 'payments.shopify_deposits', '{\"enabled\": true}')", [tenantId]);
      const id = (await row(901)).order_id!;
      const parcel = () => withOrg(pool, tenantId, (c) => cashToAsk(c, tenantId, id));
      expect(await parcel()).toEqual({ kind: "ask", codMinor: 5_000 });
      await client.query(`create function test_no_money() returns trigger language plpgsql as $f$ begin
        if new.organization_id = '${tenantId}' and new.received_minor is distinct from old.received_minor then raise exception 'canceling statement due to lock timeout'; end if; return new; end $f$`);
      await client.query("create trigger test_no_money before update on shopify_order_imports for each row execute function test_no_money()");
      try {
        // Part paid, paid more, paid in full: each time the figures stay behind.
        for (const [received, rest, word] of [["20.00", "30.00", "PARTIALLY_PAID"], ["50.00", "0.00", "PAID"]] as const) {
          money.set(901, paid(received, rest, word));
          await pull();
          expect(await known()).toMatchObject({ word: word.toLowerCase(), received: 0 });
          expect((await parcel()).kind).toBe("refused");
        }
      } finally {
        await client.query("drop trigger test_no_money on shopify_order_imports");
        await client.query("drop function test_no_money()");
      }
      // Made by hand meanwhile: the payment is still noticed.
      await client.query("update orders set status = 'shipped' where id = $1", [id]);
      await pull();
      expect(await known()).toMatchObject({ word: "paid", received: 5_000 });
      expect((await client.query("select reason_code from exceptions where organization_id = $1 and status = 'open'", [tenantId])).rows).toEqual([{ reason_code: "PAID_AFTER_PARCEL" }]);
      if (on) await client.query("delete from tenant_settings where organization_id = $1", [tenantId]);
    });

    it("the old total does not come back while a person's items wait to be sent", async () => {
      await client.query("update orders set total_minor = 7000, subtotal_minor = 7000 where organization_id = $1", [tenantId]);
      await client.query(
        `insert into shopify_pending_writes (organization_id, kind, entity_id)
         select $1, 'order_lines', id from orders where organization_id = $1`, [tenantId]);
      await pull();
      expect(await known()).toMatchObject({ total: 7_000 });
      await client.query("update shopify_pending_writes set done_at = now(), status = 'succeeded' where organization_id = $1", [tenantId]);
      await pull();
      expect(await known()).toMatchObject({ total: 5_000 });
    });
  });
});
