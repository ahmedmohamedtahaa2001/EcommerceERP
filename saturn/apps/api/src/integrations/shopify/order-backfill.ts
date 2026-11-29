import { withOrg } from "../../supabase/with-org";
import type { Pool } from "pg";


import { ShopifyAdminAuthError } from "./admin-auth";
import { AdminTokenManager } from "./admin-token";
import { mapShopifyOrder, type ShopifyOrderPayload } from "./inbound";
import type { ShopifyService } from "./service";
import { ShopifySettingsError } from "./service";

const API_VERSION = "2025-01";
const PAGE_SIZE = 50;
const MAX_ORDERS = 1000;

const running = new Set<string>();

export interface OrderBackfillReport {
  status: "success" | "failed";
  fetched: number;
  imported: number;
  failed: number;
  error: string | null;
  finishedAt: string;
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
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  currencyCode: string;
  displayFinancialStatus: string | null;
  customer: { firstName: string | null; lastName: string | null; phone: string | null } | null;
  shippingAddress: GqlAddress | null;
  billingAddress: GqlAddress | null;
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
  query backfillOrders($cursor: String) {
    orders(first: ${PAGE_SIZE}, after: $cursor, sortKey: CREATED_AT, reverse: true) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id name email phone currencyCode displayFinancialStatus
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
  ) {}

  async run(tenantId: string): Promise<OrderBackfillReport> {
    if (running.has(tenantId)) {
      throw new ShopifySettingsError("An order import is already running.");
    }
    running.add(tenantId);
    const report: OrderBackfillReport = {
      status: "failed",
      fetched: 0,
      imported: 0,
      failed: 0,
      error: null,
      finishedAt: new Date().toISOString(),
    };
    try {
      const shop = await withOrg(this.pool, tenantId, async (client) => {
        const r = await client.query<{ shop_domain: string }>(
          `select shop_domain from shopify_connections where organization_id = $1 and active and auth_type is not null`,
          [tenantId],
        );
        return r.rows[0]?.shop_domain ?? null;
      });
      if (!shop) throw new ShopifySettingsError("The Shopify store is not connected.");
      const token = await this.tokens.getAccessToken(tenantId);
      this.query = ORDERS_QUERY;
      this.skipped = [];

      let cursor: string | null = null;
      for (;;) {
        const data: {
          orders: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: GqlOrder[] };
        } = await this.graphql(shop, token, cursor);
        for (const order of data.orders.nodes) {
          report.fetched += 1;
          const payload = toWebhookPayload(order);
          const imported = await this.shopify.importPayload(tenantId, payload);
          if (imported.status === "imported") await this.fillMissingEmail(tenantId, payload);
          if (imported.status === "imported") report.imported += 1;
          else report.failed += 1;
        }
        if (!data.orders.pageInfo.hasNextPage || report.fetched >= MAX_ORDERS) break;
        cursor = data.orders.pageInfo.endCursor;
      }
      report.status = "success";
      if (this.skipped.length > 0) {
        report.error = `Imported without fields Shopify has not approved for this app: ${this.skipped.join(", ")}.`;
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

  private query = ORDERS_QUERY;
  private skipped: string[] = [];

  /** Runs the page query, dropping refused protected fields and retrying. */
  private async graphql(shop: string, token: string, cursor: string | null) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.graphqlOnce(shop, token, cursor);
      } catch (error) {
        const field = error instanceof Error ? NOT_APPROVED.exec(error.message)?.[1] : undefined;
        if (!field || attempt >= 20 || this.skipped.includes(field)) throw error;
        this.skipped.push(field);
        this.query = withoutField(this.query, field);
      }
    }
  }

  private async graphqlOnce(shop: string, token: string, cursor: string | null) {
    const response = await this.fetchImpl(`https://${shop}/admin/api/${API_VERSION}/graphql.json`, {
      method: "POST",
      headers: { "content-type": "application/json", "X-Shopify-Access-Token": token },
      body: JSON.stringify({ query: this.query, variables: { cursor } }),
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
