import { adminGraphqlUrl } from "./admin-api";
import type { Pool } from "pg";
import { writableShops } from "./write-guard";

import type { FinanceService } from "../../../finance/finance/service";
import { withOrg } from "../../../../infrastructure/supabase/with-org";
import { businessCurrencyOf, storeCurrencyOf } from "../../../platform/company/business-currency";
import { ShopifyAdminAuthError } from "./admin-auth";
import { moneyPushBlock, MoneyPushBlockedError } from "./currency-guard";
import type { AdminTokenManager } from "./admin-token";
import { ItemProblems } from "../../sync/item-problems";


export interface CostSyncReport {
  fromShopify: number;
  toShopify: number;
  inStep: number;
  failed: number;
  /** Costs not moved either way because the item's currency isn't the shop's (see `moneyPushBlock`). */
  blockedByCurrency: number;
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
    const report: CostSyncReport = { fromShopify: 0, toShopify: 0, inStep: 0, failed: 0, blockedByCurrency: 0 };
    const token = await this.tokens.getAccessToken(tenantId);
    const { rows: local, shopCurrency, businessCurrency } = await withOrg(this.pool, tenantId, async (client) => {
      // A cost carries no currency in Shopify (it is the shop's). Both ways
      // need the variant's cost currency to be the shop's: SATURN records a
      // cost taken from Shopify in the variant's currency.
      const r = await client.query<{
        variant_id: string;
        inventory_item_id: string;
        agreed: string | null;
        cost: string | null;
        cost_currency: string | null;
        variant_currency: string;
      }>(
        `select l.variant_id, l.inventory_item_id, l.cost_synced_minor as agreed,
                c.unit_cost_minor as cost, c.currency as cost_currency, v.currency as variant_currency
           from shopify_variant_links l
           join variants v on v.id = l.variant_id and v.organization_id = l.organization_id
           left join lateral (select vc.unit_cost_minor, vc.currency from variant_costs vc
                               where vc.organization_id = l.organization_id and vc.variant_id = l.variant_id
                               order by vc.effective_from desc limit 1) c on true
          where l.organization_id = $1 and l.inventory_item_id is not null`,
        [tenantId],
      );
      return {
        rows: r.rows,
        shopCurrency: await storeCurrencyOf(client, tenantId),
        businessCurrency: await businessCurrencyOf(client, tenantId),
      };
    });
    const byItem = new Map(local.map((row) => [row.inventory_item_id, row]));
    let cursor: string | null = null;
    const agreedUpdates: Array<{ variantId: string; cost: number | null }> = [];
    const problems = await new ItemProblems(this.pool, tenantId, { provider: "shopify", entity: "cost", operation: "pull" }).begin();
    const seen = new Set<string>();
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
        seen.add(item.id);
        const block = moneyPushBlock({
          itemCurrencies: [row.variant_currency, ...(row.cost_currency ? [row.cost_currency] : [])],
          shopCurrency,
          businessCurrency,
          subject: "cost",
        });
        if (block) {
          report.blockedByCurrency += 1;
          continue;
        }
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
            problems.ok(item.id);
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
          problems.ok(item.id);
        } catch (error) {
          report.failed += 1;
          problems.failed(item.id, error, { internalId: row.variant_id, wrote: d.take === null });
        }
      }
      if (!data.inventoryItems.pageInfo.hasNextPage) break;
      cursor = data.inventoryItems.pageInfo.endCursor;
    }
    await problems.save({ whole: true, seen });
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
      const r = await client.query<{ inventory_item_id: string | null; cost: string | null; cost_currency: string | null; sku: string }>(
        `select l.inventory_item_id, c.unit_cost_minor as cost, c.currency as cost_currency, v.sku
           from shopify_variant_links l
           join variants v on v.id = l.variant_id and v.organization_id = l.organization_id
           left join lateral (select vc.unit_cost_minor, vc.currency from variant_costs vc
                               where vc.organization_id = l.organization_id and vc.variant_id = l.variant_id
                               order by vc.effective_from desc limit 1) c on true
          where l.organization_id = $1 and l.variant_id = $2`,
        [tenantId, variantId],
      );
      const found = r.rows[0];
      if (!found) return undefined;
      return {
        ...found,
        shopCurrency: await storeCurrencyOf(client, tenantId),
        businessCurrency: await businessCurrencyOf(client, tenantId),
      };
    });
    if (!row?.inventory_item_id || row.cost === null) return false;
    const block = moneyPushBlock({
      itemCurrencies: row.cost_currency ? [row.cost_currency] : [],
      shopCurrency: row.shopCurrency,
      businessCurrency: row.businessCurrency,
      subject: `The cost of SKU ${row.sku}`,
    });
    if (block) throw new MoneyPushBlockedError(block);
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
    if (body.errors && body.errors.length > 0) throw new Error(`Shopify: ${body.errors[0]?.message ?? "unknown error"}`);
    return body.data as T;
  }
}
