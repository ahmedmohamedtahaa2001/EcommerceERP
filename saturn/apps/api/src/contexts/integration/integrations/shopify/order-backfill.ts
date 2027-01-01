import { ORDER_MONEY_FIELDS, takeOrderMoney, type GqlOrderMoney } from "./order-money";
import { adminGraphqlUrl } from "./admin-api";
import { withOrg } from "../../../../infrastructure/supabase/with-org";
import type { Pool } from "pg";


import { ShopifyAdminAuthError } from "./admin-auth";
import { AdminTokenManager } from "./admin-token";
import { mapShopifyOrder, orderAmounts, type ShopifyOrderPayload } from "./inbound";
import {
  coverageVerdict, mustWalkAgain, orderAccess, type HistoryCoverage, type HistoryFacts, type OrderAccess,
} from "./history-coverage";
import type { ShopifyOrderSync } from "./order-sync";
import { FULL_PAGE, IncompleteReadError, nextCursor, readAllPages, type Connection } from "./read-all";
import type { ShopifyService } from "./service";
import { ShopifySettingsError } from "./service";

const PAGE_SIZE = 50;
/** Most changed orders one sync reads (the rest resume next sync). */
export const MAX_CHANGED = 1000;
/** How long one sync may spend walking back through order history. */
const HISTORY_BUDGET_MS = 90_000;
/** Orders asked for by id in one request (each carries its lines, so as many as a list page). */
const REPAIR_BATCH = 50;
/** How long one sync may spend re-checking orders' dates and money. */
const REPAIR_BUDGET_MS = 120_000;
/** Shipments read with each order; an order that fills this list is asked for all of them. */
const LISTED_FULFILLMENTS = 5;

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
  /**
   * The walk back reached the last order Shopify gives this app. Whether that
   * is every order of the store is another question: see `coverage`.
   */
  historyComplete: boolean;
  /** Orders placed on or after this date are in SATURN (null: none yet). */
  historyFrom: string | null;
  /** How much of the store's history SATURN can say it has. */
  coverage: HistoryCoverage;
  /** Stopped at the limit of one run: more changes are waiting in Shopify. */
  moreChanges: boolean;
  /** Stopped at the time limit: more orders wait to be checked again by id. */
  moreToRecheck: boolean;
  /** Orders Shopify gave only in part (their numbers): not taken, asked for again by id. */
  incomplete: string[];
  error: string | null;
  finishedAt: string;
}

export interface OrderBackfillOptions {
  /** Called after each page, so consoles can show orders as they arrive. */
  onProgress?: () => void;
  /** Overrides the history time budget (tests). */
  historyBudgetMs?: number;
  /** Overrides the time budget for checking orders again by id (tests). */
  recheckBudgetMs?: number;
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

interface GqlLine {
  id: string;
  sku: string | null;
  title: string;
  variantTitle?: string | null;
  variant?: { id: string } | null;
  quantity: number;
  /** After order edits, removals and refunds (0: no longer in the order). */
  currentQuantity?: number;
  originalUnitPriceSet: { shopMoney: { amount: string } };
}

type GqlFulfillment = NonNullable<GqlOrder["fulfillments"]>[number];

interface GqlOrder extends Pick<GqlOrderMoney, "totalReceivedSet" | "totalOutstandingSet" | "totalCapturableSet"> {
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
  /** The first page, until `whole` has read the rest. */
  lineItems: Connection<GqlLine>;
}

/** An order read to the end of its lists, or what could not be read of it. */
interface WholeOrder {
  order: GqlOrder;
  /** Why the items are not all here (null: they are). */
  linesProblem: string | null;
  /** Why the shipments are not all here (null: they are). */
  shipmentsProblem: string | null;
}

const LINE_FIELDS = `pageInfo { hasNextPage endCursor }
          nodes { id sku title variantTitle variant { id } quantity currentQuantity originalUnitPriceSet { shopMoney { amount } } }`;
const FULFILLMENT_FIELDS = `displayStatus createdAt deliveredAt updatedAt trackingInfo(first: 3) { number company }`;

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
        totalRefundedSet { shopMoney { amount } }${ORDER_MONEY_FIELDS}
        fulfillments(first: ${LISTED_FULFILLMENTS}) { ${FULFILLMENT_FIELDS} }
        customer { firstName lastName phone }
        shippingAddress { firstName lastName address1 address2 city province phone zip country }
        billingAddress { firstName lastName address1 address2 city province phone zip country }
        lineItems(first: 100) {
          ${LINE_FIELDS}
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

/** The rest of one order's items: only for the few orders with more than the list gives. */
const ORDER_LINES_QUERY = `
  query orderLines($id: ID!, $cursor: String!) {
    order(id: $id) {
      updatedAt
      lineItems(first: ${FULL_PAGE}, after: $cursor) {
          ${LINE_FIELDS}
      }
    }
  }
`;

/** Every shipment of one order (Shopify gives this list whole, without pages). */
const ORDER_FULFILLMENTS_QUERY = `
  query orderFulfillments($id: ID!) {
    order(id: $id) { fulfillments(first: ${FULL_PAGE}) { ${FULFILLMENT_FIELDS} } }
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
 * How many of a page's changes are newer than the last mark. Only those count
 * towards MAX_CHANGED: a pull starts 10 minutes before the mark, so when more
 * orders than that changed inside those minutes (a bulk edit in Shopify), one
 * that counted them all would stop at the same place every time, and nothing
 * after them would ever be read.
 */
export function newChanges(updatedAt: ReadonlyArray<string | null | undefined>, mark: Date): number {
  return updatedAt.filter((at) => at && Date.parse(at) > mark.getTime()).length;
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
  shop: string;
  token: string;
  /** Fields Shopify refused; left out of every query of the run. */
  skipped: string[];
}

/** `gid://shopify/Order/123` → `123`. */
const numericId = (gid: string): string => gid.slice(gid.lastIndexOf("/") + 1);

/** Too much asked in one query: the products' ids are what can be left out (items are then known by their SKU). */
const TOO_LARGE = /exceeds the .*cost limit|MAX_COST_EXCEEDED/i;
const NOT_APPROVED = /not approved to use the (\w+) field|access denied for (variant) field/i;

/**
 * Removes one field Shopify refused (protected customer data the app is not
 * approved for) from the query, plus any selection block left empty.
 */
export function withoutField(query: string, field: string): string {
  let next = query.replace(new RegExp(`(?<![\\w$])${field}(?![\\w(])(?:\\s*\\{[^{}]*\\})?`, "g"), "");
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
export function toWebhookPayload(
  order: Omit<GqlOrder, "lineItems"> & { lineItems: { nodes: Array<Omit<GqlLine, "id">> } },
): ShopifyOrderPayload {
  return {
    id: numericId(order.id),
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
      variant_id: item.variant ? numericId(item.variant.id) : null,
      title: item.title,
      variant_title: item.variantTitle ?? null,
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
  ) {
    shopify.useOrderReader((tenantId, id) => this.readOrder(tenantId, id));
  }

  /** One order as Shopify has it now, with every item; throws when it can't be read whole. */
  private async readOrder(tenantId: string, shopifyOrderId: string): Promise<ShopifyOrderPayload> {
    const link = await withOrg(this.pool, tenantId, async (client) => (await client.query<{ shop_domain: string }>(
      `select shop_domain from shopify_connections where organization_id = $1 and active and auth_type is not null`, [tenantId])).rows[0]);
    if (!link) throw new ShopifySettingsError("The Shopify store is not connected.");
    const run: RunState = { shop: link.shop_domain, token: await this.tokens.getAccessToken(tenantId), skipped: [] };
    const [order] = await this.byIds(run, [shopifyOrderId]);
    if (!order) throw new IncompleteReadError("Shopify does not give this order: it was deleted there, or it is older than this app may read.");
    const whole = await this.whole(run, order);
    if (whole.linesProblem) throw new IncompleteReadError(whole.linesProblem);
    return toWebhookPayload(whole.order);
  }

  /**
   * Reads the rest of an order's items and shipments. Almost every order fits
   * in the list and costs no call. What can't be read is named, never thrown,
   * so one order does not stop the others; only a refused token is thrown.
   */
  private async whole(run: RunState, order: GqlOrder, again = false): Promise<WholeOrder> {
    let changed = false;
    const attempt = async <T>(work: () => Promise<T>, otherwise: T): Promise<[T, string | null]> => {
      try {
        return [await work(), null];
      } catch (error) {
        if (error instanceof ShopifyAdminAuthError) throw error;
        return [otherwise, error instanceof Error ? error.message : "Shopify did not answer."];
      }
    };
    const [nodes, linesProblem] = await attempt(() => readAllPages<GqlLine>("this order's items", order.lineItems, async (cursor) => {
      const next = (await this.call<{ order: { updatedAt?: string; lineItems: Connection<GqlLine> } | null }>(
        run, ORDER_LINES_QUERY, { id: order.id, cursor })).order;
      if (!next) throw new IncompleteReadError("Shopify stopped giving this order while its items were being read.");
      if (next.updatedAt !== order.updatedAt) {
        changed = true;
        throw new IncompleteReadError("The order was changed in Shopify while its items were being read.");
      }
      return next.lineItems;
    }), []);
    if (changed && !again) {
      // Read once more from its start; changed yet again, it waits its turn.
      const [fresh] = await attempt(async () => (await this.byIds(run, [numericId(order.id)]))[0], undefined);
      if (fresh) return this.whole(run, fresh, true);
    }
    const listed = order.fulfillments ?? [];
    const [fulfillments, shipmentsProblem] = listed.length < LISTED_FULFILLMENTS
      ? [listed, null]
      : await attempt(async () => {
          const all = (await this.call<{ order: { fulfillments: GqlFulfillment[] } | null }>(run, ORDER_FULFILLMENTS_QUERY, { id: order.id })).order?.fulfillments;
          if (!all || all.length < listed.length || all.length >= FULL_PAGE) {
            throw new IncompleteReadError("Shopify's list of this order's shipments could not be read completely.");
          }
          return all;
        }, listed);
    return {
      order: { ...order, fulfillments, lineItems: linesProblem ? order.lineItems : { ...order.lineItems, nodes } },
      linesProblem,
      shipmentsProblem,
    };
  }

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
      coverage: { verdict: "unknown", access: null, finishedAt: null, oldestReadAt: null },
      moreChanges: false,
      moreToRecheck: false,
      incomplete: [],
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
          orders_history_finished_at: Date | null;
          orders_history_access: OrderAccess | null;
          orders_history_oldest_at: Date | null;
        }>(
          `select shop_domain, orders_pulled_at, orders_history_before, orders_history_done,
                  orders_history_finished_at, orders_history_access, orders_history_oldest_at
             from shopify_connections
            where organization_id = $1 and active and auth_type is not null`,
          [tenantId],
        );
        return r.rows[0] ?? null;
      });
      const shop = conn?.shop_domain ?? null;
      if (!conn || !shop) throw new ShopifySettingsError("The Shopify store is not connected.");
      const facts: HistoryFacts = {
        done: conn.orders_history_done,
        finishedAt: conn.orders_history_finished_at?.toISOString() ?? null,
        access: conn.orders_history_access,
        oldestReadAt: conn.orders_history_oldest_at?.toISOString() ?? null,
      };
      const coverage = (): HistoryCoverage => ({
        verdict: coverageVerdict(facts), access: facts.access, finishedAt: facts.finishedAt, oldestReadAt: facts.oldestReadAt,
      });
      report.coverage = coverage();
      const token = await this.tokens.getAccessToken(tenantId);
      const run: RunState = { shop, token, skipped: [] };
      const save = (sql: string, params: unknown[]) =>
        withOrg(this.pool, tenantId, (client) => client.query(sql, [tenantId, ...params]));

      // 0. Orders SATURN has not yet checked against Shopify (some were
      // imported before order dates were kept): ask Shopify for them by id,
      // a page at a time, and take Shopify's date, money and status.
      const phase = options.phase ?? "all";
      if (phase !== "changes") {
        await this.recheck(tenantId, run, report, Date.now() + (options.recheckBudgetMs ?? REPAIR_BUDGET_MS));
      }

      // 0b. Orders whose import failed earlier (the watermark has moved past
      // them): try a few again, each at most once an hour and up to
      // FAILED_IMPORT_MAX_ATTEMPTS times, before reading new changes.
      if (phase !== "history") report.retried = await this.retryFailedImports(tenantId);

      let before = conn.orders_history_before;
      const fresh = !conn.orders_pulled_at;
      if (!conn.orders_pulled_at) {
        // First sync: the history pass reads every order as it is now, so later
        // syncs only need what changed from here on. Written before the history is
        // read, whichever step comes first: set later, an order placed between the
        // two would belong to neither.
        // History read without that mark: what changed since is not known. Read it
        // again. In one write with the mark, or a failure between them would leave the gap.
        if (before || facts.done) {
          before = null;
          Object.assign(facts, { done: false, finishedAt: null, access: null });
        }
        await save(
          `update shopify_connections
              set orders_pulled_at = $2, orders_history_before = null, orders_history_done = false, orders_history_finished_at = null, orders_history_access = null
            where organization_id = $1`, [startedAt]);
      }

      // 1. Changes since the last sync.
      if (phase === "history" || fresh) {
        // only the history part below
      } else if (conn.orders_pulled_at) {
        const since = `updated_at:>='${new Date(conn.orders_pulled_at.getTime() - 10 * 60_000).toISOString()}'`;
        let cursor: string | null = null;
        let lastUpdatedAt: string | null = null;
        let complete = false;
        let read = 0;
        const used = new Set<string>();
        try {
          for (;;) {
            const page = await this.page(run, cursor, { q: since, sort: "UPDATED_AT", reverse: false });
            await this.processPage(tenantId, run, page.orders.nodes, report);
            read += newChanges(page.orders.nodes.map((o) => o.updatedAt), conn.orders_pulled_at);
            const last = page.orders.nodes.at(-1)?.updatedAt;
            if (last) lastUpdatedAt = last;
            options.onProgress?.();
            if (!page.orders.pageInfo.hasNextPage) {
              complete = true;
              break;
            }
            if (read >= MAX_CHANGED) {
              report.moreChanges = true;
              break;
            }
            cursor = nextCursor(page.orders.pageInfo, used, "changed orders");
          }
        } finally {
          // Also when a later page broke off: what was done is not done again.
          const mark = pullMark(complete, startedAt, lastUpdatedAt);
          if (mark && mark > conn.orders_pulled_at) {
            await save(`update shopify_connections set orders_pulled_at = $2 where organization_id = $1`, [mark]);
          }
        }
      }

      // 2. History, newest first, within the time budget.
      if (phase !== "changes") {
        // Read after the token was: a new token brings its own scopes.
        const scopes = await withOrg(this.pool, tenantId, (client) => client.query<{ token_scopes: string | null }>(
          `select token_scopes from shopify_connections where organization_id = $1`, [tenantId]));
        const access = orderAccess(scopes.rows[0]?.token_scopes);
        if (mustWalkAgain(facts, access)) {
          // `read_all_orders` was granted since: older orders can be read now.
          before = null;
          Object.assign(facts, { done: false, finishedAt: null, access: null });
          await save(
            `update shopify_connections
                set orders_history_before = null, orders_history_done = false,
                    orders_history_finished_at = null, orders_history_access = null
              where organization_id = $1`, []);
        } else if (facts.done && access === "last_60_days" && facts.access !== "all" && facts.access !== access) {
          facts.access = access;
          await save(`update shopify_connections set orders_history_access = $2 where organization_id = $1`, [access]);
        }
        if (!facts.done) {
          const deadline = Date.now() + (options.historyBudgetMs ?? HISTORY_BUDGET_MS);
          let cursor: string | null = null;
          const used = new Set<string>();
          const q = before ? `created_at:<='${before.toISOString()}'` : null;
          for (;;) {
            const page = await this.page(run, cursor, { q, sort: "CREATED_AT", reverse: true });
            await this.processPage(tenantId, run, page.orders.nodes, report);
            const oldest = page.orders.nodes.at(-1)?.createdAt;
            facts.done = !page.orders.pageInfo.hasNextPage;
            if (oldest) {
              before = new Date(oldest);
              if (!facts.oldestReadAt || Date.parse(oldest) < Date.parse(facts.oldestReadAt)) facts.oldestReadAt = before.toISOString();
            }
            if (facts.done) Object.assign(facts, { finishedAt: new Date().toISOString(), access });
            await save(
              `update shopify_connections
                  set orders_history_before = $2, orders_history_done = $3, orders_history_finished_at = $4,
                      orders_history_access = $5, orders_history_oldest_at = $6
                where organization_id = $1`,
              [before, facts.done, facts.finishedAt, facts.access, facts.oldestReadAt],
            );
            options.onProgress?.();
            if (facts.done || Date.now() >= deadline) break;
            cursor = nextCursor(page.orders.pageInfo, used, "orders");
          }
        }
      }
      report.historyComplete = facts.done;
      report.coverage = coverage();
      report.historyFrom = report.historyComplete ? null : (before?.toISOString() ?? null);
      report.status = "success";
      const notes = [];
      if (report.incomplete.length > 0) {
        const names = report.incomplete.slice(0, 5).join(", ") + (report.incomplete.length > 5 ? "…" : "");
        notes.push(`${report.incomplete.length} order(s) could not be read completely from Shopify (${names}); nothing was taken from the part, and they are read again.`);
      }
      if (run.skipped.length > 0) {
        notes.push(`Imported without fields Shopify has not approved for this app: ${run.skipped.join(", ")}.`);
      }
      if (notes.length > 0) report.error = notes.join(" ");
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
    run: RunState,
    report: OrderBackfillReport,
    deadline: number,
  ): Promise<void> {
    /** Could not be taken in this run: left for the next one. */
    const broken: string[] = [];
    let batch = REPAIR_BATCH;
    let failedInARow = 0;
    for (;;) {
      const ids = await withOrg(this.pool, tenantId, async (client) => {
        const r = await client.query<{ shopify_order_id: string }>(
          `select shopify_order_id from shopify_order_imports
            where organization_id = $1 and status = 'imported' and order_id is not null
              -- An order whose items may be cut is asked for again once a day until the whole list is here.
              and (facts_checked_at is null or (lines_partial and facts_checked_at < now() - interval '20 hours'))
              and not shopify_order_id = any($3::text[])
            order by received_at
            limit $2`,
          [tenantId, batch, broken],
        );
        return r.rows.map((row) => row.shopify_order_id);
      });
      if (ids.length === 0) return;
      if (Date.now() >= deadline) {
        report.moreToRecheck = true;
        return;
      }
      let found: GqlOrder[];
      try {
        found = await this.byIds(run, ids);
      } catch (error) {
        if (error instanceof ShopifyAdminAuthError) throw error;
        // One order Shopify fails on must not hold back the others: ask one
        // by one. Three failures in a row are Shopify's, not the orders'.
        if (batch > 1) {
          batch = 1;
          continue;
        }
        failedInARow += 1;
        if (failedInARow >= 3) throw error;
        report.failed += 1;
        broken.push(...ids);
        continue;
      }
      failedInARow = 0;
      broken.push(...(await this.processPage(tenantId, run, found, report)));
      report.rechecked += found.length;
      // Checked, including orders Shopify no longer has (nothing to take).
      await withOrg(this.pool, tenantId, (client) =>
        client.query(
          `update shopify_order_imports set facts_checked_at = now()
            where organization_id = $1 and shopify_order_id = any($2::text[])`,
          [tenantId, ids.filter((id) => !broken.includes(id))],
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
   * their real order date. Returns the orders that could not be taken whole;
   * those are asked for again by their id.
   */
  private async processPage(tenantId: string, run: RunState, nodes: GqlOrder[], report: OrderBackfillReport): Promise<string[]> {
    const broken: string[] = [];
    if (nodes.length === 0) return broken;
    const ids = nodes.map((o) => numericId(o.id));
    /** Already in SATURN: the next history step asks for it by id. */
    const askAgain = async (id: string) => {
      broken.push(id);
      await withOrg(this.pool, tenantId, (client) => client.query(
        `update shopify_order_imports set facts_checked_at = null where organization_id = $1 and shopify_order_id = $2`, [tenantId, id]));
    };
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
      order: GqlOrder;
    }> = [];
    /** What Shopify received and what is still due. One order that fails is asked for again; the others go on. */
    const money = async (orderId: string, order: GqlOrder): Promise<boolean> => {
      try {
        await takeOrderMoney(this.pool, tenantId, orderId, order);
        return true;
      } catch (error) {
        console.warn(`[shopify] money of order ${order.name ?? order.id} could not be taken: ${error instanceof Error ? error.message : String(error)}`);
        report.failed += 1;
        await askAgain(numericId(order.id));
        return false;
      }
    };
    for (const listed of nodes) {
      report.fetched += 1;
      const { order, linesProblem, shipmentsProblem } = await this.whole(run, listed);
      const payload = toWebhookPayload(order);
      const known = existing.get(String(payload.id));
      if (linesProblem) {
        report.failed += 1;
        report.incomplete.push(order.name ?? numericId(order.id));
      }
      if (!known && linesProblem) {
        await this.shopify.recordIncomplete(tenantId, payload, linesProblem);
        broken.push(String(payload.id));
        continue;
      }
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
        if (imported.orderId) await money(imported.orderId, order);
      } else {
        refresh.push({
          id: known,
          placed: order.createdAt ?? null,
          amounts: orderAmounts(payload),
          financial: payload.financial_status ?? null,
          order,
        });
        // Staff edit orders in Shopify after they arrive: take its items and
        // address. From a part of its items nothing is taken: they stay.
        if (linesProblem) await askAgain(String(payload.id));
        const changed = linesProblem ? null : await this.shopify.refreshImported(tenantId, known, payload).catch(async (error: unknown) => {
          console.warn(`[shopify] order ${payload.name ?? payload.id} could not be refreshed: ${error instanceof Error ? error.message : String(error)}`);
          report.failed += 1;
          await askAgain(String(payload.id));
          return null;
        });
        if (changed && (changed.address || changed.lines !== "same")) report.refreshed += 1;
      }
      if (shipmentsProblem && !linesProblem) {
        report.failed += 1;
        report.incomplete.push(order.name ?? numericId(order.id));
        await askAgain(String(payload.id));
      }
      // Without all shipments, only a cancellation is certain.
      if (this.orderSync && (!shipmentsProblem || order.cancelledAt)) {
        const moved = await this.orderSync.applyPull(tenantId, String(payload.id), {
          cancelledAt: order.cancelledAt ?? null,
          displayFulfillmentStatus: order.displayFulfillmentStatus ?? null,
          fulfillments: order.fulfillments ?? [],
          totalRefundedSet: order.totalRefundedSet ?? null,
          totalPriceSet: order.totalPriceSet ?? null,
        }).catch(async (error: unknown) => {
          // One order must not stop all later changes. It is asked for again
          // by its id with the next history step.
          console.warn(`[shopify] status of order ${payload.name ?? payload.id} could not be taken: ${error instanceof Error ? error.message : String(error)}`);
          report.failed += 1;
          await askAgain(String(payload.id));
          return false;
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
              -- A person's items are still on their way: Shopify's total belongs to the old ones.
              and not exists (select 1 from shopify_pending_writes w
                               where w.organization_id = $1 and w.kind = 'order_lines' and w.entity_id = o.id and w.done_at is null)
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
      // Left out above while a person's items wait: read again until those are
      // settled, since Shopify may never change such an order again.
      const left = await withOrg(this.pool, tenantId, (client) => client.query<{ id: string }>(
        `select distinct i.shopify_order_id as id from shopify_pending_writes w
           join shopify_order_imports i on i.organization_id = $1 and i.order_id = w.entity_id
          where w.organization_id = $1 and w.kind = 'order_lines' and w.done_at is null and w.entity_id = any($2::uuid[])`,
        [tenantId, refresh.map((x) => x.id)]));
      for (const o of left.rows) await askAgain(o.id);
      // Before the payment status below: the change from the old one is what tells of a payment after the parcel.
      const old: boolean[] = [];
      for (const x of refresh) old.push(!(await money(x.id, x.order)));
      // Shopify's payment status (paid, refunded…) as it is now, for the
      // orders filter; the stored payload keeps only the first import's. Always
      // saved: it is what stops a parcel. Figures that could not be saved with
      // it are marked as old (never read), so no amount is worked out of them;
      // that nothing was paid before is kept, for the question after a parcel.
      await withOrg(this.pool, tenantId, (client) =>
        client.query(
          `update shopify_order_imports i
              set financial_status = coalesce(d.financial, i.financial_status),
                  money_read_at = case when d.old then null else i.money_read_at end,
                  received_minor = case when d.old and i.received_minor is null and i.financial_status in ('pending', 'expired') then 0 else i.received_minor end
             from unnest($2::uuid[], $3::text[], $4::boolean[]) as d(id, financial, old)
            where i.organization_id = $1 and i.order_id = d.id
              and (d.old or (d.financial is not null and i.financial_status is distinct from d.financial))`,
          [tenantId, refresh.map((x) => x.id), refresh.map((x) => x.financial), old],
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
    return broken;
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


  /** One page of the store's orders. */
  private page(run: RunState, cursor: string | null, page: PageQuery) {
    return this.call<{ orders: Connection<GqlOrder> }>(run, ORDERS_QUERY, { cursor, q: page.q, sort: page.sort, reverse: page.reverse });
  }

  /** Orders by their numeric id; one Shopify does not give is left out. */
  private async byIds(run: RunState, ids: readonly string[]): Promise<GqlOrder[]> {
    const { nodes } = await this.call<{ nodes: Array<GqlOrder | null> }>(
      run, ORDERS_BY_ID_QUERY, { ids: ids.map((id) => `gid://shopify/Order/${id}`) }, 30_000);
    return nodes.filter((n): n is GqlOrder => n !== null && typeof n.id === "string");
  }

  /** Runs a query, dropping refused protected fields and retrying. */
  private async call<T>(run: RunState, query: string, variables: Record<string, unknown>, timeoutMs = 20_000): Promise<T> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.callOnce<T>(run, run.skipped.reduce(withoutField, query), variables, timeoutMs);
      } catch (error) {
        const refused = error instanceof Error ? NOT_APPROVED.exec(error.message) : null;
        const field = refused?.[1] ?? refused?.[2] ?? (error instanceof Error && TOO_LARGE.test(error.message) ? "variant" : undefined);
        if (!field || attempt >= 20 || run.skipped.includes(field)) throw error;
        run.skipped.push(field);
      }
    }
  }

  private async callOnce<T>(run: RunState, query: string, variables: Record<string, unknown>, timeoutMs: number): Promise<T> {
    const response = await this.fetchImpl(adminGraphqlUrl(run.shop), {
      method: "POST",
      headers: { "content-type": "application/json", "X-Shopify-Access-Token": run.token },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status === 401 || response.status === 403) {
      throw new ShopifyAdminAuthError(`Shopify refused the access token (${response.status}); check its scopes.`);
    }
    if (!response.ok) throw new Error(`Shopify answered HTTP ${response.status}.`);
    const body = (await response.json()) as { data?: unknown; errors?: Array<{ message: string }> };
    if (body.errors && body.errors.length > 0) throw new Error(`Shopify: ${body.errors[0]?.message ?? "unknown error"}`);
    if (!body.data) throw new Error("Shopify returned no data.");
    return body.data as T;
  }
}
