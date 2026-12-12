import type { Pool } from "pg";

import { withOrg } from "../../../../infrastructure/supabase/with-org";
import type { AdminTokenManager } from "./admin-token";
import type { ShopifyCostSync } from "./cost-sync";
import type { ShopifyCustomerSync } from "./customer-sync";
import type { ShopifyOrderEdits } from "./order-edits";
import type { ShopifyOrderSync } from "./order-sync";
import type { ShopifyProductSync } from "./product-sync";
import { asPersonEdit } from "./write-guard";

const API_VERSION = "2026-01";
/** After this many failed tries an edit is left for a person to look at. */
const MAX_ATTEMPTS = 5;
const BATCH = 200;

const ADJUST_STOCK = `
  mutation saturnStockAdjust($input: InventoryAdjustQuantitiesInput!, $key: String!) {
    inventoryAdjustQuantities(input: $input) @idempotent(key: $key) {
      userErrors { field message }
      inventoryAdjustmentGroup { id }
    }
  }
`;

interface PendingRow {
  id: string;
  kind: "order" | "stock" | "customer" | "cost" | "product" | "order_address" | "order_lines";
  entity_id: string;
  detail: { delta?: number; location_id?: string; movement_id?: string };
  requested_by: string | null;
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
        `select id, kind, entity_id, detail, requested_by
           from shopify_pending_writes
          where organization_id = $1 and done_at is null and attempts < $2
          order by created_at
          limit $3`,
        [tenantId, MAX_ATTEMPTS, BATCH],
      );
      return r.rows;
    });
    for (const row of rows) {
      try {
        const sent = await asPersonEdit(row.requested_by, () => this.send(tenantId, shop, row));
        await this.finish(tenantId, row.id, sent ? null : "Nothing to send: not in Shopify or already the same there.");
        if (sent) report.sent += 1;
        else report.skipped += 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        report.failed += 1;
        if (report.errors.length < 5) report.errors.push(message);
        await withOrg(this.pool, tenantId, (client) =>
          client.query(
            `update shopify_pending_writes set attempts = attempts + 1, last_error = $3
              where organization_id = $1 and id = $2`,
            [tenantId, row.id, message.slice(0, 500)],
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
        if (r?.status === "failed") throw new Error(r.error ?? "Shopify refused the product.");
        return r !== null;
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
      const r = await client.query<{ inventory_item_id: string | null; code: string | null }>(
        `select (select l.inventory_item_id from shopify_variant_links l
                  where l.organization_id = $1 and l.variant_id = $2) as inventory_item_id,
                (select loc.code from locations loc where loc.id = $3) as code`,
        [tenantId, row.entity_id, row.detail.location_id],
      );
      return r.rows[0];
    });
    const locationId = shopifyLocationGid(target?.code ?? null);
    if (!target?.inventory_item_id || !locationId) return false;
    const token = await this.tokens.getAccessToken(tenantId);
    const response = await this.fetchImpl(`https://${shop}/admin/api/${API_VERSION}/graphql.json`, {
      method: "POST",
      headers: { "content-type": "application/json", "X-Shopify-Access-Token": token },
      body: JSON.stringify({
        query: ADJUST_STOCK,
        variables: {
          // The same movement never applies twice, even if a retry repeats it.
          key: `saturn-stock-${row.detail.movement_id ?? row.id}`,
          input: {
            name: "available",
            reason: "correction",
            referenceDocumentUri: `gid://saturn/StockMovement/${row.detail.movement_id ?? row.id}`,
            changes: [{ delta, inventoryItemId: target.inventory_item_id, locationId }],
          },
        },
      }),
      signal: AbortSignal.timeout(20_000),
    });
    const payload = (await response.json().catch(() => null)) as {
      data?: { inventoryAdjustQuantities?: { userErrors: Array<{ message: string }> } };
      errors?: Array<{ message?: string }>;
    } | null;
    if (!response.ok || !payload?.data) {
      throw new Error(payload?.errors?.[0]?.message ?? `Shopify answered ${response.status}.`);
    }
    const err = payload.data.inventoryAdjustQuantities?.userErrors[0];
    if (err) throw new Error(err.message);
    return true;
  }

  private finish(tenantId: string, id: string, note: string | null): Promise<unknown> {
    return withOrg(this.pool, tenantId, (client) =>
      client.query(
        `update shopify_pending_writes set done_at = now(), last_error = $3
          where organization_id = $1 and id = $2`,
        [tenantId, id, note],
      ),
    );
  }
}
