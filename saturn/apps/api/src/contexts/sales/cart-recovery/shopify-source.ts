import type { Pool } from "pg";

import { ShopifyAdminAuthError } from "../../integration/integrations/shopify/admin-auth";
import type { AdminTokenManager } from "../../integration/integrations/shopify/admin-token";
import { withOrg } from "../../../infrastructure/supabase/with-org";
import { CartRecoveryError, type AbandonedCheckout, type CheckoutSource } from "./service";

// Validated against the Admin GraphQL schema for this version. Needs the
// `read_orders` scope (abandoned checkouts are part of orders access).
const API_VERSION = "2025-10";
const PAGE_SIZE = 50;
const MAX_CHECKOUTS = 500;

const QUERY = `query AbandonedCheckouts($cursor: String, $query: String) {
  abandonedCheckouts(first: ${PAGE_SIZE}, after: $cursor, query: $query, sortKey: CREATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id
      createdAt
      completedAt
      abandonedCheckoutUrl
      totalPriceSet { shopMoney { amount currencyCode } }
      customer { firstName defaultPhoneNumber { phoneNumber marketingState } }
      shippingAddress { firstName phone }
      billingAddress { phone }
      lineItems(first: 20) { nodes { title quantity variant { sku } } }
    }
  }
}`;

interface GqlCheckout {
  id: string;
  createdAt: string;
  completedAt: string | null;
  abandonedCheckoutUrl: string | null;
  totalPriceSet: { shopMoney: { amount: string; currencyCode: string } } | null;
  customer: {
    firstName: string | null;
    defaultPhoneNumber: { phoneNumber: string | null; marketingState: string | null } | null;
  } | null;
  shippingAddress: { firstName: string | null; phone: string | null } | null;
  billingAddress: { phone: string | null } | null;
  lineItems: { nodes: { title: string; quantity: number; variant: { sku: string | null } | null }[] };
}

const OPTED_OUT_STATES = new Set(["UNSUBSCRIBED", "REDACTED", "INVALID"]);

export function toAbandonedCheckout(c: GqlCheckout): AbandonedCheckout {
  return {
    id: c.id,
    createdAt: c.createdAt,
    completedAt: c.completedAt,
    recoveryUrl: c.abandonedCheckoutUrl,
    customerName: c.customer?.firstName || c.shippingAddress?.firstName || null,
    phone:
      c.shippingAddress?.phone ||
      c.customer?.defaultPhoneNumber?.phoneNumber ||
      c.billingAddress?.phone ||
      null,
    optedOut: OPTED_OUT_STATES.has(c.customer?.defaultPhoneNumber?.marketingState ?? ""),
    total: Number(c.totalPriceSet?.shopMoney.amount ?? 0),
    currency: c.totalPriceSet?.shopMoney.currencyCode ?? "EGP",
    items: c.lineItems.nodes.map((li) => ({
      title: li.title,
      quantity: li.quantity,
      sku: li.variant?.sku ?? null,
    })),
  };
}

/** Pulls abandoned checkouts from the tenant's connected Shopify store. */
export class ShopifyCheckoutSource implements CheckoutSource {
  constructor(
    private readonly pool: Pool,
    private readonly tokens: AdminTokenManager,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async fetchAbandoned(tenantId: string, since: Date): Promise<AbandonedCheckout[]> {
    const shop = await withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{ shop_domain: string }>(
        `select shop_domain from shopify_connections where organization_id = $1 and active and auth_type is not null`,
        [tenantId],
      );
      return r.rows[0]?.shop_domain ?? null;
    });
    if (!shop) throw new CartRecoveryError("The Shopify store is not connected (Admin API access is needed).");
    const token = await this.tokens.getAccessToken(tenantId);

    const out: AbandonedCheckout[] = [];
    let cursor: string | null = null;
    for (;;) {
      const page = await this.page(shop, token, cursor, `created_at:>='${since.toISOString()}'`);
      out.push(...page.nodes.map(toAbandonedCheckout));
      if (!page.pageInfo.hasNextPage || out.length >= MAX_CHECKOUTS) break;
      cursor = page.pageInfo.endCursor;
    }
    return out;
  }

  private async page(shop: string, token: string, cursor: string | null, query: string) {
    const response = await this.fetchImpl(`https://${shop}/admin/api/${API_VERSION}/graphql.json`, {
      method: "POST",
      headers: { "content-type": "application/json", "X-Shopify-Access-Token": token },
      body: JSON.stringify({ query: QUERY, variables: { cursor, query } }),
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 401 || response.status === 403) {
      throw new ShopifyAdminAuthError(
        `Shopify refused the access token (${response.status}); it needs the read_orders scope.`,
      );
    }
    if (!response.ok) throw new Error(`Shopify answered HTTP ${response.status}.`);
    const body = (await response.json()) as {
      data?: {
        abandonedCheckouts: {
          pageInfo: { hasNextPage: boolean; endCursor: string | null };
          nodes: GqlCheckout[];
        };
      };
      errors?: { message: string }[];
    };
    if (body.errors?.length) throw new Error(`Shopify: ${body.errors[0]?.message ?? "unknown error"}`);
    if (!body.data) throw new Error("Shopify returned no data.");
    return body.data.abandonedCheckouts;
  }
}
