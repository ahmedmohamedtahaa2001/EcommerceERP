import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PgVariantStore } from "../src/contexts/catalog/catalog/pg-store";
import { FinanceService } from "../src/contexts/finance/finance/service";
import type { AdminTokenManager } from "../src/contexts/integration/integrations/shopify/admin-token";
import { ShopifyOrderBackfill, toWebhookPayload } from "../src/contexts/integration/integrations/shopify/order-backfill";
import { ShopifyOrderSync } from "../src/contexts/integration/integrations/shopify/order-sync";
import { ShopifyService } from "../src/contexts/integration/integrations/shopify/service";
import { businessCurrencyReader } from "../src/contexts/platform/company/business-currency";
import { PgOrderEventStore } from "../src/contexts/sales/orders/pg-order-event-store";
import { PgOrderStore } from "../src/contexts/sales/orders/pg-store";
import { OrderService } from "../src/contexts/sales/orders/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";

const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const tenantId = "00000000-0000-4000-8000-00000000c7f1";
const DAY = 86_400_000;

const money = (minor: number) => ({ shopMoney: { amount: (minor / 100).toFixed(2) } });

interface Money {
  /** Before returns and refunds, after order edits (totalPriceSet). */
  original: number;
  /** After removed and refunded items and shipping (currentTotalPriceSet). */
  current: number;
  /** Money given back (totalRefundedSet). */
  refunded: number;
  shipping?: number;
  units?: number;
}

/** One order as the Admin API returns it: 3 items at 100.00 plus 50.00 shipping. */
function shopifyOrder(id: number, m: Money, over: Record<string, unknown> = {}) {
  const at = new Date(Date.now() - 2 * DAY).toISOString();
  const shipping = m.shipping ?? 5_000;
  return {
    id: `gid://shopify/Order/${id}`, name: `#${id}`, createdAt: at, updatedAt: new Date().toISOString(),
    email: null, phone: "01012345678", currencyCode: "EGP",
    displayFinancialStatus: m.refunded === 0 ? "PAID" : m.refunded >= m.original ? "REFUNDED" : "PARTIALLY_REFUNDED",
    currentSubtotalPriceSet: money(m.current - shipping), currentTotalDiscountsSet: money(0),
    currentShippingPriceSet: money(shipping), currentTotalTaxSet: money(0), currentTotalPriceSet: money(m.current),
    subtotalPriceSet: money(m.original - 5_000), totalDiscountsSet: money(0), totalShippingPriceSet: money(5_000),
    totalTaxSet: money(0), totalPriceSet: money(m.original), totalRefundedSet: money(m.refunded),
    cancelledAt: null as string | null, displayFulfillmentStatus: "UNFULFILLED", fulfillments: [],
    customer: { firstName: "Mona", lastName: "Ali", phone: "01012345678" },
    shippingAddress: { firstName: "Mona", lastName: "Ali", address1: "1 Nile St", address2: null, city: "Cairo", province: "Cairo", phone: "01012345678", zip: null, country: "Egypt" },
    billingAddress: null,
    lineItems: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ id: "gid://shopify/LineItem/1", sku: "REFUND-SKU", title: "Dress", quantity: 3, currentQuantity: m.units ?? 3, originalUnitPriceSet: money(10_000) }] },
    ...over,
  };
}

const PLACED: Money = { original: 35_000, current: 35_000, refunded: 0 };
type Order = ReturnType<typeof shopifyOrder>;

describe.skipIf(!runDbTests)("a Shopify refund is taken off once", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const orderStore = new PgOrderStore(pool);
  const orders = new OrderService({
    store: orderStore, variants: new PgVariantStore(pool),
    businessCurrency: businessCurrencyReader(pool), events: new PgOrderEventStore(pool),
  });
  const shopify = new ShopifyService(pool, orders);
  const tokens = { getAccessToken: async () => "test-token" } as unknown as AdminTokenManager;
  const finance = new FinanceService(pool);

  /** What Shopify answers now. */
  let store: Order[] = [];
  const fakeShopify = (async (_url: string, init: RequestInit) => {
    const { variables } = JSON.parse(String(init.body)) as { variables: { ids?: string[] } };
    const data = variables.ids
      ? { nodes: variables.ids.map((id) => store.find((o) => o.id === id) ?? null) }
      : { orders: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: store } };
    return new Response(JSON.stringify({ data }), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  const orderSync = new ShopifyOrderSync(pool, tokens, orderStore, { releaseForOrder: async () => ({}) } as never, fakeShopify);
  const backfill = new ShopifyOrderBackfill(pool, tokens, shopify, fakeShopify, orderSync);

  const sync = async (order: Order) => {
    store = [order];
    const report = await backfill.run(tenantId);
    expect(report.status, report.error ?? "").toBe("success");
  };
  const orderId = async (id: number) =>
    (await client.query<{ order_id: string }>(
      "select order_id from shopify_order_imports where organization_id = $1 and shopify_order_id = $2", [tenantId, String(id)],
    )).rows[0]!.order_id;
  /** Money kept, before product cost and fees. */
  const kept = async (id: number) => {
    const p = (await finance.orderProfit(tenantId, await orderId(id)))!;
    return { charged: p.revenueMinor, refunds: p.refundsMinor, kept: p.revenueMinor - p.refundsMinor, profit: p.profitMinor };
  };

  async function cleanup() {
    for (const table of [
      "sync_runs", "refunds", "exceptions", "order_events", "shopify_pending_writes", "shopify_order_imports", "shopify_connections",
      "order_lines", "payments", "orders", "order_number_counters", "addresses", "customers", "variants", "products",
    ]) await client.query(`delete from ${table} where organization_id = $1`, [tenantId]);
  }

  beforeAll(async () => {
    await client.connect();
    await cleanup();
    await client.query("delete from organizations where id = $1", [tenantId]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'refund-test', 'refund-test')", [tenantId]);
    await client.query(
      `insert into shopify_connections (organization_id, shop_domain, webhook_secret, active, auth_type, client_id, client_secret)
       values ($1, 'refund-test.myshopify.com', '', true, 'dev_dashboard', 'client-id', 'secret')`, [tenantId]);
  });
  afterAll(async () => {
    await cleanup();
    await client.query("delete from organizations where id = $1", [tenantId]);
    await client.end();
    await pool.end();
  });

  const cases: Array<[string, Money, number]> = [
    ["no refund", PLACED, 35_000],
    ["full refund", { original: 35_000, current: 0, refunded: 35_000, shipping: 0, units: 0 }, 0],
    ["one of three items refunded", { original: 35_000, current: 25_000, refunded: 10_000, units: 2 }, 25_000],
    ["shipping refunded", { original: 35_000, current: 30_000, refunded: 5_000, shipping: 0 }, 30_000],
    ["an amount with no item refunded", { original: 35_000, current: 35_000, refunded: 4_000 }, 31_000],
    ["the whole order refunded as an amount", { original: 35_000, current: 35_000, refunded: 35_000 }, 0],
    ["two refunds: an item, then an amount", { original: 35_000, current: 25_000, refunded: 12_000, units: 2 }, 23_000],
    ["an unpaid item taken off, no money moved", { original: 35_000, current: 25_000, refunded: 0, units: 2 }, 25_000],
    ["an item added by an edit, another refunded", { original: 45_000, current: 35_000, refunded: 10_000 }, 35_000],
  ];
  it.each(cases.map((c, i) => [c[0], c[1], c[2], 7100 + i] as const))("%s", async (_name, after, expected, id) => {
    await sync(shopifyOrder(id, PLACED));
    await sync(shopifyOrder(id, after));
    expect((await kept(id)).kept).toBe(expected);
    // The same order first seen after the refund ends the same.
    await sync(shopifyOrder(id + 100, after));
    expect((await kept(id + 100)).kept).toBe(expected);
  });

  it("refunded after delivery and cash collection: charged and given back both show", async () => {
    const delivered = { displayFulfillmentStatus: "FULFILLED", fulfillments: [{ displayStatus: "DELIVERED", createdAt: null, deliveredAt: null, updatedAt: null, trackingInfo: [] }] };
    await sync(shopifyOrder(7300, PLACED, delivered));
    await client.query("update payments set method = 'cod', status = 'pending_collection' where order_id = $1", [await orderId(7300)]);
    await sync(shopifyOrder(7300, { original: 35_000, current: 25_000, refunded: 10_000, units: 2 }, delivered));
    expect(await kept(7300)).toMatchObject({ charged: 35_000, refunds: 10_000, kept: 25_000 });
  });

  it("cancelled and refunded: out of the profit list", async () => {
    await sync(shopifyOrder(7310, PLACED));
    await sync(shopifyOrder(7310, { original: 35_000, current: 0, refunded: 35_000, shipping: 0, units: 0 }, { cancelledAt: new Date().toISOString() }));
    expect(await finance.orderProfit(tenantId, await orderId(7310))).toBeNull();
  });

  it("repeated webhooks, syncs, a late webhook and a full history walk change nothing", async () => {
    const before = shopifyOrder(7320, PLACED);
    const after = shopifyOrder(7320, { original: 35_000, current: 25_000, refunded: 10_000, units: 2 });
    await sync(before);
    await sync(after);
    const once = await kept(7320);
    expect(once).toMatchObject({ charged: 35_000, refunds: 10_000, kept: 25_000 });
    await sync(after);
    await shopify.importPayload(tenantId, toWebhookPayload(after as never)); // delivered again
    await shopify.importPayload(tenantId, toWebhookPayload(before as never)); // late copy from before the refund
    await Promise.all([sync(after), shopify.importPayload(tenantId, toWebhookPayload(before as never)), orderSync.applyPull(tenantId, "7320", after)]);
    await client.query("update shopify_connections set orders_history_before = null, orders_history_done = false where organization_id = $1", [tenantId]);
    await client.query("update shopify_order_imports set facts_checked_at = null where organization_id = $1", [tenantId]);
    await sync(after);
    expect(await kept(7320)).toEqual(once);
    const n = await client.query("select 1 from orders where organization_id = $1 and external_order_id = '7320'", [tenantId]);
    expect(n.rowCount).toBe(1);
  });

  it("a refund approved in SATURN and then made in Shopify counts once", async () => {
    await sync(shopifyOrder(7330, PLACED));
    await client.query("insert into refunds (organization_id, order_id, amount_minor, status) values ($1, $2, 10000, 'approved')", [tenantId, await orderId(7330)]);
    expect((await kept(7330)).kept).toBe(25_000);
    await sync(shopifyOrder(7330, { original: 35_000, current: 25_000, refunded: 10_000, units: 2 }));
    expect((await kept(7330)).kept).toBe(25_000);
  });

  it("an old import with no original total saved: never subtracted twice, exact after the next read", async () => {
    const amountOnly = shopifyOrder(7340, { original: 35_000, current: 35_000, refunded: 4_000 });
    await sync(amountOnly);
    await client.query("update shopify_order_imports set payload = payload - 'total_price' where organization_id = $1 and shopify_order_id = '7340'", [tenantId]);
    expect((await kept(7340)).kept).toBe(35_000); // can't be seen yet
    await sync(amountOnly);
    expect((await kept(7340)).kept).toBe(31_000);
  });

  it("an answer without the refunded amount keeps the one known", async () => {
    await sync(shopifyOrder(7350, { original: 35_000, current: 35_000, refunded: 4_000 }));
    await sync(shopifyOrder(7350, PLACED, { totalRefundedSet: null }));
    expect((await kept(7350)).kept).toBe(31_000);
  });
});
