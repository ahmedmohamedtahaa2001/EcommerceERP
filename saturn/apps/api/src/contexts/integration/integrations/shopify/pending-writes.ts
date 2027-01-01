import { randomUUID } from "node:crypto";

import type { Pool } from "pg";

import { runAsServer } from "../../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../../infrastructure/supabase/with-org";
import { adminGraphqlUrl } from "./admin-api";
import type { AdminTokenManager } from "./admin-token";
import type { ShopifyCostSync } from "./cost-sync";
import { isMoneyPushBlockCode, MoneyPushBlockedError, waitsForCurrency } from "./currency-guard";
import type { ShopifyCustomerSync } from "./customer-sync";
import type { EditFacts, ShopifyOrderEdits } from "./order-edits";
import { ChangedInShopifyError } from "./order-link";
import type { ShopifyOrderSync } from "./order-sync";
import type { ShopifyProductSync } from "./product-sync";
import { ProductNotSentError, type NotSentCode } from "./product-variants";
import { asPersonEdit, ShopifyReadOnlyError } from "./write-guard";

/** After this many failed tries an edit is left for a person to look at. */
const MAX_ATTEMPTS = 5;
const BATCH = 200;

const ADJUST_STOCK = `
  mutation saturnStockAdjust($input: InventoryAdjustQuantitiesInput!, $key: String!) {
    inventoryAdjustQuantities(input: $input) @idempotent(key: $key) {
      userErrors { field message code }
      inventoryAdjustmentGroup { id }
    }
  }
`;

/**
 * Whether a location carries an item. From 2026-04 on Shopify takes a quantity
 * for a location that does not, without an error, and the item cannot be sold
 * there: so this is asked, and put right, before the quantity is sent.
 */
const STOCKED_HERE = `
  query saturnStockedHere($inventoryItemId: ID!, $locationId: ID!) {
    inventoryItem(id: $inventoryItemId) { inventoryLevel(locationId: $locationId, includeInactive: true) { isActive } }
  }
`;

/** Makes a location carry the item. No quantity is given, so what Shopify already holds there stays. */
const ACTIVATE_STOCK = `
  mutation saturnStockActivate($inventoryItemId: ID!, $locationId: ID!, $key: String!) {
    inventoryActivate(inventoryItemId: $inventoryItemId, locationId: $locationId) @idempotent(key: $key) {
      inventoryLevel { id }
      userErrors { field message }
    }
  }
`;

interface PendingRow {
  id: string;
  kind: "order" | "stock" | "customer" | "cost" | "product" | "order_address" | "order_lines";
  entity_id: string;
  detail: {
    delta?: number; location_id?: string; movement_id?: string;
    /** Stock: how often Shopify refused it. A refused key can never succeed, so the next try takes a new one. */
    round?: number;
    /** Stock: when it was first sent with the current key; gone once Shopify gave a clear "no". */
    sent_at?: string;
    /** Stock: a person was asked to compare the numbers; their "send again" is the answer. */
    asked?: boolean;
  } & EditFacts;
  requested_by: string | null;
  attempts: number;
  /** Changes whenever the row does: tells a newer save made while this one was being sent. */
  version: string;
}

export type PendingWriteStatus = "pending" | "succeeded" | "skipped" | "failed";

/** A product edit that hasn't reached Shopify yet, as the product page shows it. */
export interface OpenProductEdit {
  status: "pending" | "failed";
  /** Why (`NotSentCode`), when known: the page explains it in the user's language. */
  code: string | null;
  reason: string | null;
  since: string;
}

/** Saved again while it was about to be sent: the newer one goes with the next run, without using up a try. */
class NewerSaveError extends Error {}

/** The stock of an item that is still on its way to Shopify: sent after the item, never dropped. */
class WaitsForProductError extends Error {
  constructor() {
    super("Waiting for this product to be saved in Shopify first.");
  }
}

/**
 * Shopify remembers the key of a stock change for 24 hours. After that the
 * same key counts as a new change, so one whose answer never came must not be
 * sent again by itself: it may be in Shopify already.
 */
const KEY_REMEMBERED_MS = 23 * 3_600_000;
/** Sent at a time nobody wrote down: the person's "send again" takes a new key. */
const LONG_AGO = new Date(0).toISOString();
export class StockOutcomeUnknownError extends Error {
  constructor() {
    super("Shopify never confirmed this stock change, so it may already be there. Compare the quantity in Shopify; send it again only if the change is missing.");
  }
}

const MAYBE_SENT = "(kind = 'stock' and status = 'failed' and done_at is null and detail ? 'sent_at')";

/** What to do with a stock change before it is sent. Pure. */
export function stockSendPlan(detail: { round?: number; sent_at?: string; asked?: boolean }, now: Date): { round: number; ask: boolean } {
  const round = detail.round ?? 0;
  const late = detail.sent_at !== undefined && now.getTime() - Date.parse(detail.sent_at) > KEY_REMEMBERED_MS;
  if (!late) return { round, ask: false };
  return detail.asked ? { round: round + 1, ask: false } : { round, ask: true };
}

/** Whether an HTTP answer proves that Shopify did not carry out the call. Pure. */
export function surelyNotDone(status: number, codes: readonly (string | undefined)[]): boolean {
  if (status >= 400 && status < 500 && status !== 408) return true;
  return status < 400 && codes.length > 0 && codes.every((c) => c === "THROTTLED" || c === "ACCESS_DENIED");
}

/** One queued edit as the console shows it. */
export interface PendingWriteView {
  id: string;
  kind: PendingRow["kind"];
  entityId: string;
  status: PendingWriteStatus;
  attempts: number;
  lastError: string | null;
  createdAt: string;
  lastAttemptAt: string | null;
  nextAttemptAt: string | null;
  doneAt: string | null;
  /** Stock: which number to look at in Shopify. */
  stock: { sku: string | null; delta: number; location: string | null } | null;
  /** Shopify may have it already: only a person who looked there can say. */
  maybeSent: boolean;
}

/**
 * Wait before the next try of a failed edit: about 1, 5, 15, then 60 minutes,
 * with ±20% jitter so many failed edits don't all retry at the same moment.
 * Pure.
 */
export function nextAttemptDelayMs(attemptsSoFar: number, random: () => number = Math.random): number {
  const steps = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000];
  const base = steps[Math.min(Math.max(attemptsSoFar, 1), steps.length) - 1]!;
  return Math.round(base * (0.8 + 0.4 * random()));
}

/** Status after a failed try. Pure. */
export function statusAfterFailure(attemptsSoFar: number, maxAttempts = MAX_ATTEMPTS): PendingWriteStatus {
  return attemptsSoFar >= maxAttempts ? "failed" : "pending";
}

export interface PendingWritesReport {
  sent: number;
  /** Nothing to send (not in Shopify, or Shopify already shows it). */
  skipped: number;
  failed: number;
  errors: string[];
}

/** `SHOPIFY-123` → `gid://shopify/Location/123`; null for SATURN's own locations. */
export function shopifyLocationGid(code: string | null): string | null {
  const m = code ? /^SHOPIFY-(\d+)$/.exec(code) : null;
  return m ? `gid://shopify/Location/${m[1]}` : null;
}

/**
 * Sends to Shopify what PEOPLE changed in SATURN, and nothing else.
 *
 * Database triggers queue an order status, address or items, a stock
 * change, customer or cost a signed-in person changed (migrations
 * 20261210000500 and 20261212000200); a product whose immediate send failed
 * is queued by `ShopifyProductSync.pushOrQueue`. Each queued edit
 * is sent on its own inside `asPersonEdit`, the only place the write guard
 * lets a store change out. The rest of the sync only reads Shopify.
 */
export class ShopifyPendingWrites {
  constructor(
    private readonly pool: Pool,
    private readonly tokens: Pick<AdminTokenManager, "getAccessToken">,
    private readonly parts: {
      orders?: Pick<ShopifyOrderSync, "push"> | undefined;
      customers?: Pick<ShopifyCustomerSync, "pushOne"> | undefined;
      costs?: Pick<ShopifyCostSync, "pushOne"> | undefined;
      products?: Pick<ShopifyProductSync, "pushProduct"> | undefined;
      orderEdits?: Pick<ShopifyOrderEdits, "sendAddress" | "sendLines"> | undefined;
    },
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async run(tenantId: string, shop: string): Promise<PendingWritesReport> {
    const report: PendingWritesReport = { sent: 0, skipped: 0, failed: 0, errors: [] };
    const rows = await withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<PendingRow>(
        `select id, kind, entity_id, detail, requested_by, attempts, xmin::text as version
           from shopify_pending_writes
          where organization_id = $1 and done_at is null and status = 'pending'
            and attempts < $2 and (next_attempt_at is null or next_attempt_at <= now())
          -- In the order people made them; an edit that was tried goes to the
          -- back, so edits that must wait can't block the rest.
          order by coalesce(last_attempt_at, created_at), created_at
          limit $3`,
        [tenantId, MAX_ATTEMPTS, BATCH],
      );
      return r.rows;
    });
    for (const row of rows) {
      try {
        const sent = await asPersonEdit(row.requested_by, () => this.send(tenantId, shop, row));
        await this.finish(tenantId, row, sent ? null : "Nothing to send: not in Shopify or already the same there.", sent ? "succeeded" : "skipped");
        if (sent) report.sent += 1;
        else report.skipped += 1;
      } catch (error) {
        if (error instanceof NewerSaveError) {
          report.skipped += 1;
          continue;
        }
        if (error instanceof WaitsForProductError || (error instanceof MoneyPushBlockedError && waitsForCurrency(error.code))) {
          // Kept, without using up a try: the next sync sends it once its
          // product is in Shopify, or the store's currency is known and agrees
          // with the business.
          report.skipped += 1;
          await withOrg(this.pool, tenantId, (client) =>
            client.query(
              `update shopify_pending_writes set last_error = $3, last_attempt_at = now(), next_attempt_at = null
                where organization_id = $1 and id = $2 and done_at is null and (kind = 'stock' or xmin::text = $4)`,
              [tenantId, row.id, error.message.slice(0, 500), row.version],
            ),
          );
          continue;
        }
        if (error instanceof MoneyPushBlockedError) {
          // Not a failure to retry: sending it would put a price in the wrong
          // currency on the store. The reason says how to put it right.
          await this.finish(tenantId, row, error.message.slice(0, 500), "skipped");
          report.skipped += 1;
          continue;
        }
        const message = error instanceof Error ? error.message : String(error);
        report.failed += 1;
        if (report.errors.length < 5) report.errors.push(message);
        // Only a person can say whether it arrived: no further tries by itself.
        const attempts = error instanceof StockOutcomeUnknownError || error instanceof ChangedInShopifyError ? MAX_ATTEMPTS : row.attempts + 1;
        const code = error instanceof ProductNotSentError ? error.code : error instanceof ChangedInShopifyError ? "changed-in-shopify" : null;
        await withOrg(this.pool, tenantId, (client) =>
          client.query(
            `update shopify_pending_writes
                set attempts = $4, last_error = $3, last_attempt_at = now(), status = $5,
                    next_attempt_at = now() + ($6::double precision * interval '1 millisecond'),
                    detail = case when kind = 'product' or $7::text is not null then detail || jsonb_build_object('code', $7::text) else detail end
                             || case when $9::text is null then '{}'::jsonb else jsonb_build_object('theirs', $9::text) end
              where organization_id = $1 and id = $2 and done_at is null and (kind = 'stock' or xmin::text = $8)`,
            [tenantId, row.id, message.slice(0, 500), attempts, statusAfterFailure(attempts), nextAttemptDelayMs(attempts), code, row.version,
              error instanceof ChangedInShopifyError ? error.theirs : null],
          ),
        );
      }
    }
    return report;
  }

  private async send(tenantId: string, shop: string, row: PendingRow): Promise<boolean> {
    switch (row.kind) {
      case "order": {
        if (!this.parts.orders) return false;
        const r = await this.parts.orders.push(tenantId, shop, [row.entity_id]);
        if (r.failed > 0) throw new Error(r.errors[0] ?? "Shopify refused the order change.");
        return r.pushed > 0;
      }
      case "customer":
        return this.parts.customers ? this.parts.customers.pushOne(tenantId, shop, row.entity_id) : false;
      case "cost":
        return this.parts.costs ? this.parts.costs.pushOne(tenantId, shop, row.entity_id) : false;
      case "stock":
        return this.adjustStock(tenantId, shop, row);
      case "product": {
        if (!this.parts.products) return false;
        const r = await this.parts.products.pushProduct(tenantId, row.entity_id);
        if (r?.status === "failed") {
          const message = r.error ?? "Shopify refused the product.";
          throw r.errorCode ? new ProductNotSentError(r.errorCode as NotSentCode, message) : new Error(message);
        }
        const blocked = r?.problems.find((p) => isMoneyPushBlockCode(p.code));
        if (blocked && isMoneyPushBlockCode(blocked.code)) {
          throw new MoneyPushBlockedError({ code: blocked.code, detail: blocked.detail ?? "Not sent: currency." });
        }
        // Sent only when Shopify confirmed it (`pushProduct` then closed the edit itself).
        return r !== null && r.pushed > 0;
      }
      case "order_address":
        return this.parts.orderEdits ? this.parts.orderEdits.sendAddress(tenantId, shop, row.entity_id, row.detail, (sent) => this.rememberSent(tenantId, row, sent)) : false;
      case "order_lines":
        return this.parts.orderEdits ? this.parts.orderEdits.sendLines(tenantId, shop, row.entity_id, row.detail, (sent) => this.rememberSent(tenantId, row, sent)) : false;
    }
  }

  /** The store's next state is ours: written down before it goes out, so a lost answer or a newer save is not taken for somebody else's change. */
  private async rememberSent(tenantId: string, row: PendingRow, sent: string): Promise<void> {
    const kept = await withOrg(this.pool, tenantId, (client) => client.query<{ version: string }>(
      `update shopify_pending_writes set detail = detail || jsonb_build_object('sent', jsonb_path_query_array(
                coalesce(detail -> 'sent', '[]') || to_jsonb($3::text), '$[last - 4 to last]'))
        where organization_id = $1 and id = $2 and done_at is null and xmin::text = $4 returning xmin::text as version`,
      [tenantId, row.id, sent, row.version]));
    if (!kept.rows[0]) throw new NewerSaveError();
    row.version = kept.rows[0].version;
  }

  /** Applies the person's stock change to Shopify as the same delta. */
  private async adjustStock(tenantId: string, shop: string, row: PendingRow): Promise<boolean> {
    const delta = Number(row.detail.delta ?? 0);
    if (!delta || !row.detail.location_id) return false;
    const target = await withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{ inventory_item_id: string | null; code: string | null; product_waits: boolean }>(
        `select (select l.inventory_item_id from shopify_variant_links l
                  where l.organization_id = $1 and l.variant_id = $2) as inventory_item_id,
                (select loc.code from locations loc where loc.id = $3) as code,
                -- Not sent yet, or refused (such as a price in another currency)
                -- until a person corrects it. "Nothing to send" is no reason to wait.
                coalesce((select w.status in ('pending', 'failed') or (w.status = 'skipped' and w.last_error not like 'Nothing to send%')
                            from variants v join shopify_pending_writes w
                              on w.organization_id = v.organization_id and w.entity_id = v.product_id and w.kind = 'product'
                           where v.organization_id = $1 and v.id = $2
                           order by (w.done_at is null) desc, w.created_at desc limit 1), false) as product_waits`,
        [tenantId, row.entity_id, row.detail.location_id],
      );
      return r.rows[0];
    });
    const locationId = shopifyLocationGid(target?.code ?? null);
    if (locationId && !target?.inventory_item_id && target?.product_waits) throw new WaitsForProductError();
    if (!target?.inventory_item_id || !locationId) return false;
    const token = await this.tokens.getAccessToken(tenantId);
    /** Whether Shopify may have carried out the last call without telling us. */
    let unclear = false;
    const graphql = async <T>(query: string, variables: Record<string, unknown>): Promise<T> => {
      unclear = true;
      const response = await this.fetchImpl(adminGraphqlUrl(shop), {
        method: "POST",
        headers: { "content-type": "application/json", "X-Shopify-Access-Token": token },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(20_000),
      }).catch((error: unknown) => {
        if (error instanceof ShopifyReadOnlyError) unclear = false; // SATURN itself kept it back
        throw error;
      });
      const payload = (await response.json().catch(() => null)) as { data?: T; errors?: Array<{ message?: string; extensions?: { code?: string } }> } | null;
      if (payload?.data) unclear = false;
      else unclear = !surelyNotDone(response.status, (payload?.errors ?? []).map((e) => e.extensions?.code));
      if (!response.ok || !payload?.data) {
        throw new Error(payload?.errors?.[0]?.message ?? `Shopify answered ${response.status}.`);
      }
      return payload.data;
    };
    const movement = row.detail.movement_id ?? row.id;
    const inventoryItemId = target.inventory_item_id;
    const adjust = (key: string) =>
      graphql<{ inventoryAdjustQuantities?: { userErrors: Array<{ message: string; code?: string | null }> } }>(ADJUST_STOCK, {
        // The same movement never applies twice, even if a retry repeats it.
        key,
        input: {
          name: "available",
          reason: "correction",
          referenceDocumentUri: `gid://saturn/StockMovement/${movement}`,
          // A change on top of whatever is there now, so no earlier number to compare.
          changes: [{ delta, inventoryItemId, locationId, changeFromQuantity: null }],
        },
      });
    const remember = (change: Record<string, unknown>) =>
      withOrg(this.pool, tenantId, (client) => client.query(
        `update shopify_pending_writes set detail = (detail - 'sent_at' - 'asked') || $3::jsonb where organization_id = $1 and id = $2`,
        [tenantId, row.id, JSON.stringify(change)]));
    const plan = stockSendPlan(row.detail, new Date());
    if (plan.ask) {
      await remember({ sent_at: row.detail.sent_at, asked: true });
      throw new StockOutcomeUnknownError();
    }
    // Asking again changes nothing in Shopify, so this may break off anywhere.
    // Only for stock coming in: writing off what is left there must not put the item on sale again.
    const level = delta > 0
      ? (await graphql<{ inventoryItem: { inventoryLevel: { isActive: boolean } | null } | null }>(STOCKED_HERE, { inventoryItemId, locationId })).inventoryItem?.inventoryLevel
      : undefined;
    if (delta > 0 && level?.isActive !== true) {
      const activated = await graphql<{ inventoryActivate?: { userErrors: Array<{ message: string }> } }>(ACTIVATE_STOCK, { inventoryItemId, locationId, key: randomUUID() });
      const activateError = activated.inventoryActivate?.userErrors[0];
      if (activateError) throw new Error(activateError.message);
    }
    let round = plan.round;
    // Written down before it goes out, so even a crash leaves its trace.
    const sentAt = round === (row.detail.round ?? 0) ? row.detail.sent_at : undefined;
    await remember({ round, sent_at: sentAt ?? new Date().toISOString() });
    const keyOf = (n: number) => `saturn-stock-${movement}${n ? `-${n}` : ""}`;
    /** One try; a clear "no" changed nothing, and the next try needs a new key. */
    const attempt = async () => {
      try {
        const error = (await adjust(keyOf(round))).inventoryAdjustQuantities?.userErrors[0];
        // Shopify knows this key from a call written differently (an older SATURN), and does not say how that one ended.
        if (error?.code === "IDEMPOTENCY_KEY_PARAMETER_MISMATCH") {
          await remember({ round, sent_at: LONG_AGO, asked: true });
          throw new StockOutcomeUnknownError();
        }
        // Our earlier call is still being worked on: ask again later, with the same key.
        if (error && error.code !== "IDEMPOTENCY_CONCURRENT_REQUEST") {
          round += 1;
          await remember({ round });
        }
        return error;
      } catch (error) {
        // This call did nothing; an earlier one with the same key may still have.
        if (!unclear && !(error instanceof StockOutcomeUnknownError)) await remember({ round, ...(sentAt ? { sent_at: sentAt } : {}) });
        throw error;
      }
    };
    let err = await attempt();
    // An earlier try with this key was refused (from before SATURN counted them).
    if (err?.code === "IDEMPOTENCY_PREVIOUS_ATTEMPT_FAILED") {
      await remember({ round, sent_at: new Date().toISOString() });
      err = await attempt();
    }
    if (err) throw new Error(err.message);
    return true;
  }

  /** A record saved again while it was being sent keeps its place: that newer save still has to go. */
  private finish(tenantId: string, row: PendingRow, note: string | null, status: "succeeded" | "skipped"): Promise<boolean> {
    return withOrg(this.pool, tenantId, async (client) => {
      const closed = await client.query(
        `update shopify_pending_writes set done_at = now(), last_error = $3, status = $4, last_attempt_at = now()
          where organization_id = $1 and id = $2 and done_at is null and (kind = 'stock' or xmin::text = $5)`,
        [tenantId, row.id, note, status, row.version],
      );
      // Both sides have the change now: the number they agree on moves with it,
      // or the stock step would take it for two changes and add it twice.
      if (row.kind === "stock" && status === "succeeded" && closed.rowCount) {
        await client.query(
          `update shopify_stock_state set last_quantity = last_quantity + $4
            where organization_id = $1 and variant_id = $2 and location_id = $3`,
          [tenantId, row.entity_id, row.detail.location_id, Number(row.detail.delta ?? 0)],
        );
      }
      return (closed.rowCount ?? 0) > 0;
    });
  }

  /**
   * The product's edit that hasn't reached Shopify, with the reason; null
   * when everything was sent. Read by the server: who may see the product
   * may see this, and the queue's own read right is about orders.
   */
  async openProductEdit(tenantId: string, productId: string): Promise<OpenProductEdit | null> {
    return runAsServer(() =>
      withOrg(this.pool, tenantId, async (client) => {
        const r = await client.query<{ status: "pending" | "failed"; code: string | null; last_error: string | null; created_at: Date }>(
          `select status, detail ->> 'code' as code, last_error, created_at
             from shopify_pending_writes
            where organization_id = $1 and kind = 'product' and entity_id = $2 and done_at is null`,
          [tenantId, productId],
        );
        const row = r.rows[0];
        return row ? { status: row.status, code: row.code, reason: row.last_error, since: row.created_at.toISOString() } : null;
      }),
    );
  }

  /** Newest first; open edits (pending, failed) unless `status` says otherwise. */
  async list(
    tenantId: string,
    filter: { status?: PendingWriteStatus | "open"; limit?: number; before?: string | null } = {},
  ): Promise<PendingWriteView[]> {
    const status = filter.status ?? "open";
    const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{
        id: string; kind: PendingRow["kind"]; entity_id: string; status: PendingWriteStatus; attempts: number;
        last_error: string | null; created_at: Date; last_attempt_at: Date | null; next_attempt_at: Date | null; done_at: Date | null;
        sku: string | null; delta: string | null; location: string | null; maybe_sent: boolean;
      }>(
        `select id, kind, entity_id, status, attempts, last_error, created_at, last_attempt_at, next_attempt_at, done_at,
                case when kind = 'stock' then detail ->> 'delta' end as delta,
                case when kind = 'stock' then (select v.sku from variants v where v.organization_id = $1 and v.id = entity_id) end as sku,
                case when kind = 'stock' then (select l.name from locations l where l.organization_id = $1 and l.id::text = detail ->> 'location_id') end as location,
                ${MAYBE_SENT} as maybe_sent
           from shopify_pending_writes
          where organization_id = $1
            and (case when $2 = 'open' then done_at is null else status = $2 end)
            and ($3::timestamptz is null or created_at < $3::timestamptz)
          order by created_at desc
          limit $4`,
        [tenantId, status, filter.before ?? null, limit],
      );
      return r.rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        entityId: row.entity_id,
        status: row.status,
        attempts: row.attempts,
        lastError: row.last_error,
        createdAt: row.created_at.toISOString(),
        lastAttemptAt: row.last_attempt_at?.toISOString() ?? null,
        nextAttemptAt: row.next_attempt_at?.toISOString() ?? null,
        doneAt: row.done_at?.toISOString() ?? null,
        stock: row.delta === null ? null : { sku: row.sku, delta: Number(row.delta), location: row.location },
        maybeSent: row.maybe_sent,
      }));
    });
  }

  /** Counts per status of the edits still open, for the health screen. */
  async openCounts(tenantId: string): Promise<{ pending: number; failed: number; oldestPendingAt: string | null }> {
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{ pending: number; failed: number; oldest: Date | null }>(
        `select count(*) filter (where status = 'pending')::int as pending,
                count(*) filter (where status = 'failed')::int as failed,
                min(created_at) filter (where status = 'pending') as oldest
           from shopify_pending_writes
          where organization_id = $1 and done_at is null`,
        [tenantId],
      );
      const row = r.rows[0];
      return { pending: row?.pending ?? 0, failed: row?.failed ?? 0, oldestPendingAt: row?.oldest?.toISOString() ?? null };
    });
  }

  /**
   * A person tells Shopify about an order cancelled here by a customer or a
   * rule. False when there is nothing to tell: not a cancelled store order,
   * or cancelled there already.
   */
  async sendCancellation(tenantId: string, orderId: string, userId: string): Promise<boolean> {
    return runAsServer(() => withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query(
        `update shopify_order_imports i set pushed_status = null, push_error = null from orders o
          where i.organization_id = $1 and i.order_id = $2 and i.status = 'imported' and coalesce(i.shopify_status, 'open') = 'open'
            -- Sent a moment ago: Shopify cancels in its own time.
            and not (i.pushed_status is not distinct from 'cancelled' and i.pushed_at > now() - interval '2 hours')
            and o.organization_id = $1 and o.id = i.order_id and o.status = 'cancelled'`, [tenantId, orderId]);
      if ((r.rowCount ?? 0) === 0) return false;
      await client.query("select queue_shopify_write($1, 'order', $2, jsonb_build_object('to', 'cancelled'), $3)", [tenantId, orderId, userId]);
      return ((await client.query("select 1 from shopify_pending_writes where organization_id = $1 and kind = 'order' and entity_id = $2 and done_at is null and status = 'pending'", [tenantId, orderId])).rowCount ?? 0) > 0;
    }));
  }

  /**
   * A person looked in Shopify and found a stock change there whose answer
   * never came: closed as sent, and never sent again. Only where that is in
   * doubt; false otherwise.
   */
  async markArrived(tenantId: string, id: string): Promise<boolean> {
    return runAsServer(async () => {
      const row = await withOrg(this.pool, tenantId, async (client) => (await client.query<PendingRow>(
        `select id, kind, entity_id, detail, requested_by, attempts, xmin::text as version
           from shopify_pending_writes where organization_id = $1 and id = $2 and ${MAYBE_SENT}`, [tenantId, id])).rows[0]);
      return row ? this.finish(tenantId, row, "A person found it in Shopify.", "succeeded") : false;
    });
  }

  /**
   * A person asks for a failed (or waiting) edit to be sent again at the next
   * sync. Returns false when no such open edit exists.
   */
  async retry(tenantId: string, id: string): Promise<boolean> {
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query(
        `update shopify_pending_writes set status = 'pending', attempts = 0, next_attempt_at = null,
                detail = case when detail ->> 'code' = 'changed-in-shopify' then (detail - 'code' - 'theirs') || jsonb_build_object('mine', detail -> 'theirs') else detail end
          where organization_id = $1 and id = $2 and done_at is null`,
        [tenantId, id],
      );
      return (r.rowCount ?? 0) > 0;
    });
  }
}
