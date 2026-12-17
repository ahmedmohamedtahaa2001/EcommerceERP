/**
 * Shopify GraphQL Admin rate limits, handled in one place.
 *
 * Shopify meters the GraphQL Admin API with a leaky bucket of cost points per
 * app and store (2,000 points restoring 100/s on a standard plan). Every
 * answer carries `extensions.cost.throttleStatus`. When the bucket is empty
 * Shopify answers HTTP 200 with `errors[].extensions.code = "THROTTLED"` (or,
 * for some limits, HTTP 429) and does NOT run the operation, so sending the
 * same request again later is safe, mutations included.
 * Source: https://shopify.dev/docs/apps/build/apis/graphql-admin/rate-limits
 * and https://shopify.dev/docs/api/admin-graphql/2026-01 (error codes).
 *
 * The wrapper sits on the process's fetch (like the write guard), so every
 * sync module gets it without each copy of its GraphQL helper changing:
 * - before a call, it waits when the last known bucket is nearly empty;
 * - after a throttled answer, it waits for the bucket to refill (or for
 *   `Retry-After`) and sends the request again, a bounded number of times.
 * Any other answer, including 5xx, is returned untouched: a 5xx on a mutation
 * may have been applied, so retrying it is the caller's decision.
 */

export interface ThrottleStatus {
  maximumAvailable: number;
  currentlyAvailable: number;
  restoreRate: number;
}

interface BucketState extends ThrottleStatus {
  /** When `currentlyAvailable` was reported (ms). */
  at: number;
}

export interface ThrottleOptions {
  /** Attempts in all, the first one included. */
  maxAttempts?: number;
  /** Longest single wait, ms. */
  maxWaitMs?: number;
  /** Points to keep in reserve before sending (fraction of the bucket). */
  reserveFraction?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  random?: () => number;
  onThrottled?: (info: { shop: string; attempt: number; waitMs: number }) => void;
}

const DEFAULTS = {
  maxAttempts: 5,
  maxWaitMs: 10_000,
  reserveFraction: 0.05,
};

/** Exponential backoff with full jitter: random in [base·2^(n-1)/2, base·2^(n-1)], capped. Pure. */
export function backoffMs(attempt: number, random: () => number = Math.random, baseMs = 500, capMs = 10_000): number {
  const ceiling = Math.min(capMs, baseMs * 2 ** Math.max(0, attempt - 1));
  return Math.round(ceiling / 2 + (ceiling / 2) * random());
}

/**
 * How long to wait after a throttled answer. Pure.
 * - `Retry-After` (seconds) wins when Shopify sends it;
 * - otherwise, the time for the bucket to hold what the query asked for;
 * - otherwise (no cost data), exponential backoff with jitter.
 */
export function throttleWaitMs(input: {
  attempt: number;
  retryAfterSeconds?: number | null;
  requestedCost?: number | null;
  status?: ThrottleStatus | null;
  maxWaitMs?: number;
  random?: (() => number) | undefined;
}): number {
  const cap = input.maxWaitMs ?? DEFAULTS.maxWaitMs;
  if (input.retryAfterSeconds != null && Number.isFinite(input.retryAfterSeconds) && input.retryAfterSeconds >= 0) {
    return Math.min(cap, Math.ceil(input.retryAfterSeconds * 1000));
  }
  const s = input.status;
  if (s && s.restoreRate > 0) {
    const needed = Math.max(1, (input.requestedCost ?? 50) - s.currentlyAvailable);
    // A little extra so the retry does not land exactly on the edge.
    return Math.min(cap, Math.ceil((needed / s.restoreRate) * 1000) + 100);
  }
  return Math.min(cap, backoffMs(input.attempt, input.random));
}

/**
 * Wait before sending, given the last known bucket. Pure. Zero when the
 * bucket (refilled since it was reported) still holds the reserve.
 */
export function preflightWaitMs(state: BucketState | undefined, now: number, reserveFraction: number, maxWaitMs: number): number {
  if (!state || state.restoreRate <= 0) return 0;
  const elapsed = Math.max(0, now - state.at) / 1000;
  const estimated = Math.min(state.maximumAvailable, state.currentlyAvailable + elapsed * state.restoreRate);
  const reserve = state.maximumAvailable * reserveFraction;
  if (estimated >= reserve) return 0;
  return Math.min(maxWaitMs, Math.ceil(((reserve - estimated) / state.restoreRate) * 1000));
}

interface GraphqlCostBody {
  errors?: Array<{ extensions?: { code?: string } }>;
  extensions?: { cost?: { requestedQueryCost?: number; throttleStatus?: ThrottleStatus } };
}

/** Reads what the wrapper needs from an answer body. Pure. */
export function readCost(body: unknown): { throttled: boolean; requestedCost: number | null; status: ThrottleStatus | null } {
  const b = (body ?? {}) as GraphqlCostBody;
  const throttled = Array.isArray(b.errors) && b.errors.some((e) => e?.extensions?.code === "THROTTLED");
  const cost = b.extensions?.cost;
  const s = cost?.throttleStatus;
  const status =
    s && Number.isFinite(s.maximumAvailable) && Number.isFinite(s.currentlyAvailable) && Number.isFinite(s.restoreRate)
      ? { maximumAvailable: s.maximumAvailable, currentlyAvailable: s.currentlyAvailable, restoreRate: s.restoreRate }
      : null;
  return { throttled, requestedCost: typeof cost?.requestedQueryCost === "number" ? cost.requestedQueryCost : null, status };
}

function adminGraphqlShop(input: Parameters<typeof fetch>[0]): string | null {
  let raw: string;
  if (typeof input === "string") raw = input;
  else if (input instanceof URL) raw = input.href;
  else if (input instanceof Request) raw = input.url;
  else return null;
  try {
    const url = new URL(raw);
    if (!url.hostname.endsWith(".myshopify.com")) return null;
    if (!url.pathname.startsWith("/admin/api/") || !url.pathname.endsWith("/graphql.json")) return null;
    return url.hostname;
  } catch {
    return null;
  }
}

function retryAfterSeconds(response: Response): number | null {
  const header = response.headers.get("retry-after");
  if (!header) return null;
  const n = Number(header);
  return Number.isFinite(n) ? n : null;
}

/** Wraps a fetch so Shopify GraphQL Admin calls respect the cost bucket. */
export function throttleShopifyAdmin(inner: typeof fetch, options: ThrottleOptions = {}): typeof fetch {
  const maxAttempts = options.maxAttempts ?? DEFAULTS.maxAttempts;
  const maxWaitMs = options.maxWaitMs ?? DEFAULTS.maxWaitMs;
  const reserveFraction = options.reserveFraction ?? DEFAULTS.reserveFraction;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = options.now ?? Date.now;
  const buckets = new Map<string, BucketState>();

  const wrapped = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const shop = adminGraphqlShop(input);
    // A Request object's body can be read once; only string bodies are resent.
    const resendable = shop !== null && !(input instanceof Request) && (init?.body == null || typeof init.body === "string");
    if (!resendable) return inner(input, init);

    const pre = preflightWaitMs(buckets.get(shop), now(), reserveFraction, maxWaitMs);
    if (pre > 0) await sleep(pre);

    for (let attempt = 1; ; attempt += 1) {
      const response = await inner(input, init);
      let throttled = response.status === 429;
      let requestedCost: number | null = null;
      let status: ThrottleStatus | null = null;
      if (response.ok) {
        const body: unknown = await response.clone().json().catch(() => null);
        const cost = readCost(body);
        throttled = cost.throttled;
        requestedCost = cost.requestedCost;
        status = cost.status;
        if (status) buckets.set(shop, { ...status, at: now() });
      }
      if (!throttled || attempt >= maxAttempts || init?.signal?.aborted) return response;
      const waitMs = throttleWaitMs({
        attempt,
        retryAfterSeconds: retryAfterSeconds(response),
        requestedCost,
        status,
        maxWaitMs,
        random: options.random,
      });
      options.onThrottled?.({ shop, attempt, waitMs });
      await sleep(waitMs);
      if (init?.signal?.aborted) return response;
    }
  }) as typeof fetch;
  return wrapped;
}

/** Installs the wrapper on the process's fetch (call once, at startup, after the write guard). */
export function installShopifyThrottle(options: ThrottleOptions = {}): void {
  const current = globalThis.fetch as typeof fetch & { shopifyThrottled?: true };
  if (current.shopifyThrottled) return;
  const wrapped = throttleShopifyAdmin(current.bind(globalThis), options) as typeof fetch & { shopifyThrottled?: true };
  wrapped.shopifyThrottled = true;
  globalThis.fetch = wrapped;
}
