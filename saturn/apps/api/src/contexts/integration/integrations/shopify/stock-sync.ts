import { withOrg } from "../../../../infrastructure/supabase/with-org";
import { writableShops } from "./write-guard";
import type { Pool } from "pg";

import type { InventoryService } from "../../../inventory/inventory/service";
import type { AdjustmentService } from "../../../inventory/stock/adjustment-service";
import { ShopifyAdminAuthError } from "./admin-auth";
import type { AdminTokenManager } from "./admin-token";
import { ShopifySettingsError } from "./service";

const API_VERSION = "2026-01";
const LEVELS_PAGE = 250;
/** Shopify accepts up to 250 quantities per inventorySetQuantities call. */
const PUSH_BATCH = 100;

export interface StockSyncReport {
  status: "success" | "failed";
  /** Shopify locations read. */
  locations: number;
  /** SATURN locations created for Shopify locations seen for the first time. */
  locationsCreated: number;
  /** SATURN balances changed because Shopify's stock changed. */
  adjusted: number;
  /** Shopify quantities changed because SATURN's stock changed. */
  pushed: number;
  /** Balances already in step. */
  unchanged: number;
  /** Changed on both sides at the same moment; merged on the next sync. */
  conflicts: number;
  /** Shopify items with no linked SATURN variant (products not synced yet). */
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
        nodes { item { id } quantities(names: ["on_hand", "available"]) { name quantity } }
      }
    }
  }
`;

const SET_QUANTITIES = `
  mutation setStock($input: InventorySetQuantitiesInput!) {
    inventorySetQuantities(input: $input) { userErrors { field message } }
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

/** Physical stock in Shopify: "on_hand" (committed units still count). */
export function onHandOf(quantities: Array<{ name: string; quantity: number }>): number {
  return quantities.find((item) => item.name === "on_hand")?.quantity ?? 0;
}

/**
 * Three-way stock merge for one item at one location.
 *
 * `agreed` is the quantity both sides had after the last sync (null the first
 * time). Each side's change since then is applied on top, so a sale in
 * Shopify and a recount in SATURN made in the same hour both survive:
 * merged = agreed + (shopify − agreed) + (saturn − agreed). The first time,
 * Shopify (the store's existing record) wins. Never below zero.
 */
export function mergeStock(
  shopify: number,
  saturn: number,
  agreed: number | null,
): { merged: number; adjustSaturn: number; setShopify: number | null; agreed: number } {
  // Raw arithmetic on Shopify's real number (it can be negative when an item
  // was oversold); only SATURN's own stock is kept at zero or above.
  const raw = agreed === null ? shopify : shopify + saturn - agreed;
  const merged = Math.max(0, raw);
  // An oversold Shopify item is left to Shopify's own accounting unless
  // SATURN actually has stock to report.
  const setShopify = merged !== shopify && !(shopify < 0 && merged === 0) ? merged : null;
  return {
    merged,
    adjustSaturn: merged - saturn,
    setShopify,
    // What both sides now agree on, in Shopify's terms.
    agreed: setShopify === null ? shopify : merged,
  };
}

interface PendingPush {
  inventoryItemId: string;
  locationId: string;
  quantity: number;
  compareQuantity: number;
  variantId: string;
  saturnLocationId: string;
}

/**
 * Two-way stock between SATURN and Shopify. Every active Shopify location is a
 * SATURN location (code `SHOPIFY-<id>`); for each linked item there, the
 * on-hand quantities are three-way merged (see `mergeStock`):
 *
 * - SATURN's balance moves by Shopify's change, through a normal audited
 *   adjustment (reason CORRECTION, reference `shopify-stock-sync`);
 * - Shopify's on-hand moves by SATURN's change, written with
 *   `compareQuantity`, so a change made in Shopify a moment earlier is never
 *   overwritten — that item is merged again on the next sync.
 *
 * On-hand (not "available") is compared on both sides: Shopify's available
 * already excludes its open orders, while SATURN keeps reservations apart, so
 * comparing available would count every open order twice. When SATURN fulfils
 * an order in Shopify, the order sync lowers the agreed baseline by the same
 * units, so that parcel isn't counted twice either.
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
      pushed: 0,
      unchanged: 0,
      conflicts: 0,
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
      const writes = writableShops()(shop);

      const links = await withOrg(this.pool, tenantId, async (client) => {
        const r = await client.query<{ inventory_item_id: string; variant_id: string }>(
          `select inventory_item_id, variant_id from shopify_variant_links
            where organization_id = $1 and inventory_item_id is not null`,
          [tenantId],
        );
        return new Map(r.rows.map((row) => [row.inventory_item_id, row.variant_id]));
      });

      const data = await this.graphql<{ locations: { nodes: ShopifyLocation[] } }>(shop, token, LOCATIONS_QUERY, {});
      const existing = await this.inventory.listLocations(tenantId, { limit: 200 });
      const actor = actorId ? { type: "user" as const, id: actorId } : null;

      for (const shopLocation of data.locations.nodes.filter((l) => l.isActive)) {
        report.locations += 1;
        const code = locationCode(shopLocation.id);
        let location = existing.find((l) => l.code === code);
        if (!location) {
          location = await this.inventory.createLocation({ type: "warehouse", name: shopLocation.name, code }, tenantId);
          existing.push(location);
          report.locationsCreated += 1;
        }
        const saturnLocationId = location.id;

        // SATURN on-hand and the agreed baseline for this location, in one read.
        const local = await withOrg(this.pool, tenantId, async (client) => {
          const r = await client.query<{ variant_id: string; on_hand: number | null; agreed: number | null }>(
            `select v.variant_id,
                    (select b.quantity from stock_balances b
                      where b.organization_id = $1 and b.location_id = $2
                        and b.variant_id = v.variant_id and b.bucket = 'on_hand') as on_hand,
                    (select s.last_quantity from shopify_stock_state s
                      where s.organization_id = $1 and s.location_id = $2 and s.variant_id = v.variant_id) as agreed
               from shopify_variant_links v
              where v.organization_id = $1`,
            [tenantId, saturnLocationId],
          );
          return new Map(r.rows.map((row) => [row.variant_id, { onHand: row.on_hand ?? 0, agreed: row.agreed }]));
        });

        // A person's stock change still waiting to go to Shopify (as a delta)
        // is not merged here too: merging now and sending the delta later
        // would count it twice. The merge picks it up once the edit is sent.
        const waiting = writes
          ? await withOrg(this.pool, tenantId, async (client) => {
              // One that already gave up is carried by this merge instead
              // (SATURN's on-hand includes it; the baseline does not), so it
              // is closed rather than sent again later as a second delta.
              await client.query(
                `update shopify_pending_writes
                    set done_at = now(), status = 'skipped', last_error = 'Sent by the stock merge instead.'
                  where organization_id = $1 and kind = 'stock' and done_at is null and status = 'failed'
                    and detail ->> 'location_id' = $2::text`,
                [tenantId, saturnLocationId],
              );
              const r = await client.query<{ entity_id: string }>(
                `select distinct entity_id from shopify_pending_writes
                  where organization_id = $1 and kind = 'stock' and done_at is null and status = 'pending'
                    and detail ->> 'location_id' = $2::text`,
                [tenantId, saturnLocationId],
              );
              return new Set(r.rows.map((row) => row.entity_id));
            })
          : new Set<string>();

        const agreedUpdates: Array<{ variantId: string; quantity: number }> = [];
        const pushes: PendingPush[] = [];
        let cursor: string | null = null;
        for (;;) {
          const page: LevelsPage = await this.graphql<LevelsPage>(shop, token, LEVELS_QUERY, { id: shopLocation.id, cursor });
          const levels = page.location?.inventoryLevels;
          if (!levels) break;
          for (const level of levels.nodes) {
            const variantId = level.item ? links.get(level.item.id) : undefined;
            if (!variantId || !level.item) {
              report.unlinked += 1;
              continue;
            }
            if (waiting.has(variantId)) {
              report.conflicts += 1;
              continue;
            }
            const shopifyQty = onHandOf(level.quantities);
            const mine = local.get(variantId) ?? { onHand: 0, agreed: null };
            // A read-only store is the truth: SATURN mirrors its stock.
            const m = writes
              ? mergeStock(shopifyQty, mine.onHand, mine.agreed)
              : { merged: shopifyQty, adjustSaturn: shopifyQty - mine.onHand, setShopify: null, agreed: shopifyQty };
            if (m.adjustSaturn === 0 && m.setShopify === null) {
              report.unchanged += 1;
              if (mine.agreed !== m.agreed) agreedUpdates.push({ variantId, quantity: m.agreed });
              continue;
            }
            if (m.adjustSaturn !== 0) {
              try {
                await this.adjustments.adjust(
                  {
                    variantId,
                    locationId: saturnLocationId,
                    bucket: "on_hand",
                    delta: m.adjustSaturn,
                    reason: "CORRECTION",
                    reference: "shopify-stock-sync",
                  },
                  tenantId,
                  actor,
                  { mirror: true },
                );
                report.adjusted += 1;
              } catch {
                report.failed += 1;
                continue;
              }
            }
            if (m.setShopify !== null) {
              pushes.push({
                inventoryItemId: level.item.id,
                locationId: shopLocation.id,
                quantity: m.setShopify,
                compareQuantity: shopifyQty,
                variantId,
                saturnLocationId,
              });
            } else {
              agreedUpdates.push({ variantId, quantity: m.agreed });
            }
          }
          if (!levels.pageInfo.hasNextPage) break;
          cursor = levels.pageInfo.endCursor;
        }

        // Send SATURN's changes to Shopify; an item changed in Shopify since we
        // read it is refused (compareQuantity) and merged on the next sync.
        for (let i = 0; i < pushes.length; i += PUSH_BATCH) {
          const batch = pushes.slice(i, i + PUSH_BATCH);
          const okItems = await this.pushBatch(shop, token, batch);
          for (const p of batch) {
            if (okItems.has(p)) {
              report.pushed += 1;
              agreedUpdates.push({ variantId: p.variantId, quantity: p.quantity });
            } else {
              // SATURN already holds the merged value; agreeing on Shopify's
              // current number re-sends SATURN's change next time.
              report.conflicts += 1;
              agreedUpdates.push({ variantId: p.variantId, quantity: p.compareQuantity });
            }
          }
        }

        if (agreedUpdates.length > 0) {
          await withOrg(this.pool, tenantId, (client) =>
            client.query(
              `insert into shopify_stock_state (organization_id, variant_id, location_id, last_quantity, synced_at)
               select $1, v, $2, q, now()
                 from unnest($3::uuid[], $4::int[]) as t(v, q)
               on conflict (organization_id, variant_id, location_id)
               do update set last_quantity = excluded.last_quantity, synced_at = now()`,
              [tenantId, saturnLocationId, agreedUpdates.map((u) => u.variantId), agreedUpdates.map((u) => u.quantity)],
            ),
          );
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

  /** Writes a batch; on a refusal, retries item by item to save the rest. */
  private async pushBatch(shop: string, token: string, batch: PendingPush[]): Promise<Set<PendingPush>> {
    const send = async (items: PendingPush[]) => {
      const data = await this.graphql<{ inventorySetQuantities: { userErrors: Array<{ message: string }> } }>(
        shop,
        token,
        SET_QUANTITIES,
        {
          input: {
            name: "on_hand",
            reason: "correction",
            referenceDocumentUri: "saturn://stock-sync",
            quantities: items.map((p) => ({
              inventoryItemId: p.inventoryItemId,
              locationId: p.locationId,
              quantity: p.quantity,
              compareQuantity: p.compareQuantity,
            })),
          },
        },
      );
      return data.inventorySetQuantities.userErrors.length === 0;
    };
    const ok = new Set<PendingPush>();
    try {
      if (await send(batch)) {
        batch.forEach((p) => ok.add(p));
        return ok;
      }
    } catch {
      // fall through to one-by-one
    }
    if (batch.length === 1) return ok;
    for (const p of batch) {
      try {
        if (await send([p])) ok.add(p);
      } catch {
        // left for the next sync
      }
    }
    return ok;
  }

  private async graphql<T>(
    shop: string,
    token: string,
    query: string,
    variables: Record<string, unknown>,
  ): Promise<T> {
    const response = await this.fetchImpl(`https://${shop}/admin/api/${API_VERSION}/graphql.json`, {
      method: "POST",
      headers: { "content-type": "application/json", "X-Shopify-Access-Token": token },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 401 || response.status === 403) {
      throw new ShopifyAdminAuthError(`Shopify refused the access token (${response.status}); check its scopes.`);
    }
    if (!response.ok) throw new Error(`Shopify answered HTTP ${response.status}.`);
    const body = (await response.json()) as { data?: unknown; errors?: Array<{ message: string }> };
    if (body.errors && body.errors.length > 0) {
      throw new Error(`Shopify: ${body.errors[0]?.message ?? "unknown error"}`);
    }
    return body.data as T;
  }
}
