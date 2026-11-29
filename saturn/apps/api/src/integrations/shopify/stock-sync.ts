import { withOrg } from "../../supabase/with-org";
import type { Pool } from "pg";

import type { InventoryService } from "../../inventory/service";
import type { AdjustmentService } from "../../stock/adjustment-service";
import { ShopifyAdminAuthError } from "./admin-auth";
import type { AdminTokenManager } from "./admin-token";
import { ShopifySettingsError } from "./service";

const API_VERSION = "2025-01";
const LEVELS_PAGE = 250;

export interface StockSyncReport {
  status: "success" | "failed";
  /** Shopify locations read. */
  locations: number;
  /** SATURN locations created for Shopify locations seen for the first time. */
  locationsCreated: number;
  /** Variant/location balances changed to match Shopify. */
  adjusted: number;
  /** Balances that already matched. */
  unchanged: number;
  /** Shopify items with no linked SATURN variant (run "Sync products" first). */
  unlinked: number;
  failed: number;
  error: string | null;
  finishedAt: string;
}

interface ShopifyLocation {
  id: string;
  name: string;
  isActive: boolean;
}

interface LevelsPage {
  location: {
    inventoryLevels: {
      pageInfo: { hasNextPage: boolean; endCursor: string | null };
      nodes: Array<{
        item: { id: string } | null;
        quantities: Array<{ name: string; quantity: number }>;
      }>;
    };
  } | null;
}

const LOCATIONS_QUERY = `
  query stockLocations {
    locations(first: 50) { nodes { id name isActive } }
  }
`;

const LEVELS_QUERY = `
  query stockLevels($id: ID!, $cursor: String) {
    location(id: $id) {
      inventoryLevels(first: ${LEVELS_PAGE}, after: $cursor) {
        pageInfo { hasNextPage endCursor }
        nodes { item { id } quantities(names: ["available"]) { name quantity } }
      }
    }
  }
`;

/** `gid://shopify/Location/123` → `SHOPIFY-123`, the SATURN location code. */
export function locationCode(gid: string): string {
  return `SHOPIFY-${gid.slice(gid.lastIndexOf("/") + 1)}`;
}

/** The quantity Shopify can sell: "available", never below zero. */
export function availableOf(
  quantities: Array<{ name: string; quantity: number }>,
): number {
  const q = quantities.find((item) => item.name === "available")?.quantity ?? 0;
  return Math.max(0, q);
}

/**
 * Mirrors the connected store's stock into SATURN: every active Shopify
 * location becomes a SATURN location (code `SHOPIFY-<id>`), and each linked
 * variant's on-hand balance there is set to Shopify's available quantity
 * through a normal, audited adjustment (reason CORRECTION). Safe to rerun:
 * balances that already match are left alone.
 */
export class ShopifyStockSync {
  constructor(
    private readonly pool: Pool,
    private readonly tokens: AdminTokenManager,
    private readonly inventory: InventoryService,
    private readonly adjustments: AdjustmentService,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async run(tenantId: string, actorId: string | null): Promise<StockSyncReport> {
    const report: StockSyncReport = {
      status: "failed",
      locations: 0,
      locationsCreated: 0,
      adjusted: 0,
      unchanged: 0,
      unlinked: 0,
      failed: 0,
      error: null,
      finishedAt: new Date().toISOString(),
    };
    try {
      const shop = await withOrg(this.pool, tenantId, async (client) => {
        const r = await client.query<{ shop_domain: string }>(
          `select shop_domain from shopify_connections
            where organization_id = $1 and active and auth_type is not null`,
          [tenantId],
        );
        return r.rows[0]?.shop_domain ?? null;
      });
      if (!shop) throw new ShopifySettingsError("The Shopify store is not connected.");
      const token = await this.tokens.getAccessToken(tenantId);

      const links = await withOrg(this.pool, tenantId, async (client) => {
        const r = await client.query<{ inventory_item_id: string; variant_id: string }>(
          `select inventory_item_id, variant_id from shopify_variant_links
            where organization_id = $1 and inventory_item_id is not null`,
          [tenantId],
        );
        return new Map(r.rows.map((row) => [row.inventory_item_id, row.variant_id]));
      });

      const data = await this.graphql<{ locations: { nodes: ShopifyLocation[] } }>(
        shop,
        token,
        LOCATIONS_QUERY,
        {},
      );
      const existing = await this.inventory.listLocations(tenantId, { limit: 200 });
      const actor = actorId ? { type: "user" as const, id: actorId } : null;

      for (const shopLocation of data.locations.nodes.filter((l) => l.isActive)) {
        report.locations += 1;
        const code = locationCode(shopLocation.id);
        let location = existing.find((l) => l.code === code);
        if (!location) {
          location = await this.inventory.createLocation(
            { type: "warehouse", name: shopLocation.name, code },
            tenantId,
          );
          existing.push(location);
          report.locationsCreated += 1;
        }

        const balances = await withOrg(this.pool, tenantId, async (client) => {
          const r = await client.query<{ variant_id: string; quantity: number }>(
            `select variant_id, quantity from stock_balances
              where organization_id = $1 and location_id = $2 and bucket = 'on_hand'`,
            [tenantId, location!.id],
          );
          return new Map(r.rows.map((row) => [row.variant_id, row.quantity]));
        });

        let cursor: string | null = null;
        for (;;) {
          const page: LevelsPage = await this.graphql<LevelsPage>(shop, token, LEVELS_QUERY, {
            id: shopLocation.id,
            cursor,
          });
          const levels = page.location?.inventoryLevels;
          if (!levels) break;
          for (const level of levels.nodes) {
            const variantId = level.item ? links.get(level.item.id) : undefined;
            if (!variantId) {
              report.unlinked += 1;
              continue;
            }
            const target = availableOf(level.quantities);
            const delta = target - (balances.get(variantId) ?? 0);
            if (delta === 0) {
              report.unchanged += 1;
              continue;
            }
            try {
              await this.adjustments.adjust(
                {
                  variantId,
                  locationId: location.id,
                  bucket: "on_hand",
                  delta,
                  reason: "CORRECTION",
                  reference: "shopify-stock-sync",
                },
                tenantId,
                actor,
              );
              report.adjusted += 1;
            } catch {
              report.failed += 1;
            }
          }
          if (!levels.pageInfo.hasNextPage) break;
          cursor = levels.pageInfo.endCursor;
        }
      }
      report.status = "success";
    } catch (error) {
      report.error = error instanceof Error ? error.message : "Unexpected error.";
    } finally {
      report.finishedAt = new Date().toISOString();
    }
    return report;
  }

  private async graphql<T>(
    shop: string,
    token: string,
    query: string,
    variables: Record<string, unknown>,
  ): Promise<T> {
    const response = await this.fetchImpl(
      `https://${shop}/admin/api/${API_VERSION}/graphql.json`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "X-Shopify-Access-Token": token },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(20_000),
      },
    );
    if (response.status === 401 || response.status === 403) {
      throw new ShopifyAdminAuthError(
        `Shopify refused the access token (${response.status}); check its scopes.`,
      );
    }
    if (!response.ok) throw new Error(`Shopify answered HTTP ${response.status}.`);
    const body = (await response.json()) as { data?: unknown; errors?: Array<{ message: string }> };
    if (body.errors && body.errors.length > 0) {
      throw new Error(`Shopify: ${body.errors[0]?.message ?? "unknown error"}`);
    }
    return body.data as T;
  }
}
