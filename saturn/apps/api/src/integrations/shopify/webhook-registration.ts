import type { AdminTokenManager } from "./admin-token";

const API_VERSION = "2026-01";

/** Where Shopify sends one business's new orders. */
export function orderWebhookUrl(publicBaseUrl: string, tenantId: string): string {
  return `${publicBaseUrl.replace(/\/+$/, "")}/v1/webhooks/shopify/${tenantId}/orders`;
}

export interface WebhookRegistration {
  registered: boolean;
  /** Why it could not be registered (orders still arrive with the scheduled sync). */
  error: string | null;
}

const LIST = `
  query saturnWebhooks {
    webhookSubscriptions(first: 50, topics: [ORDERS_CREATE]) {
      nodes { id endpoint { __typename ... on WebhookHttpEndpoint { callbackUrl } } }
    }
  }
`;

const CREATE = `
  mutation saturnWebhookCreate($url: URL!) {
    webhookSubscriptionCreate(topic: ORDERS_CREATE, webhookSubscription: { callbackUrl: $url, format: JSON }) {
      webhookSubscription { id }
      userErrors { message }
    }
  }
`;

const DELETE = `
  mutation saturnWebhookDelete($id: ID!) {
    webhookSubscriptionDelete(id: $id) {
      deletedWebhookSubscriptionId
      userErrors { message }
    }
  }
`;

interface Subscription {
  id: string;
  endpoint: { __typename: string; callbackUrl?: string } | null;
}

/**
 * Registers SATURN's "order created" webhook in the linked store through the
 * Admin API, with the app's own credentials. Shopify signs webhooks an app
 * registers with that app's client secret, so no separate webhook secret is
 * needed. Best effort: the scheduled sync still imports every order.
 */
export class ShopifyWebhookRegistrar {
  constructor(
    private readonly tokens: Pick<AdminTokenManager, "getAccessToken">,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async ensureOrderWebhook(tenantId: string, shop: string, callbackUrl: string): Promise<WebhookRegistration> {
    if (!callbackUrl.startsWith("https://")) {
      return { registered: false, error: "Shopify only sends webhooks to an https address." };
    }
    try {
      const token = await this.tokens.getAccessToken(tenantId);
      const existing = await this.list(shop, token);
      if (existing.some((s) => s.endpoint?.callbackUrl === callbackUrl)) {
        return { registered: true, error: null };
      }
      const data = await this.call<{
        webhookSubscriptionCreate: { webhookSubscription: { id: string } | null; userErrors: Array<{ message: string }> };
      }>(shop, token, CREATE, { url: callbackUrl });
      const result = data.webhookSubscriptionCreate;
      if (!result.webhookSubscription) {
        return { registered: false, error: result.userErrors[0]?.message ?? "Shopify did not create the webhook." };
      }
      return { registered: true, error: null };
    } catch (error) {
      return { registered: false, error: error instanceof Error ? error.message : "Unexpected error." };
    }
  }

  /** Removes SATURN's order webhook from the store (before a disconnect). Never throws. */
  async removeOrderWebhook(tenantId: string, shop: string, callbackUrl: string): Promise<number> {
    try {
      const token = await this.tokens.getAccessToken(tenantId);
      const ours = (await this.list(shop, token)).filter((s) => s.endpoint?.callbackUrl === callbackUrl);
      for (const s of ours) await this.call(shop, token, DELETE, { id: s.id });
      return ours.length;
    } catch {
      return 0;
    }
  }

  private async list(shop: string, token: string): Promise<Subscription[]> {
    const data = await this.call<{ webhookSubscriptions: { nodes: Subscription[] } }>(shop, token, LIST, {});
    return data.webhookSubscriptions.nodes;
  }

  private async call<T>(shop: string, token: string, query: string, variables: Record<string, unknown>): Promise<T> {
    const response = await this.fetchImpl(`https://${shop}/admin/api/${API_VERSION}/graphql.json`, {
      method: "POST",
      headers: { "content-type": "application/json", "X-Shopify-Access-Token": token },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`Shopify answered HTTP ${response.status}.`);
    const body = (await response.json()) as { data?: T; errors?: Array<{ message: string }> };
    if (body.errors?.length) throw new Error(`Shopify: ${body.errors[0]?.message ?? "unknown error"}`);
    return body.data as T;
  }
}
