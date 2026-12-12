import type { Pool } from "pg";
import { writableShops } from "./write-guard";

import type { FinanceService } from "../../../finance/finance/service";
import { withOrg } from "../../../../infrastructure/supabase/with-org";
import { ShopifyAdminAuthError } from "./admin-auth";
import type { AdminTokenManager } from "./admin-token";

const API_VERSION = "2026-01";

export interface CostSyncReport {
  fromShopify: number;
  toShopify: number;
  inStep: number;
  failed: number;
}

/**
 * Which way a product cost moves, given Shopify's cost, SATURN's cost and the
 * cost both agreed on last time (all in minor units; null = none recorded).
 */
export function costDecision(
  shopify: number | null,
  saturn: number | null,
  agreed: number | null,
): { take: number | null; send: number | null; agreed: number | null } {
  if (shopify === saturn) return { take: null, send: null, agreed: saturn };
  const shopifyChanged = shopify !== agreed;
  const saturnChanged = saturn !== agreed;
  if (saturn !== null && (saturnChanged || shopify === null)) return { take: null, send: saturn, agreed: saturn };
  if (shopify !== null && (shopifyChanged || saturn === null)) return { take: shopify, send: null, agreed: shopify };
  return { take: null, send: null, agreed };
}

/**
 * Keeps each product's cost per item the same in SATURN and Shopify, so profit
 * is right wherever it is entered. Runs after the product sync (needs links).
 */
export class ShopifyCostSync {
  constructor(
    private readonly pool: Pool,
    private readonly tokens: AdminTokenManager,
    private readonly finance: FinanceService,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async run(tenantId: string, shop: string, actorId: string | null): Promise<CostSyncReport> {
    const report: CostSyncReport = { fromShopify: 0, toShopify: 0, inStep: 0, failed: 0 };
    const token = await this.tokens.getAccessToken(tenantId);
    const local = await withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{ variant_id: string; inventory_item_id: string; agreed: string | null; cost: string | null }>(
        `select l.variant_id, l.inventory_item_id, l.cost_synced_minor as agreed,
                (select vc.unit_cost_minor from variant_costs vc
                  where vc.organization_id = l.organization_id and vc.variant_id = l.variant_id
                  order by vc.effective_from desc limit 1) as cost
           from shopify_variant_links l
          where l.organization_id = $1 and l.inventory_item_id is not null`,
        [tenantId],
      );
      return r.rows;
    });
    const byItem = new Map(local.map((row) => [row.inventory_item_id, row]));
    let cursor: string | null = null;
    const agreedUpdates: Array<{ variantId: string; cost: number | null }> = [];
    for (;;) {
      const data: {
        inventoryItems: {
          pageInfo: { hasNextPage: boolean; endCursor: string | null };
          nodes: Array<{ id: string; unitCost: { amount: string } | null }>;
        };
      } = await this.graphql(shop, token, `query items($cursor: String) {
          inventoryItems(first: 250, after: $cursor) {
            pageInfo { hasNextPage endCursor }
            nodes { id unitCost { amount } }
          }
        }`, { cursor });
      for (const item of data.inventoryItems.nodes) {
        const row = byItem.get(item.id);
        if (!row) continue;
        const shopifyCost = item.unitCost ? Math.round(Number(item.unitCost.amount) * 100) : null;
        const d = costDecision(
          shopifyCost,
          row.cost === null ? null : Number(row.cost),
          row.agreed === null ? null : Number(row.agreed),
        );
        try {
          if (d.take !== null) {
            await this.finance.setVariantCost(tenantId, actorId, row.variant_id, d.take);
            report.fromShopify += 1;
          } else if (d.send !== null && !writableShops()(shop)) {
            // Read-only store: SATURN keeps its cost and Shopify is not touched.
            report.inStep += 1;
            continue;
          } else if (d.send !== null) {
            const r = await this.graphql<{ inventoryItemUpdate: { userErrors: Array<{ message: string }> } }>(
              shop,
              token,
              `mutation cost($id: ID!, $input: InventoryItemInput!) {
                 inventoryItemUpdate(id: $id, input: $input) { userErrors { message } }
               }`,
              { id: item.id, input: { cost: (d.send / 100).toFixed(2) } },
            );
            if (r.inventoryItemUpdate.userErrors.length > 0) throw new Error(r.inventoryItemUpdate.userErrors[0]!.message);
            report.toShopify += 1;
          } else {
            report.inStep += 1;
          }
          if (d.agreed !== (row.agreed === null ? null : Number(row.agreed))) {
            agreedUpdates.push({ variantId: row.variant_id, cost: d.agreed });
          }
        } catch {
          report.failed += 1;
        }
      }
      if (!data.inventoryItems.pageInfo.hasNextPage) break;
      cursor = data.inventoryItems.pageInfo.endCursor;
    }
    if (agreedUpdates.length > 0) {
      await withOrg(this.pool, tenantId, (client) =>
        client.query(
          `update shopify_variant_links l set cost_synced_minor = t.c
             from unnest($2::uuid[], $3::bigint[]) as t(v, c)
            where l.organization_id = $1 and l.variant_id = t.v`,
          [tenantId, agreedUpdates.map((u) => u.variantId), agreedUpdates.map((u) => u.cost)],
        ),
      );
    }
    return report;
  }

  /**
   * Sends the cost a person entered in SATURN for one variant. Returns false
   * when the variant is not linked to a Shopify item (nothing sent).
   */
  async pushOne(tenantId: string, shop: string, variantId: string): Promise<boolean> {
    const row = await withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{ inventory_item_id: string | null; cost: string | null }>(
        `select l.inventory_item_id,
                (select vc.unit_cost_minor from variant_costs vc
                  where vc.organization_id = l.organization_id and vc.variant_id = l.variant_id
                  order by vc.effective_from desc limit 1) as cost
           from shopify_variant_links l
          where l.organization_id = $1 and l.variant_id = $2`,
        [tenantId, variantId],
      );
      return r.rows[0];
    });
    if (!row?.inventory_item_id || row.cost === null) return false;
    const cost = Number(row.cost);
    const token = await this.tokens.getAccessToken(tenantId);
    const r = await this.graphql<{ inventoryItemUpdate: { userErrors: Array<{ message: string }> } }>(
      shop,
      token,
      `mutation cost($id: ID!, $input: InventoryItemInput!) {
         inventoryItemUpdate(id: $id, input: $input) { userErrors { message } }
       }`,
      { id: row.inventory_item_id, input: { cost: (cost / 100).toFixed(2) } },
    );
    if (r.inventoryItemUpdate.userErrors.length > 0) throw new Error(r.inventoryItemUpdate.userErrors[0]!.message);
    await withOrg(this.pool, tenantId, (client) =>
      client.query(
        `update shopify_variant_links set cost_synced_minor = $3 where organization_id = $1 and variant_id = $2`,
        [tenantId, variantId, cost],
      ),
    );
    return true;
  }

  private async graphql<T>(shop: string, token: string, query: string, variables: Record<string, unknown>): Promise<T> {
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
    if (body.errors && body.errors.length > 0) throw new Error(`Shopify: ${body.errors[0]?.message ?? "unknown error"}`);
    return body.data as T;
  }
}
