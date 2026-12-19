import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Counts outgoing HTTP calls made while some work runs, without threading a
 * counter through every caller: `countCalls` opens a scope, and a fetch
 * wrapped with `countingFetch` adds one to the scope it is called in. Calls
 * made outside any scope are not counted. Used to measure how many Shopify
 * calls one sync makes.
 */
const scope = new AsyncLocalStorage<{ calls: number }>();

/** Runs `work` and reports how many counted calls it made. */
export async function countCalls<T>(work: () => Promise<T>): Promise<{ result: T; calls: number }> {
  const counter = { calls: 0 };
  const result = await scope.run(counter, work);
  return { result, calls: counter.calls };
}

/** A fetch that counts each call whose URL matches `match` in the current scope. */
export function countingFetch(inner: typeof fetch, match: RegExp): typeof fetch {
  return ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const counter = scope.getStore();
    if (counter && match.test(url)) counter.calls += 1;
    return inner(input, init);
  }) as typeof fetch;
}

/** Shopify Admin API addresses. */
export const SHOPIFY_ADMIN_URL = /^https:\/\/[^/]+\.myshopify\.com\/admin\//;
