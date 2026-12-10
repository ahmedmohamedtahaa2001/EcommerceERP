/**
 * Keeps SATURN read-only toward Shopify unless a store is explicitly allowed
 * to receive changes. A connected store is often a merchant's live
 * production store: SATURN may read everything from it, but it must not
 * create, change or delete orders, products, stock, costs or customers there
 * unless the operator opted in.
 *
 * Opt-in is per store, by environment: SHOPIFY_WRITE_SHOPS is a
 * comma-separated list of *.myshopify.com domains (or "*" for every store).
 * Unset means no store receives changes.
 *
 * The guard wraps the process's fetch, so every Shopify call goes through it
 * whichever class makes it. Reads (GraphQL queries, REST GETs) and the
 * access-token request pass; GraphQL mutations and REST writes are refused
 * before anything leaves the server. The only mutations let through are
 * webhook subscriptions, which change no store data and are how new orders
 * reach SATURN.
 */

export class ShopifyReadOnlyError extends Error {
  readonly code = "shopify-read-only";
  constructor(shop: string) {
    super(`SATURN is read-only for ${shop}: the change was not sent to Shopify.`);
  }
}

const ALLOWED_MUTATION = /\bwebhookSubscription(?:Create|Delete)\s*\(/;
/** Anything that would touch store data, even next to an allowed mutation. */
const STORE_DATA_MUTATION =
  /\b(?:product|productVariant|inventory|order|draftOrder|fulfillment|customer|metafields?|file|stagedUploads|refund|collection|priceList|location|discount|giftCard|tags)\w*\s*\(/i;

/** True when a GraphQL document contains a mutation operation. */
export function isMutation(document: string): boolean {
  const withoutStrings = document.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/#[^\n]*/g, "");
  return /(?:^|[\s}])mutation\b/.test(withoutStrings);
}

/** Whether a GraphQL mutation document only (un)registers webhooks. */
export function isWebhookOnly(document: string): boolean {
  if (!ALLOWED_MUTATION.test(document)) return false;
  const rest = document.replace(/\bwebhookSubscription(?:Create|Delete)\s*\(/g, "");
  return !STORE_DATA_MUTATION.test(rest);
}

export function writableShops(env: NodeJS.ProcessEnv = process.env): (shop: string) => boolean {
  const list = (env.SHOPIFY_WRITE_SHOPS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (list.includes("*")) return () => true;
  return (shop) => list.includes(shop.toLowerCase());
}

function requestUrl(input: Parameters<typeof fetch>[0]): URL | null {
  try {
    if (typeof input === "string") return new URL(input);
    if (input instanceof URL) return input;
    return new URL(input.url);
  } catch {
    return null;
  }
}

/**
 * Decides whether one request may go out. Returns the refusal, or null.
 * Pure: exported for tests.
 */
export function refusal(
  url: URL | null,
  method: string,
  body: unknown,
  canWrite: (shop: string) => boolean,
): ShopifyReadOnlyError | null {
  if (!url || !url.hostname.endsWith(".myshopify.com")) return null;
  if (!url.pathname.startsWith("/admin/api/")) return null; // e.g. the token request
  if (canWrite(url.hostname)) return null;
  const verb = method.toUpperCase();
  if (verb === "GET" || verb === "HEAD") return null;
  if (url.pathname.endsWith("/graphql.json")) {
    let document = "";
    if (typeof body === "string") {
      try {
        const parsed = JSON.parse(body) as { query?: unknown };
        document = typeof parsed.query === "string" ? parsed.query : "";
      } catch {
        return new ShopifyReadOnlyError(url.hostname);
      }
    } else {
      // A body we cannot read is not proven harmless.
      return new ShopifyReadOnlyError(url.hostname);
    }
    if (!isMutation(document)) return null;
    if (isWebhookOnly(document)) return null;
    return new ShopifyReadOnlyError(url.hostname);
  }
  // REST writes (POST/PUT/PATCH/DELETE on admin resources).
  return new ShopifyReadOnlyError(url.hostname);
}

/** Wraps a fetch so Shopify changes go out only for allowed stores. */
export function guardShopifyWrites(
  inner: typeof fetch,
  canWrite: (shop: string) => boolean = writableShops(),
  onRefused?: (error: ShopifyReadOnlyError) => void,
): typeof fetch {
  const guarded = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const refused = refusal(requestUrl(input), method, init?.body, canWrite);
    if (refused) {
      onRefused?.(refused);
      throw refused;
    }
    return inner(input, init);
  }) as typeof fetch;
  return guarded;
}

/** Installs the guard on the process's fetch (call once, at startup). */
export function installShopifyWriteGuard(onRefused?: (error: ShopifyReadOnlyError) => void): void {
  const current = globalThis.fetch as typeof fetch & { shopifyGuarded?: true };
  if (current.shopifyGuarded) return;
  const guarded = guardShopifyWrites(current.bind(globalThis), writableShops(), onRefused) as typeof fetch & {
    shopifyGuarded?: true;
  };
  guarded.shopifyGuarded = true;
  globalThis.fetch = guarded;
}
