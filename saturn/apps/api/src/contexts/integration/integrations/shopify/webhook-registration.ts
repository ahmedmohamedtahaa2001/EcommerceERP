import { adminGraphqlUrl } from "./admin-api";
import type { AdminTokenManager } from "./admin-token";


/** Where Shopify sends one business's new orders. */
export function orderWebhookUrl(publicBaseUrl: string, tenantId: string): string {
  return `${publicBaseUrl.replace(/\/+$/, "")}/v1/webhooks/shopify/${tenantId}/orders`;
}

/** Where Shopify sends one business's store changes (optional instant updates). */
export function changesWebhookUrl(publicBaseUrl: string, tenantId: string): string {
  return `${publicBaseUrl.replace(/\/+$/, "")}/v1/webhooks/shopify/${tenantId}/changes`;
}

/** Where Shopify sends app lifecycle events (`app/uninstalled`) for one business. */
export function appWebhookUrl(publicBaseUrl: string, tenantId: string): string {
  return `${publicBaseUrl.replace(/\/+$/, "")}/v1/webhooks/shopify/${tenantId}/app`;
}

/** Store changes that start a sync when instant updates are on. */
export const CHANGE_TOPICS = [
  "PRODUCTS_CREATE",
  "PRODUCTS_UPDATE",
  "PRODUCTS_DELETE",
  "INVENTORY_LEVELS_UPDATE",
  "ORDERS_UPDATED",
  "CUSTOMERS_CREATE",
  "CUSTOMERS_UPDATE",
] as const;

/** Instant updates for one store: which change topics are subscribed, and what went wrong. */
export interface InstantUpdates {
  enabled: boolean;
  topics: string[];
  errors: string[];
}

const LIST_CHANGES = `
  query saturnChangeWebhooks($topics: [WebhookSubscriptionTopic!]) {
    webhookSubscriptions(first: 50, topics: $topics) { nodes { id topic uri } }
  }
`;

const CREATE_CHANGE = `
  mutation saturnChangeWebhookCreate($topic: WebhookSubscriptionTopic!, $url: String!) {
    webhookSubscriptionCreate(topic: $topic, webhookSubscription: { uri: $url, format: JSON }) {
      webhookSubscription { id }
      userErrors { message }
    }
  }
`;

/** Every subscription of SATURN's app in the store, wherever it points. */
const WATCH = `
  query saturnWebhookWatch($topics: [WebhookSubscriptionTopic!], $cursor: String) {
    webhookSubscriptions(first: 100, topics: $topics, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes { id topic uri apiVersion { handle } }
    }
  }
`;
const WATCHED_TOPICS = ["ORDERS_CREATE", "APP_UNINSTALLED", ...CHANGE_TOPICS];

export interface FoundSubscription {
  topic: string;
  uri: string | null;
  /** The version Shopify writes this delivery in. It is set in the app, not by the request. */
  apiVersion: string | null;
}

export interface WebhookRegistration {
  registered: boolean;
  /** Why it could not be registered (orders still arrive with the scheduled sync). */
  error: string | null;
}

const LIST = `
  query saturnWebhooks {
    webhookSubscriptions(first: 50, topics: [ORDERS_CREATE]) {
      nodes { id uri }
    }
  }
`;

const CREATE = `
  mutation saturnWebhookCreate($url: String!) {
    webhookSubscriptionCreate(topic: ORDERS_CREATE, webhookSubscription: { uri: $url, format: JSON }) {
      webhookSubscription { id }
      userErrors { message }
    }
  }
`;

const LIST_UNINSTALL = `
  query saturnUninstallWebhooks {
    webhookSubscriptions(first: 50, topics: [APP_UNINSTALLED]) { nodes { id uri } }
  }
`;

const CREATE_UNINSTALL = `
  mutation saturnUninstallWebhookCreate($url: String!) {
    webhookSubscriptionCreate(topic: APP_UNINSTALLED, webhookSubscription: { uri: $url, format: JSON }) {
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
  /** The delivery address (`uri` replaced the deprecated `endpoint.callbackUrl` in 2026-01). */
  uri: string | null;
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
    return this.ensure(tenantId, shop, callbackUrl, LIST, CREATE);
  }

  /** Removes SATURN's order webhook from the store (before a disconnect). Never throws. */
  async removeOrderWebhook(tenantId: string, shop: string, callbackUrl: string): Promise<number> {
    return this.remove(tenantId, shop, callbackUrl, LIST);
  }

  /**
   * Registers `app/uninstalled`, so SATURN stops syncing as soon as the app
   * is removed from the store. Shopify deletes the store's subscriptions
   * itself on uninstall; a reinstall (re-saving the link) registers it again.
   */
  async ensureUninstallWebhook(tenantId: string, shop: string, callbackUrl: string): Promise<WebhookRegistration> {
    return this.ensure(tenantId, shop, callbackUrl, LIST_UNINSTALL, CREATE_UNINSTALL);
  }

  /** Removes the `app/uninstalled` subscription (before a disconnect). Never throws. */
  async removeUninstallWebhook(tenantId: string, shop: string, callbackUrl: string): Promise<number> {
    return this.remove(tenantId, shop, callbackUrl, LIST_UNINSTALL);
  }

  private async ensure(
    tenantId: string,
    shop: string,
    callbackUrl: string,
    listQuery: string,
    createMutation: string,
  ): Promise<WebhookRegistration> {
    if (!callbackUrl.startsWith("https://")) {
      return { registered: false, error: "Shopify only sends webhooks to an https address." };
    }
    try {
      const token = await this.tokens.getAccessToken(tenantId);
      const existing = await this.list(shop, token, listQuery);
      if (existing.some((s) => s.uri === callbackUrl)) {
        return { registered: true, error: null };
      }
      const data = await this.call<{
        webhookSubscriptionCreate: { webhookSubscription: { id: string } | null; userErrors: Array<{ message: string }> };
      }>(shop, token, createMutation, { url: callbackUrl });
      const result = data.webhookSubscriptionCreate;
      if (!result.webhookSubscription) {
        return { registered: false, error: result.userErrors[0]?.message ?? "Shopify did not create the webhook." };
      }
      return { registered: true, error: null };
    } catch (error) {
      return { registered: false, error: error instanceof Error ? error.message : "Unexpected error." };
    }
  }

  private async remove(tenantId: string, shop: string, callbackUrl: string, listQuery: string): Promise<number> {
    try {
      const token = await this.tokens.getAccessToken(tenantId);
      const ours = (await this.list(shop, token, listQuery)).filter((s) => s.uri === callbackUrl);
      for (const s of ours) await this.call(shop, token, DELETE, { id: s.id });
      return ours.length;
    } catch {
      return 0;
    }
  }

  /** Which change topics this store sends to SATURN now. */
  async instantUpdates(tenantId: string, shop: string, callbackUrl: string): Promise<InstantUpdates> {
    try {
      const token = await this.tokens.getAccessToken(tenantId);
      const topics = (await this.listChanges(shop, token)).filter((s) => s.uri === callbackUrl).map((s) => s.topic);
      return { enabled: topics.length > 0, topics, errors: [] };
    } catch (error) {
      return { enabled: false, topics: [], errors: [error instanceof Error ? error.message : "Unexpected error."] };
    }
  }

  /**
   * Turns optional instant updates on (subscribes every change topic to
   * SATURN's changes address) or off (removes those subscriptions). Webhook
   * subscriptions change no store data, so the write guard lets them through.
   */
  async setInstantUpdates(tenantId: string, shop: string, callbackUrl: string, enabled: boolean): Promise<InstantUpdates> {
    if (enabled && !callbackUrl.startsWith("https://")) {
      return { enabled: false, topics: [], errors: ["Shopify only sends webhooks to an https address."] };
    }
    const errors: string[] = [];
    try {
      const token = await this.tokens.getAccessToken(tenantId);
      const ours = (await this.listChanges(shop, token)).filter((s) => s.uri === callbackUrl);
      if (enabled) {
        const have = new Set(ours.map((s) => s.topic));
        for (const topic of CHANGE_TOPICS.filter((t) => !have.has(t))) {
          const data = await this.call<{
            webhookSubscriptionCreate: { webhookSubscription: { id: string } | null; userErrors: Array<{ message: string }> };
          }>(shop, token, CREATE_CHANGE, { topic, url: callbackUrl });
          if (!data.webhookSubscriptionCreate.webhookSubscription) {
            errors.push(`${topic}: ${data.webhookSubscriptionCreate.userErrors[0]?.message ?? "not created"}`);
          }
        }
      } else {
        for (const s of ours) await this.call(shop, token, DELETE, { id: s.id });
      }
    } catch (error) {
      errors.push(error instanceof Error ? error.message : "Unexpected error.");
    }
    const now = await this.instantUpdates(tenantId, shop, callbackUrl);
    return { ...now, errors: [...errors, ...now.errors] };
  }

  /** All of them, or an error: half a list would show healthy ones as lost. */
  async subscriptions(tenantId: string, shop: string): Promise<FoundSubscription[]> {
    const token = await this.tokens.getAccessToken(tenantId);
    const out: FoundSubscription[] = [];
    for (let cursor: string | null = null, page = 0; ; page += 1) {
      if (page >= 20) throw new Error("Shopify's list of webhooks does not end.");
      const { webhookSubscriptions: list }: { webhookSubscriptions: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: { topic: string; uri: string | null; apiVersion: { handle: string } | null }[] } } =
        await this.call(shop, token, WATCH, { topics: WATCHED_TOPICS, cursor });
      out.push(...list.nodes.map((n) => ({ topic: n.topic, uri: n.uri, apiVersion: n.apiVersion?.handle ?? null })));
      if (!list.pageInfo.hasNextPage) return out;
      if (!list.pageInfo.endCursor || list.pageInfo.endCursor === cursor) throw new Error("Shopify's list of webhooks can't be read to the end.");
      cursor = list.pageInfo.endCursor;
    }
  }

  /** Asks for one subscription. The reason when Shopify says no; whether it is there, `subscriptions` tells. */
  async subscribe(tenantId: string, shop: string, topic: string, uri: string): Promise<string | null> {
    try {
      const { webhookSubscriptionCreate: r } = await this.call<{ webhookSubscriptionCreate: { webhookSubscription: { id: string } | null; userErrors: Array<{ message: string }> } }>(
        shop, await this.tokens.getAccessToken(tenantId), CREATE_CHANGE, { topic, url: uri });
      return r.webhookSubscription ? null : (r.userErrors[0]?.message ?? "not created");
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  private async listChanges(shop: string, token: string): Promise<Array<{ id: string; topic: string; uri: string }>> {
    const data = await this.call<{ webhookSubscriptions: { nodes: Array<{ id: string; topic: string; uri: string }> } }>(
      shop,
      token,
      LIST_CHANGES,
      { topics: [...CHANGE_TOPICS] },
    );
    return data.webhookSubscriptions.nodes;
  }

  private async list(shop: string, token: string, query: string): Promise<Subscription[]> {
    const data = await this.call<{ webhookSubscriptions: { nodes: Subscription[] } }>(shop, token, query, {});
    return data.webhookSubscriptions.nodes;
  }

  private async call<T>(shop: string, token: string, query: string, variables: Record<string, unknown>): Promise<T> {
    const response = await this.fetchImpl(adminGraphqlUrl(shop), {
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
