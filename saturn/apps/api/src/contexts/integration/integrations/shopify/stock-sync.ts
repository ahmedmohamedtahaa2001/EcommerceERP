import { adminGraphqlUrl } from "./admin-api";
import { randomUUID } from "node:crypto";

import { withOrg } from "../../../../infrastructure/supabase/with-org";
import { writableShops } from "./write-guard";
import type { Pool } from "pg";

import type { InventoryService } from "../../../inventory/inventory/service";
import type { AdjustmentService } from "../../../inventory/stock/adjustment-service";
import { ShopifyAdminAuthError } from "./admin-auth";
import type { AdminTokenManager } from "./admin-token";
import { ShopifySettingsError } from "./service";
import { ItemProblems } from "../../sync/item-problems";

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

/** What Shopify says about items it left out of a location's list. */
const LEFT_OUT_QUERY = `
  query stockLeftOut($ids: [ID!]!, $locationId: ID!) {
    nodes(ids: $ids) { 
      ... on InventoryItem { id tracked inventoryLevel(locationId: $locationId, includeInactive: true) { isActive quantities(names: ["on_hand"]) { name quantity } } }
    }
  }
`;

const LOCATIONS_QUERY = `
  query stockLocations {
    locations(first: 250) { nodes { id name isActive } }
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
  mutation setStock($input: InventorySetQuantitiesInput!, $key: String!) {
    inventorySetQuantities(input: $input) @idempotent(key: $key) { userErrors { field message code } }
  }
`;

const ON_HAND_NOW = `
  query stockNow($id: ID!, $locationId: ID!) {
    inventoryItem(id: $id) { inventoryLevel(locationId: $locationId) { quantities(names: ["on_hand"]) { name quantity } } }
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
  /** What Shopify had when it was read: a different number there now refuses the change. */
  changeFrom: number;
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
 *   `changeFromQuantity`, so a change made in Shopify a moment earlier is never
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
      const problems = await new ItemProblems(this.pool, tenantId, { provider: "shopify", entity: "stock", operation: "pull" }).begin();
      const listed = new Set<string>();
      let whole = true;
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

        // Edits open now and after the numbers are read: one saved or closed in
        // between is in the numbers only by half, so its item waits a run.
        const openBefore = await withOrg(this.pool, tenantId, async (client) => (await client.query<{ entity_id: string }>(
          `select distinct entity_id from shopify_pending_writes
            where organization_id = $1 and kind = 'stock' and done_at is null and (status = 'pending' or detail ? 'sent_at')
              and detail ->> 'location_id' = $2::text
           union
           -- Told to Shopify as shipped, answer lost: whether its number already holds that is not known.
           select v.variant_id from shopify_shipping_attempts a cross join lateral jsonb_object_keys(a.units) as u(gid)
             join shopify_variant_links v on v.organization_id = $1 and v.shopify_variant_id = u.gid
            where a.organization_id = $1 and a.location_gid = $3`,
          [tenantId, saturnLocationId, shopLocation.id],
        )).rows);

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
        // The same for a store SATURN only mirrors: Shopify's number does not
        // have the person's change yet, and must not undo it here.
        const waiting = await withOrg(this.pool, tenantId, async (client) => {
          // One that already gave up is carried by this merge instead
          // (SATURN's on-hand includes it; the baseline does not), so it
          // is closed rather than sent again later as a second delta.
          if (writes) {
            await client.query(
              `update shopify_pending_writes
                  set done_at = now(), status = 'skipped', last_error = 'Sent by the stock merge instead.'
                where organization_id = $1 and kind = 'stock' and done_at is null and status = 'failed'
                  and not detail ?| array['sent_at', 'asked']
                  and detail ->> 'location_id' = $2::text`,
              [tenantId, saturnLocationId],
            );
          }
          // One that Shopify may or may not have (still open, "failed") waits
          // for a person; merging it could count it twice.
          const r = await client.query<{ entity_id: string; unclear: boolean }>(
            `select entity_id, bool_and(status = 'failed') as unclear from shopify_pending_writes
              where organization_id = $1 and kind = 'stock' and done_at is null and (status = 'pending' or $3)
                and detail ->> 'location_id' = $2::text group by entity_id`,
            [tenantId, saturnLocationId, writes],
          );
          return new Map(r.rows.map((row) => [row.entity_id, row.unclear]));
        });
        if (writes) for (const e of openBefore) if (!waiting.has(e.entity_id)) waiting.set(e.entity_id, false);
        /** Both sides show the same number: whatever was unclear has arrived. */
        const settled: string[] = [];

        const agreedUpdates: Array<{ variantId: string; quantity: number }> = [];
        const pushes: PendingPush[] = [];
        const seen = new Set<string>();
        let complete = false;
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
            if (seen.has(variantId)) continue; // Listed twice: counted once.
            seen.add(variantId);
            const line = `${level.item.id}@${shopLocation.id}`;
            listed.add(line);
            const shopifyQty = onHandOf(level.quantities);
            const mine = local.get(variantId) ?? { onHand: 0, agreed: null };
            if (waiting.has(variantId)) {
              if (waiting.get(variantId) && shopifyQty === mine.onHand) {
                settled.push(variantId);
                agreedUpdates.push({ variantId, quantity: shopifyQty });
              }
              report.conflicts += 1;
              continue;
            }
            // A read-only store is the truth: SATURN mirrors its stock.
            const m = writes
              ? mergeStock(shopifyQty, mine.onHand, mine.agreed)
              : { merged: shopifyQty, adjustSaturn: shopifyQty - mine.onHand, setShopify: null, agreed: shopifyQty };
            if (m.adjustSaturn === 0 && m.setShopify === null) {
              report.unchanged += 1;
              problems.ok(line);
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
                // At once: if the run breaks off here, Shopify's change must not be added a second time.
                report.adjusted += 1;
              } catch (error) {
                report.failed += 1;
                problems.failed(line, error, { internalId: variantId });
                continue;
              }
              if (writes) {
                try {
                  await this.agree(tenantId, saturnLocationId, [{ variantId, quantity: shopifyQty }]);
                } catch (error) {
                  // Tried once more with the others below; SATURN's own change goes with the next sync.
                  report.failed += 1;
                  problems.failed(line, error, { internalId: variantId });
                  agreedUpdates.push({ variantId, quantity: shopifyQty });
                  continue;
                }
              }
              problems.ok(line);
            }
            if (m.setShopify !== null) {
              pushes.push({
                inventoryItemId: level.item.id,
                locationId: shopLocation.id,
                quantity: m.setShopify,
                changeFrom: shopifyQty,
                variantId,
                saturnLocationId,
              });
            } else {
              agreedUpdates.push({ variantId, quantity: m.agreed });
            }
          }
          if (!levels.pageInfo.hasNextPage) {
            complete = true;
            break;
          }
          cursor = levels.pageInfo.endCursor;
        }

        whole &&= complete;

        // An item Shopify stocked here before and no longer lists: it was taken
        // off this location, so its quantity here is gone too. Asked by id
        // first, and only where SATURN has nothing of its own to send.
        const left = [...links].filter(([, variantId]) => {
          const mine = local.get(variantId);
          return !seen.has(variantId) && !waiting.has(variantId) && mine !== undefined && mine.agreed !== null && mine.onHand !== 0
            && (!writes || mine.onHand === mine.agreed);
        });
        for (let i = 0; complete && i < left.length; i += PUSH_BATCH) {
          const some = left.slice(i, i + PUSH_BATCH);
          const asked = await this.graphql<{ nodes: Array<{ id?: string; tracked?: boolean; inventoryLevel?: { isActive: boolean; quantities: Array<{ name: string; quantity: number }> } | null } | null> }>(
            shop, token, LEFT_OUT_QUERY, { ids: some.map(([id]) => id), locationId: shopLocation.id });
          const gone = new Set(asked.nodes.filter((n) => n?.id && n.tracked === true
            // Shopify can also hold a number at a location that does not carry the item: not ours to wipe.
            && (n.inventoryLevel === null || (n.inventoryLevel?.isActive === false && onHandOf(n.inventoryLevel.quantities) === 0))).map((n) => n!.id!));
          for (const [itemId, variantId] of some) {
            if (!gone.has(itemId)) continue;
            try {
              await this.adjustments.adjust(
                { variantId, locationId: saturnLocationId, bucket: "on_hand", delta: -local.get(variantId)!.onHand, reason: "CORRECTION", reference: "shopify-stock-sync" },
                tenantId, actor, { mirror: true });
              agreedUpdates.push({ variantId, quantity: 0 });
              await this.agree(tenantId, saturnLocationId, [{ variantId, quantity: 0 }]);
              report.adjusted += 1;
            } catch (error) {
              report.failed += 1;
              problems.failed(`${itemId}@${shopLocation.id}`, error, { internalId: variantId });
            }
          }
        }

        // Send SATURN's changes to Shopify; an item changed in Shopify since we
        // read it is refused (changeFromQuantity) and merged on the next sync.
        for (let i = 0; i < pushes.length; i += PUSH_BATCH) {
          const batch = pushes.slice(i, i + PUSH_BATCH);
          const okItems = await this.pushBatch(shop, token, batch);
          const now: typeof agreedUpdates = [];
          for (const p of batch) {
            if (okItems.has(p)) {
              report.pushed += 1;
              now.push({ variantId: p.variantId, quantity: p.quantity });
            } else {
              // SATURN already holds the merged value; agreeing on Shopify's
              // current number re-sends SATURN's change next time.
              report.conflicts += 1;
              now.push({ variantId: p.variantId, quantity: p.changeFrom });
            }
          }
          await this.agree(tenantId, saturnLocationId, now);
        }

        if (agreedUpdates.length > 0) {
          // The numbers first: an edit closed without them would be merged a second time.
          await this.agree(tenantId, saturnLocationId, agreedUpdates);
          await withOrg(this.pool, tenantId, async (client) => {
            if (settled.length > 0) {
              await client.query(
                `update shopify_pending_writes set done_at = now(), status = 'succeeded', last_error = null
                  where organization_id = $1 and kind = 'stock' and done_at is null and status = 'failed'
                    and entity_id = any($2::uuid[]) and detail ->> 'location_id' = $3::text`,
                [tenantId, settled, saturnLocationId],
              );
            }
          });
        }
      }
      await problems.save({ whole, seen: listed });
      report.status = "success";
    } catch (error) {
      report.error = error instanceof Error ? error.message : "Unexpected error.";
    } finally {
      report.finishedAt = new Date().toISOString();
    }
    return report;
  }

  /** Remembers the numbers both sides have now. */
  private async agree(tenantId: string, locationId: string, rows: ReadonlyArray<{ variantId: string; quantity: number }>): Promise<void> {
    await withOrg(this.pool, tenantId, (client) => client.query(
      `insert into shopify_stock_state (organization_id, variant_id, location_id, last_quantity, synced_at)
       select $1, v, $2, q, now()
         from unnest($3::uuid[], $4::int[]) as t(v, q)
       on conflict (organization_id, variant_id, location_id)
       do update set last_quantity = excluded.last_quantity, synced_at = now()`,
      [tenantId, locationId, rows.map((u) => u.variantId), rows.map((u) => u.quantity)]));
  }

  /**
   * Writes a batch; on a refusal, item by item to save the rest. Returns the
   * items Shopify has now. A call without a clear answer is repeated with the
   * same key, which Shopify never applies twice; if that stays unclear too,
   * Shopify is asked what it has. Taking an applied change for a refused one
   * would add it a second time at the next merge.
   */
  private async pushBatch(shop: string, token: string, batch: PendingPush[]): Promise<Set<PendingPush>> {
    const send = async (items: PendingPush[]): Promise<"ok" | "refused" | "unclear"> => {
      const key = randomUUID();
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const data = await this.graphql<{ inventorySetQuantities: { userErrors: Array<{ message: string; code?: string | null }> } }>(
            shop,
            token,
            SET_QUANTITIES,
            {
              key,
              input: {
                name: "on_hand",
                reason: "correction",
                referenceDocumentUri: "saturn://stock-sync",
                quantities: items.map((p) => ({
                  inventoryItemId: p.inventoryItemId,
                  locationId: p.locationId,
                  quantity: p.quantity,
                  changeFromQuantity: p.changeFrom,
                })),
              },
            },
          );
          const errors = data.inventorySetQuantities.userErrors;
          if (errors.length === 0) return "ok";
          if (errors.every((e) => e.code !== "IDEMPOTENCY_CONCURRENT_REQUEST")) return "refused";
        } catch (error) {
          if (error instanceof ShopifyAdminAuthError) return "refused";
        }
      }
      return "unclear";
    };
    const has = async (p: PendingPush): Promise<boolean> => {
      try {
        const now = await this.graphql<{ inventoryItem: { inventoryLevel: { quantities: Array<{ name: string; quantity: number }> } | null } | null }>(
          shop, token, ON_HAND_NOW, { id: p.inventoryItemId, locationId: p.locationId });
        const level = now.inventoryItem?.inventoryLevel;
        return level ? onHandOf(level.quantities) === p.quantity : false;
      } catch {
        return false;
      }
    };
    const ok = new Set<PendingPush>();
    const whole = await send(batch);
    if (whole === "ok") return new Set(batch);
    for (const p of batch) {
      if (whole === "unclear" && (await has(p))) ok.add(p);
      else if (batch.length > 1 || whole === "unclear") {
        const alone = await send([p]);
        if (alone === "ok" || (alone === "unclear" && (await has(p)))) ok.add(p);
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
    const response = await this.fetchImpl(adminGraphqlUrl(shop), {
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
