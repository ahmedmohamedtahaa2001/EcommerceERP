import { withOrg } from "../../supabase/with-org";
import type { Pool } from "pg";


import { ShopifyAdminAuthError } from "./admin-auth";
import { AdminTokenManager } from "./admin-token";
import { mapShopifyOrder, type ShopifyOrderPayload } from "./inbound";
import type { ShopifyOrderSync } from "./order-sync";
import type { ShopifyService } from "./service";
import { ShopifySettingsError } from "./service";

const API_VERSION = "2026-01";
const PAGE_SIZE = 50;
/** Most changed orders one sync reads (the rest resume next sync). */
const MAX_CHANGED = 1000;
/** How long one sync may spend walking back through order history. */
const HISTORY_BUDGET_MS = 90_000;

const running = new Set<string>();

export interface OrderBackfillReport {
  status: "success" | "failed";
  fetched: number;
  imported: number;
  failed: number;
  /** SATURN orders moved forward because of what Shopify says. */
  statusUpdates: number;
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
}

interface GqlAddress {
  firstName: string | null;
  lastName: string | null;
  address1: string | null;
  city: string | null;
  province: string | null;
  phone: string | null;
  zip: string | null;
  country: string | null;
}

interface GqlOrder {
  updatedAt?: string;
  createdAt?: string;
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
  fulfillments?: Array<{ displayStatus: string | null; trackingInfo: Array<{ number: string | null; company: string | null }> }>;
  lineItems: {
    nodes: Array<{
      sku: string | null;
      title: string;
      quantity: number;
      originalUnitPriceSet: { shopMoney: { amount: string } };
    }>;
  };
}

const ORDERS_QUERY = `
  query backfillOrders($cursor: String, $q: String, $sort: OrderSortKeys!, $reverse: Boolean!) {
    orders(first: ${PAGE_SIZE}, after: $cursor, sortKey: $sort, reverse: $reverse, query: $q) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id updatedAt createdAt name email phone currencyCode displayFinancialStatus
        cancelledAt displayFulfillmentStatus
        totalRefundedSet { shopMoney { amount } }
        fulfillments(first: 5) { displayStatus trackingInfo(first: 3) { number company } }
        customer { firstName lastName phone }
        shippingAddress { firstName lastName address1 city province phone zip country }
        billingAddress { firstName lastName address1 city province phone zip country }
        lineItems(first: 100) {
          nodes { sku title quantity originalUnitPriceSet { shopMoney { amount } } }
        }
      }
    }
  }
`;

function address(a: GqlAddress | null) {
  if (!a) return null;
  return {
    first_name: a.firstName ?? null,
    last_name: a.lastName ?? null,
    address1: a.address1 ?? null,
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

/** GraphQL order → the webhook body shape the existing importer reads. */
export function toWebhookPayload(order: GqlOrder): ShopifyOrderPayload {
  const numericId = order.id.slice(order.id.lastIndexOf("/") + 1);
  return {
    id: numericId,
    created_at: order.createdAt ?? null,
    name: order.name,
    email: order.email ?? null,
    phone: order.phone ?? null,
    currency: order.currencyCode,
    financial_status: order.displayFinancialStatus?.toLowerCase() ?? null,
    line_items: order.lineItems.nodes.map((item) => ({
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

      // 1. Changes since the last sync.
      if (conn.orders_pulled_at) {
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
      if (!conn.orders_history_done) {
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
    const dated: Array<[string, string]> = [];
    for (const order of nodes) {
      report.fetched += 1;
      const payload = toWebhookPayload(order);
      const known = existing.get(String(payload.id));
      if (!known) {
        const imported = await this.shopify.importPayload(tenantId, payload);
        if (imported.status !== "imported") {
          report.failed += 1;
          continue;
        }
        report.imported += 1;
        await this.fillMissingEmail(tenantId, payload);
      } else if (order.createdAt) {
        dated.push([known, order.createdAt]);
      }
      if (this.orderSync) {
        const moved = await this.orderSync.applyPull(tenantId, String(payload.id), {
          cancelledAt: order.cancelledAt ?? null,
          displayFulfillmentStatus: order.displayFulfillmentStatus ?? null,
          fulfillments: order.fulfillments ?? [],
          totalRefundedSet: order.totalRefundedSet ?? null,
        });
        if (moved) report.statusUpdates += 1;
      }
    }
    // Orders imported before order dates were kept carry their import time.
    if (dated.length > 0) {
      await withOrg(this.pool, tenantId, (client) =>
        client.query(
          `update orders o set created_at = d.placed
             from unnest($2::uuid[], $3::timestamptz[]) as d(id, placed)
            where o.organization_id = $1 and o.id = d.id and o.created_at <> d.placed`,
          [tenantId, dated.map((d) => d[0]), dated.map((d) => d[1])],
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
