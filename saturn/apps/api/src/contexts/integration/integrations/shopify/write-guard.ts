/**
 * Shopify is the source of truth. SATURN's background work (the sync, the
 * scheduler, webhooks) only reads it and never changes the store by itself.
 * What a PERSON changes in SATURN still goes to Shopify: a product edited on
 * the catalog page, or an order status, stock count, customer or cost that
 * was queued for that person (see shopify_pending_writes). Those sends run
 * inside `asPersonEdit`, and only there is a store change let out.
 *
 * Two environment switches, both per store (comma-separated *.myshopify.com
 * domains, or "*"):
 *   SHOPIFY_READ_ONLY_SHOPS  nothing at all is sent, not even people's edits
 *                            (an emergency stop);
 *   SHOPIFY_WRITE_SHOPS      the old full two-way sync, which also sends
 *                            SATURN's own differences (test stores only).
 *
 * The guard wraps the process's fetch, so every Shopify call goes through it
 * whichever class makes it. Reads (GraphQL queries, REST GETs) and the
 * access-token request pass; GraphQL mutations and REST writes are refused
 * before anything leaves the server. The only mutations let through are
 * webhook subscriptions, which change no store data and are how new orders
 * reach SATURN.
 */

import { AsyncLocalStorage } from "node:async_hooks";

const personEdit = new AsyncLocalStorage<{ by: string | null }>();

/**
 * Runs `work` as the sending of one person's edit: Shopify writes made inside
 * it are let through (unless the store is stopped by SHOPIFY_READ_ONLY_SHOPS).
 */
export function asPersonEdit<T>(by: string | null, work: () => Promise<T>): Promise<T> {
  return personEdit.run({ by }, work);
}

/** True while a person's edit is being sent. */
export function inPersonEdit(): boolean {
  return personEdit.getStore() !== undefined;
}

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
  return shopList(env.SHOPIFY_WRITE_SHOPS);
}

/** Stores that receive nothing at all, people's edits included. */
export function stoppedShops(env: NodeJS.ProcessEnv = process.env): (shop: string) => boolean {
  return shopList(env.SHOPIFY_READ_ONLY_SHOPS);
}

/**
 * Whether a change may go to this store now: a person's edit is being sent
 * (and the store is not stopped), or the store runs the full two-way sync.
 */
export function mayWrite(env: NodeJS.ProcessEnv = process.env): (shop: string) => boolean {
  const full = writableShops(env);
  const stopped = stoppedShops(env);
  return (shop) => !stopped(shop) && (full(shop) || inPersonEdit());
}

function shopList(value: string | undefined): (shop: string) => boolean {
  const list = (value ?? "")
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
  canWrite: (shop: string) => boolean = mayWrite(),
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
  const guarded = guardShopifyWrites(current.bind(globalThis), mayWrite(), onRefused) as typeof fetch & {
    shopifyGuarded?: true;
  };
  guarded.shopifyGuarded = true;
  globalThis.fetch = guarded;
}
