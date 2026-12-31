import type { Pool } from "pg";

import { runAsServer } from "../../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../../infrastructure/supabase/with-org";
import type { AdminTokenManager } from "./admin-token";
import type { ShopifyCostSync } from "./cost-sync";
import { isMoneyPushBlockCode, MoneyPushBlockedError, waitsForCurrency } from "./currency-guard";
import type { ShopifyCustomerSync } from "./customer-sync";
import type { ShopifyOrderEdits } from "./order-edits";
import type { ShopifyOrderSync } from "./order-sync";
import type { ShopifyProductSync } from "./product-sync";
import { ProductNotSentError, type NotSentCode } from "./product-variants";
import { asPersonEdit } from "./write-guard";

const API_VERSION = "2026-01";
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

/** Lets a location stock the item (2026-01 refuses quantities at a location that doesn't). */
const ACTIVATE_STOCK = `
  mutation saturnStockActivate($inventoryItemId: ID!, $locationId: ID!) {
    inventoryActivate(inventoryItemId: $inventoryItemId, locationId: $locationId) {
      inventoryLevel { id }
      userErrors { field message }
    }
  }
`;

/**
 * Whether Shopify refused a stock change because the location doesn't stock
 * the item yet (e.g. the first transfer into a second Shopify location). Pure.
 */
export function isNotStockedAtLocation(error: { code?: string | null; message?: string } | undefined): boolean {
  if (!error) return false;
  return error.code === "ITEM_NOT_STOCKED_AT_LOCATION" || /not stocked at the location/i.test(error.message ?? "");
}

interface PendingRow {
  id: string;
  kind: "order" | "stock" | "customer" | "cost" | "product" | "order_address" | "order_lines";
  entity_id: string;
  detail: { delta?: number; location_id?: string; movement_id?: string };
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

/** The stock of an item that is still on its way to Shopify: sent after the item, never dropped. */
class WaitsForProductError extends Error {
  constructor() {
    super("Waiting for this product to be saved in Shopify first.");
  }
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
        if (error instanceof WaitsForProductError || (error instanceof MoneyPushBlockedError && waitsForCurrency(error.code))) {
          // Kept, without using up a try: the next sync sends it once its
          // product is in Shopify, or the store's currency is known and agrees
          // with the business.
          report.skipped += 1;
          await withOrg(this.pool, tenantId, (client) =>
            client.query(
              `update shopify_pending_writes set last_error = $3, last_attempt_at = now(), next_attempt_at = null
                where organization_id = $1 and id = $2 and (kind <> 'product' or xmin::text = $4)`,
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
        const attempts = row.attempts + 1;
        const code = error instanceof ProductNotSentError ? error.code : null;
        await withOrg(this.pool, tenantId, (client) =>
          client.query(
            `update shopify_pending_writes
                set attempts = $4, last_error = $3, last_attempt_at = now(), status = $5,
                    next_attempt_at = now() + ($6::double precision * interval '1 millisecond'),
                    detail = case when kind = 'product' then detail || jsonb_build_object('code', $7::text) else detail end
              where organization_id = $1 and id = $2 and (kind <> 'product' or xmin::text = $8)`,
            [tenantId, row.id, message.slice(0, 500), attempts, statusAfterFailure(attempts), nextAttemptDelayMs(attempts), code, row.version],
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
        return this.parts.orderEdits ? this.parts.orderEdits.sendAddress(tenantId, shop, row.entity_id) : false;
      case "order_lines":
        return this.parts.orderEdits ? this.parts.orderEdits.sendLines(tenantId, shop, row.entity_id) : false;
    }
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
    const graphql = async <T>(query: string, variables: Record<string, unknown>): Promise<T> => {
      const response = await this.fetchImpl(`https://${shop}/admin/api/${API_VERSION}/graphql.json`, {
        method: "POST",
        headers: { "content-type": "application/json", "X-Shopify-Access-Token": token },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(20_000),
      });
      const payload = (await response.json().catch(() => null)) as { data?: T; errors?: Array<{ message?: string }> } | null;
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
          changes: [{ delta, inventoryItemId, locationId }],
        },
      });
    let err = (await adjust(`saturn-stock-${movement}`)).inventoryAdjustQuantities?.userErrors[0];
    if (isNotStockedAtLocation(err)) {
      // First stock at this Shopify location: let it stock the item, then
      // apply the change. The refused call changed nothing, so a new key is safe.
      const activated = await graphql<{ inventoryActivate?: { userErrors: Array<{ message: string }> } }>(ACTIVATE_STOCK, {
        inventoryItemId,
        locationId,
      });
      const activateError = activated.inventoryActivate?.userErrors[0];
      if (activateError) throw new Error(activateError.message);
      err = (await adjust(`saturn-stock-${movement}-activated`)).inventoryAdjustQuantities?.userErrors[0];
    }
    if (err) throw new Error(err.message);
    return true;
  }

  /** A product saved again while it was being sent keeps its place: that newer save still has to go. */
  private finish(tenantId: string, row: PendingRow, note: string | null, status: "succeeded" | "skipped"): Promise<unknown> {
    return withOrg(this.pool, tenantId, (client) =>
      client.query(
        `update shopify_pending_writes set done_at = now(), last_error = $3, status = $4, last_attempt_at = now()
          where organization_id = $1 and id = $2 and (kind <> 'product' or (done_at is null and xmin::text = $5))`,
        [tenantId, row.id, note, status, row.version],
      ),
    );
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
      }>(
        `select id, kind, entity_id, status, attempts, last_error, created_at, last_attempt_at, next_attempt_at, done_at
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
   * A person asks for a failed (or waiting) edit to be sent again at the next
   * sync. Returns false when no such open edit exists.
   */
  async retry(tenantId: string, id: string): Promise<boolean> {
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query(
        `update shopify_pending_writes set status = 'pending', attempts = 0, next_attempt_at = null
          where organization_id = $1 and id = $2 and done_at is null`,
        [tenantId, id],
      );
      return (r.rowCount ?? 0) > 0;
    });
  }
}
