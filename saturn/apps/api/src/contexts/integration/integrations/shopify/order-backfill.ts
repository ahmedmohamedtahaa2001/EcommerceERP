import { withOrg } from "../../../../infrastructure/supabase/with-org";
import type { Pool } from "pg";


import { ShopifyAdminAuthError } from "./admin-auth";
import { AdminTokenManager } from "./admin-token";
import { mapShopifyOrder, orderAmounts, type ShopifyOrderPayload } from "./inbound";
import type { ShopifyOrderSync } from "./order-sync";
import type { ShopifyService } from "./service";
import { ShopifySettingsError } from "./service";

const API_VERSION = "2026-01";
const PAGE_SIZE = 50;
/** Most changed orders one sync reads (the rest resume next sync). */
const MAX_CHANGED = 1000;
/** How long one sync may spend walking back through order history. */
const HISTORY_BUDGET_MS = 90_000;
/** Orders asked for by id in one request (each carries its lines, so as many as a list page). */
const REPAIR_BATCH = 50;
/** How long one sync may spend re-checking orders' dates and money. */
const REPAIR_BUDGET_MS = 120_000;

const running = new Set<string>();

/** A failed order import is retried automatically at most this many times. */
const FAILED_IMPORT_MAX_ATTEMPTS = 10;
/** Failed imports retried per run. */
const FAILED_IMPORT_BATCH = 20;

export interface OrderBackfillReport {
  status: "success" | "failed";
  fetched: number;
  imported: number;
  failed: number;
  /** SATURN orders moved forward because of what Shopify says. */
  statusUpdates: number;
  /** Orders whose date and money were re-checked against Shopify by id. */
  rechecked: number;
  /** Earlier failed imports tried again this run (see `retryFailedImports`). */
  retried?: number;
  /** Imported orders whose address or items were brought in line with Shopify. */
  refreshed: number;
  /** True once every older order has been read at least once. */
  historyComplete: boolean;
  /** Orders placed on or after this date are in SATURN (null: none yet). */
  historyFrom: string | null;
  error: string | null;
  finishedAt: string;
}

export interface OrderBackfillOptions {
  /** Called after each page, so consoles can show orders as they arrive. */
  onProgress?: () => void;
  /** Overrides the history time budget (tests). */
  historyBudgetMs?: number;
  /**
   * Which part to run. The sync runs "changes" early (new and changed orders,
   * failed imports) and "history" (older orders, date re-checks) as its last
   * step, so a long history import never delays stock, order status or
   * deliveries. Default "all" (manual import, tests).
   */
  phase?: "changes" | "history" | "all";
}

interface GqlAddress {
  firstName: string | null;
  lastName: string | null;
  address1: string | null;
  address2?: string | null;
  city: string | null;
  province: string | null;
  phone: string | null;
  zip: string | null;
  country: string | null;
}

type GqlMoney = { shopMoney: { amount: string } } | null | undefined;

interface GqlOrder {
  updatedAt?: string;
  createdAt?: string;
  currentSubtotalPriceSet?: GqlMoney;
  currentTotalDiscountsSet?: GqlMoney;
  currentShippingPriceSet?: GqlMoney;
  currentTotalTaxSet?: GqlMoney;
  currentTotalPriceSet?: GqlMoney;
  subtotalPriceSet?: GqlMoney;
  totalDiscountsSet?: GqlMoney;
  totalShippingPriceSet?: GqlMoney;
  totalTaxSet?: GqlMoney;
  totalPriceSet?: GqlMoney;
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  currencyCode: string;
  displayFinancialStatus: string | null;
  customer: { firstName: string | null; lastName: string | null; phone: string | null } | null;
  shippingAddress: GqlAddress | null;
  billingAddress: GqlAddress | null;
  cancelledAt?: string | null;
  displayFulfillmentStatus?: string | null;
  totalRefundedSet?: { shopMoney: { amount: string } } | null;
  fulfillments?: Array<{
    displayStatus: string | null;
    createdAt?: string | null;
    deliveredAt?: string | null;
    updatedAt?: string | null;
    trackingInfo: Array<{ number: string | null; company: string | null }>;
  }>;
  lineItems: {
    nodes: Array<{
      sku: string | null;
      title: string;
      quantity: number;
      /** After order edits, removals and refunds (0: no longer in the order). */
      currentQuantity?: number;
      originalUnitPriceSet: { shopMoney: { amount: string } };
    }>;
  };
}

/** Every order field SATURN reads, for the list pages and the date repair. */
const ORDER_FIELDS = `
        id updatedAt createdAt name email phone currencyCode displayFinancialStatus
        currentSubtotalPriceSet { shopMoney { amount } }
        currentTotalDiscountsSet { shopMoney { amount } }
        currentShippingPriceSet { shopMoney { amount } }
        currentTotalTaxSet { shopMoney { amount } }
        currentTotalPriceSet { shopMoney { amount } }
        subtotalPriceSet { shopMoney { amount } }
        totalDiscountsSet { shopMoney { amount } }
        totalShippingPriceSet { shopMoney { amount } }
        totalTaxSet { shopMoney { amount } }
        totalPriceSet { shopMoney { amount } }
        cancelledAt displayFulfillmentStatus
        totalRefundedSet { shopMoney { amount } }
        fulfillments(first: 5) { displayStatus createdAt deliveredAt updatedAt trackingInfo(first: 3) { number company } }
        customer { firstName lastName phone }
        shippingAddress { firstName lastName address1 address2 city province phone zip country }
        billingAddress { firstName lastName address1 address2 city province phone zip country }
        lineItems(first: 100) {
          nodes { sku title quantity currentQuantity originalUnitPriceSet { shopMoney { amount } } }
        }
`;

const ORDERS_QUERY = `
  query backfillOrders($cursor: String, $q: String, $sort: OrderSortKeys!, $reverse: Boolean!) {
    orders(first: ${PAGE_SIZE}, after: $cursor, sortKey: $sort, reverse: $reverse, query: $q) {
      pageInfo { hasNextPage endCursor }
      nodes {${ORDER_FIELDS}}
    }
  }
`;

/** The same fields for orders asked for by id (the date and money repair). */
const ORDERS_BY_ID_QUERY = `
  query repairOrders($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on Order {${ORDER_FIELDS}}
    }
  }
`;

function address(a: GqlAddress | null) {
  if (!a) return null;
  return {
    first_name: a.firstName ?? null,
    last_name: a.lastName ?? null,
    address1: a.address1 ?? null,
    address2: a.address2 ?? null,
    city: a.city ?? null,
    province: a.province ?? null,
    phone: a.phone ?? null,
    zip: a.zip ?? null,
    country: a.country ?? null,
  };
}

/**
 * Where the next incremental pull starts. A complete pass marks the run's
 * start; a pass cut off at MAX_CHANGED marks the last order processed (the
 * pull reads oldest change first), so nothing in between is skipped.
 */
export function pullMark(complete: boolean, startedAt: Date, lastUpdatedAt: string | null): Date | null {
  if (complete) return startedAt;
  return lastUpdatedAt ? new Date(lastUpdatedAt) : null;
}

/** Which orders one page request reads, and in which order. */
interface PageQuery {
  q: string | null;
  sort: "UPDATED_AT" | "CREATED_AT";
  reverse: boolean;
}

/** State of one import run (never shared between businesses or runs). */
interface RunState {
  query: string;
  skipped: string[];
}

const NOT_APPROVED = /not approved to use the (\w+) field/i;

/**
 * Removes one field Shopify refused (protected customer data the app is not
 * approved for) from the query, plus any selection block left empty.
 */
export function withoutField(query: string, field: string): string {
  let next = query.replace(new RegExp(`(?<![\\w$])${field}(?![\\w(])`, "g"), "");
  for (;;) {
    const pruned = next.replace(/\b\w+\s*\{\s*\}/g, "");
    if (pruned === next) return next;
    next = pruned;
  }
}

/**
 * The items the order holds now, as the Shopify admin shows them: lines
 * removed or swapped in an order edit (current quantity 0) are left out.
 * When nothing is left (a cancelled or fully refunded order), the original
 * items are kept, so the order still shows what was bought. Pure, for tests.
 */
export function currentLines<T extends { quantity: number; currentQuantity?: number }>(items: readonly T[]): T[] {
  const now = items
    .map((item) => (item.currentQuantity === undefined ? item : { ...item, quantity: item.currentQuantity }))
    .filter((item) => item.quantity > 0);
  return now.length > 0 ? now : [...items];
}

/** GraphQL order → the webhook body shape the existing importer reads. */
export function toWebhookPayload(order: GqlOrder): ShopifyOrderPayload {
  const numericId = order.id.slice(order.id.lastIndexOf("/") + 1);
  return {
    id: numericId,
    created_at: order.createdAt ?? null,
    updated_at: order.updatedAt ?? null,
    current_subtotal_price: order.currentSubtotalPriceSet?.shopMoney.amount ?? null,
    current_total_discounts: order.currentTotalDiscountsSet?.shopMoney.amount ?? null,
    current_total_tax: order.currentTotalTaxSet?.shopMoney.amount ?? null,
    current_total_price: order.currentTotalPriceSet?.shopMoney.amount ?? null,
    total_shipping_price_set: { shop_money: { amount: order.currentShippingPriceSet?.shopMoney.amount ?? null } },
    subtotal_price: order.subtotalPriceSet?.shopMoney.amount ?? null,
    total_discounts: order.totalDiscountsSet?.shopMoney.amount ?? null,
    total_tax: order.totalTaxSet?.shopMoney.amount ?? null,
    total_price: order.totalPriceSet?.shopMoney.amount ?? null,
    original_shipping_price: order.totalShippingPriceSet?.shopMoney.amount ?? null,
    cancelled_at: order.cancelledAt ?? null,
    name: order.name,
    email: order.email ?? null,
    phone: order.phone ?? null,
    currency: order.currencyCode,
    financial_status: order.displayFinancialStatus?.toLowerCase() ?? null,
    line_items: currentLines(order.lineItems.nodes).map((item) => ({
      sku: item.sku,
      title: item.title,
      quantity: item.quantity,
      price: item.originalUnitPriceSet.shopMoney.amount,
    })),
    shipping_address: address(order.shippingAddress),
    billing_address: address(order.billingAddress),
    customer: order.customer
      ? {
          first_name: order.customer.firstName ?? null,
          last_name: order.customer.lastName ?? null,
          phone: order.customer.phone ?? null,
        }
      : null,
  };
}

/**
 * Pulls the connected store's existing orders into the ERP, newest first.
 * Each order goes through the same importer as the live webhook, so reruns
 * never duplicate and failed orders can be retried from the imports list.
 */
export class ShopifyOrderBackfill {
  constructor(
    private readonly pool: Pool,
    private readonly tokens: AdminTokenManager,
    private readonly shopify: ShopifyService,
    private readonly fetchImpl: typeof fetch = fetch,
    /** When set, Shopify's order status (cancelled, fulfilled…) is applied too. */
    private readonly orderSync?: ShopifyOrderSync,
  ) {}

  /**
   * One sync's order work, in two passes:
   *
   * 1. Changes: orders Shopify changed since the last sync (10 minutes of
   *    overlap), oldest change first, so status, refunds and new orders stay
   *    exact. Skipped on the very first sync, whose history pass reads it all.
   * 2. History: newest order first, walking back in time within a time
   *    budget; where it stopped is saved, so the next sync goes further back
   *    (today, then this week, this month… until the first order). Consoles
   *    refresh after each page, so recent orders appear within seconds.
   */
  async run(tenantId: string, options: OrderBackfillOptions = {}): Promise<OrderBackfillReport> {
    if (running.has(tenantId)) {
      throw new ShopifySettingsError("An order import is already running.");
    }
    running.add(tenantId);
    const report: OrderBackfillReport = {
      status: "failed",
      fetched: 0,
      imported: 0,
      failed: 0,
      statusUpdates: 0,
      rechecked: 0,
      refreshed: 0,
      historyComplete: false,
      historyFrom: null,
      error: null,
      finishedAt: new Date().toISOString(),
    };
    try {
      const startedAt = new Date();
      const conn = await withOrg(this.pool, tenantId, async (client) => {
        const r = await client.query<{
          shop_domain: string;
          orders_pulled_at: Date | null;
          orders_history_before: Date | null;
          orders_history_done: boolean;
        }>(
          `select shop_domain, orders_pulled_at, orders_history_before, orders_history_done
             from shopify_connections
            where organization_id = $1 and active and auth_type is not null`,
          [tenantId],
        );
        return r.rows[0] ?? null;
      });
      const shop = conn?.shop_domain ?? null;
      if (!conn || !shop) throw new ShopifySettingsError("The Shopify store is not connected.");
      const token = await this.tokens.getAccessToken(tenantId);
      const run: RunState = { query: ORDERS_QUERY, skipped: [] };
      const save = (sql: string, params: unknown[]) =>
        withOrg(this.pool, tenantId, (client) => client.query(sql, [tenantId, ...params]));

      // 0. Orders SATURN has not yet checked against Shopify (some were
      // imported before order dates were kept): ask Shopify for them by id,
      // a page at a time, and take Shopify's date, money and status.
      const phase = options.phase ?? "all";
      if (phase !== "changes") {
        await this.recheck(tenantId, shop, token, run, report, Date.now() + REPAIR_BUDGET_MS);
      }

      // 0b. Orders whose import failed earlier (the watermark has moved past
      // them): try a few again, each at most once an hour and up to
      // FAILED_IMPORT_MAX_ATTEMPTS times, before reading new changes.
      if (phase !== "history") report.retried = await this.retryFailedImports(tenantId);

      // 1. Changes since the last sync.
      if (phase === "history") {
        // only the history part below
      } else if (conn.orders_pulled_at) {
        const since = `updated_at:>='${new Date(conn.orders_pulled_at.getTime() - 10 * 60_000).toISOString()}'`;
        let cursor: string | null = null;
        let lastUpdatedAt: string | null = null;
        let complete = false;
        let read = 0;
        for (;;) {
          const page = await this.graphql(shop, token, cursor, run, { q: since, sort: "UPDATED_AT", reverse: false });
          await this.processPage(tenantId, page.orders.nodes, report);
          read += page.orders.nodes.length;
          const last = page.orders.nodes.at(-1)?.updatedAt;
          if (last) lastUpdatedAt = last;
          options.onProgress?.();
          if (!page.orders.pageInfo.hasNextPage) {
            complete = true;
            break;
          }
          if (read >= MAX_CHANGED) break;
          cursor = page.orders.pageInfo.endCursor;
        }
        const mark = pullMark(complete, startedAt, lastUpdatedAt);
        if (mark) {
          await save(`update shopify_connections set orders_pulled_at = $2 where organization_id = $1`, [mark]);
        }
      } else {
        // First sync: the history pass reads every order as it is now, so
        // later syncs only need what changed from here on.
        await save(`update shopify_connections set orders_pulled_at = $2 where organization_id = $1`, [startedAt]);
      }

      // 2. History, newest first, within the time budget.
      let before = conn.orders_history_before;
      report.historyComplete = conn.orders_history_done;
      if (!conn.orders_history_done && phase !== "changes") {
        const deadline = Date.now() + (options.historyBudgetMs ?? HISTORY_BUDGET_MS);
        let cursor: string | null = null;
        const q = before ? `created_at:<='${before.toISOString()}'` : null;
        for (;;) {
          const page = await this.graphql(shop, token, cursor, run, { q, sort: "CREATED_AT", reverse: true });
          await this.processPage(tenantId, page.orders.nodes, report);
          const oldest = page.orders.nodes.at(-1)?.createdAt;
          const done = !page.orders.pageInfo.hasNextPage;
          if (oldest) before = new Date(oldest);
          await save(
            `update shopify_connections set orders_history_before = $2, orders_history_done = $3 where organization_id = $1`,
            [before, done],
          );
          options.onProgress?.();
          if (done) {
            report.historyComplete = true;
            break;
          }
          if (Date.now() >= deadline) break;
          cursor = page.orders.pageInfo.endCursor;
        }
      }
      report.historyFrom = report.historyComplete ? null : (before?.toISOString() ?? null);
      report.status = "success";
      if (run.skipped.length > 0) {
        report.error = `Imported without fields Shopify has not approved for this app: ${run.skipped.join(", ")}.`;
      }
    } catch (error) {
      report.error = error instanceof Error ? error.message : "Unexpected error.";
    } finally {
      running.delete(tenantId);
      report.finishedAt = new Date().toISOString();
    }
    return report;
  }

  private async recheck(
    tenantId: string,
    shop: string,
    token: string,
    run: RunState,
    report: OrderBackfillReport,
    deadline: number,
  ): Promise<void> {
    while (Date.now() < deadline) {
      const ids = await withOrg(this.pool, tenantId, async (client) => {
        const r = await client.query<{ shopify_order_id: string }>(
          `select shopify_order_id from shopify_order_imports
            where organization_id = $1 and status = 'imported' and order_id is not null
              and facts_checked_at is null
            order by received_at
            limit $2`,
          [tenantId, REPAIR_BATCH],
        );
        return r.rows.map((row) => row.shopify_order_id);
      });
      if (ids.length === 0) return;
      const query = run.skipped.reduce(withoutField, ORDERS_BY_ID_QUERY);
      const response = await this.fetchImpl(`https://${shop}/admin/api/${API_VERSION}/graphql.json`, {
        method: "POST",
        headers: { "content-type": "application/json", "X-Shopify-Access-Token": token },
        body: JSON.stringify({ query, variables: { ids: ids.map((id) => `gid://shopify/Order/${id}`) } }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) throw new Error(`Shopify answered HTTP ${response.status}.`);
      const body = (await response.json()) as { data?: { nodes: Array<GqlOrder | null> }; errors?: Array<{ message: string }> };
      if (!body.data) throw new Error(`Shopify: ${body.errors?.[0]?.message ?? "unknown error"}`);
      const found = body.data.nodes.filter((n): n is GqlOrder => n !== null && typeof n.id === "string");
      await this.processPage(tenantId, found, report);
      report.rechecked += found.length;
      // Checked, including orders Shopify no longer has (nothing to take).
      await withOrg(this.pool, tenantId, (client) =>
        client.query(
          `update shopify_order_imports set facts_checked_at = now()
            where organization_id = $1 and shopify_order_id = any($2::text[])`,
          [tenantId, ids],
        ),
      );
    }
  }

  /** Retries earlier failed imports from their stored payload. Never throws. */
  private async retryFailedImports(tenantId: string): Promise<number> {
    if (!("retryImport" in this.shopify)) return 0;
    const ids = await withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{ id: string }>(
        `select id from shopify_order_imports
          where organization_id = $1 and status = 'failed' and attempts < $2
            and updated_at < now() - interval '1 hour'
          order by updated_at
          limit $3`,
        [tenantId, FAILED_IMPORT_MAX_ATTEMPTS, FAILED_IMPORT_BATCH],
      );
      return r.rows.map((row) => row.id);
    }).catch(() => [] as string[]);
    let retried = 0;
    for (const id of ids) {
      await (this.shopify as Pick<ShopifyService, "retryImport">).retryImport(tenantId, id).catch(() => null);
      retried += 1;
    }
    return retried;
  }

  /**
   * Imports one page. Orders already in SATURN skip the importer (one query
   * for the whole page finds them) and only get Shopify's latest status and
   * their real order date.
   */
  private async processPage(tenantId: string, nodes: GqlOrder[], report: OrderBackfillReport): Promise<void> {
    if (nodes.length === 0) return;
    const ids = nodes.map((o) => o.id.slice(o.id.lastIndexOf("/") + 1));
    const existing = await withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{ shopify_order_id: string; order_id: string }>(
        `select shopify_order_id, order_id from shopify_order_imports
          where organization_id = $1 and status = 'imported' and shopify_order_id = any($2::text[])`,
        [tenantId, ids],
      );
      return new Map(r.rows.map((row) => [row.shopify_order_id, row.order_id]));
    });
    const refresh: Array<{
      id: string;
      placed: string | null;
      amounts: ReturnType<typeof orderAmounts>;
      financial: string | null;
    }> = [];
    for (const order of nodes) {
      report.fetched += 1;
      const payload = toWebhookPayload(order);
      const known = existing.get(String(payload.id));
      if (!known) {
        // One order that cannot be saved (say, an amount too large) must not
        // stop the rest of the page and with it the whole history walk.
        const imported = await this.shopify.importPayload(tenantId, payload).catch((error: unknown) => {
          console.warn(`[shopify] order ${payload.name ?? payload.id} could not be imported: ${error instanceof Error ? error.message : String(error)}`);
          return { status: "failed" as const };
        });
        if (imported.status !== "imported") {
          report.failed += 1;
          continue;
        }
        report.imported += 1;
        await this.fillMissingEmail(tenantId, payload);
      } else {
        refresh.push({
          id: known,
          placed: order.createdAt ?? null,
          amounts: orderAmounts(payload),
          financial: payload.financial_status ?? null,
        });
        // Staff edit orders in Shopify after they arrive: take its items and address.
        const changed = await this.shopify.refreshImported(tenantId, known, payload).catch((error: unknown) => {
          console.warn(`[shopify] order ${payload.name ?? payload.id} could not be refreshed: ${error instanceof Error ? error.message : String(error)}`);
          return null;
        });
        if (changed && (changed.address || changed.lines !== "same")) report.refreshed += 1;
      }
      if (this.orderSync) {
        const moved = await this.orderSync.applyPull(tenantId, String(payload.id), {
          cancelledAt: order.cancelledAt ?? null,
          displayFulfillmentStatus: order.displayFulfillmentStatus ?? null,
          fulfillments: order.fulfillments ?? [],
          totalRefundedSet: order.totalRefundedSet ?? null,
          totalPriceSet: order.totalPriceSet ?? null,
        });
        if (moved) report.statusUpdates += 1;
      }
    }
    // Orders already in SATURN take Shopify's date and current money (edits
    // and refunds change it), so totals match the Shopify admin.
    if (refresh.length > 0) {
      await withOrg(this.pool, tenantId, (client) =>
        client.query(
          `update orders o
              set created_at = coalesce(least(d.placed, now()), o.created_at),
                  subtotal_minor = coalesce(d.subtotal, o.subtotal_minor),
                  discount_minor = coalesce(d.discount, o.discount_minor),
                  shipping_fee_minor = coalesce(d.shipping, o.shipping_fee_minor),
                  tax_minor = coalesce(d.tax, o.tax_minor),
                  total_minor = coalesce(d.total, o.total_minor)
             from unnest($2::uuid[], $3::timestamptz[], $4::int[], $5::int[], $6::int[], $7::int[], $8::int[])
                  as d(id, placed, subtotal, discount, shipping, tax, total)
            where o.organization_id = $1 and o.id = d.id
              and (o.created_at is distinct from coalesce(least(d.placed, now()), o.created_at)
                   or o.total_minor is distinct from coalesce(d.total, o.total_minor)
                   or o.subtotal_minor is distinct from coalesce(d.subtotal, o.subtotal_minor)
                   or o.discount_minor is distinct from coalesce(d.discount, o.discount_minor)
                   or o.shipping_fee_minor is distinct from coalesce(d.shipping, o.shipping_fee_minor)
                   or o.tax_minor is distinct from coalesce(d.tax, o.tax_minor))`,
          [
            tenantId,
            refresh.map((x) => x.id),
            refresh.map((x) => x.placed),
            refresh.map((x) => x.amounts?.subtotalMinor ?? null),
            refresh.map((x) => x.amounts?.discountMinor ?? null),
            refresh.map((x) => x.amounts?.shippingMinor ?? null),
            refresh.map((x) => x.amounts?.taxMinor ?? null),
            refresh.map((x) => x.amounts?.totalMinor ?? null),
          ],
        ),
      );
      // Shopify's payment status (paid, refunded…) as it is now, for the
      // orders filter; the stored payload keeps only the first import's.
      await withOrg(this.pool, tenantId, (client) =>
        client.query(
          `update shopify_order_imports i
              set financial_status = d.financial
             from unnest($2::uuid[], $3::text[]) as d(id, financial)
            where i.organization_id = $1 and i.order_id = d.id
              and d.financial is not null
              and i.financial_status is distinct from d.financial`,
          [tenantId, refresh.map((x) => x.id), refresh.map((x) => x.financial)],
        ),
      );
      // The "placed" step of the timeline follows the order's real date.
      await withOrg(this.pool, tenantId, (client) =>
        client.query(
          `update order_events e
              set created_at = o.created_at
             from orders o
            where e.organization_id = $1 and o.organization_id = $1
              and o.id = any($2::uuid[]) and e.order_id = o.id
              and e.from_status is null and e.to_status = 'pending'
              and e.created_at is distinct from o.created_at`,
          [tenantId, refresh.map((x) => x.id)],
        ),
      );
    }
  }

  /**
   * Orders imported before emails were kept left their customer without one;
   * a rerun fills it in, unless another customer of the business already
   * uses that email (it is unique per business).
   */
  private async fillMissingEmail(tenantId: string, payload: ShopifyOrderPayload): Promise<void> {
    let customer: { phone: string; email?: string | undefined };
    try {
      customer = mapShopifyOrder(payload).customer;
    } catch {
      return;
    }
    if (!customer.email) return;
    await withOrg(this.pool, tenantId, (client) =>
      client.query(
        `update customers set email = $3, updated_at = now()
          where organization_id = $1 and phone = $2 and email is null
            and not exists (
              select 1 from customers other
               where other.organization_id = $1 and lower(other.email) = lower($3)
            )`,
        [tenantId, customer.phone, customer.email],
      ),
    );
  }


  /** Runs the page query, dropping refused protected fields and retrying. */
  private async graphql(shop: string, token: string, cursor: string | null, run: RunState, page: PageQuery) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.graphqlOnce(shop, token, cursor, run, page);
      } catch (error) {
        const field = error instanceof Error ? NOT_APPROVED.exec(error.message)?.[1] : undefined;
        if (!field || attempt >= 20 || run.skipped.includes(field)) throw error;
        run.skipped.push(field);
        run.query = withoutField(run.query, field);
      }
    }
  }

  private async graphqlOnce(shop: string, token: string, cursor: string | null, run: RunState, page: PageQuery) {
    const response = await this.fetchImpl(`https://${shop}/admin/api/${API_VERSION}/graphql.json`, {
      method: "POST",
      headers: { "content-type": "application/json", "X-Shopify-Access-Token": token },
      body: JSON.stringify({ query: run.query, variables: { cursor, q: page.q, sort: page.sort, reverse: page.reverse } }),
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 401 || response.status === 403) {
      throw new ShopifyAdminAuthError(`Shopify refused the access token (${response.status}); check its scopes.`);
    }
    if (!response.ok) throw new Error(`Shopify answered HTTP ${response.status}.`);
    const body = (await response.json()) as { data?: unknown; errors?: Array<{ message: string }> };
    if (body.errors && body.errors.length > 0) throw new Error(`Shopify: ${body.errors[0]?.message ?? "unknown error"}`);
    return body.data as {
      orders: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: GqlOrder[] };
    };
  }
}
