import { describe, expect, it } from "vitest";

import {
  backoffMs,
  preflightWaitMs,
  readCost,
  throttleShopifyAdmin,
  throttleWaitMs,
} from "../src/contexts/integration/integrations/shopify/admin-throttle";

const URL_GQL = "https://demo.myshopify.com/admin/api/2026-01/graphql.json";
const status = (currentlyAvailable: number) => ({ maximumAvailable: 2000, currentlyAvailable, restoreRate: 100 });

function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" }, ...init });
}
const throttledBody = {
  errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }],
  extensions: { cost: { requestedQueryCost: 252, actualQueryCost: null, throttleStatus: status(12) } },
};
const okBody = { data: { shop: { name: "x" } }, extensions: { cost: { requestedQueryCost: 2, throttleStatus: status(1990) } } };

describe("Shopify throttle rules (pure)", () => {
  it("reads THROTTLED and the bucket from an answer", () => {
    expect(readCost(throttledBody)).toEqual({ throttled: true, requestedCost: 252, status: status(12) });
    expect(readCost(okBody).throttled).toBe(false);
    expect(readCost(null)).toEqual({ throttled: false, requestedCost: null, status: null });
  });

  it("waits until the bucket holds the requested cost", () => {
    // needs 240 points at 100/s → 2.4 s + 100 ms margin
    expect(throttleWaitMs({ attempt: 1, requestedCost: 252, status: status(12) })).toBe(2500);
  });

  it("prefers Retry-After, and caps every wait", () => {
    expect(throttleWaitMs({ attempt: 1, retryAfterSeconds: 2, status: status(0) })).toBe(2000);
    expect(throttleWaitMs({ attempt: 1, retryAfterSeconds: 600 })).toBe(10_000);
  });

  it("falls back to jittered exponential backoff without cost data", () => {
    expect(backoffMs(1, () => 0)).toBe(250);
    expect(backoffMs(1, () => 1)).toBe(500);
    expect(backoffMs(3, () => 1)).toBe(2000);
    expect(backoffMs(30, () => 1)).toBe(10_000);
  });

  it("pauses before sending only when the refilled bucket is below the reserve", () => {
    const at = 1_000_000;
    expect(preflightWaitMs(undefined, at, 0.05, 10_000)).toBe(0);
    expect(preflightWaitMs({ ...status(1500), at }, at, 0.05, 10_000)).toBe(0);
    // 20 points, reserve 100 → 0.8 s
    expect(preflightWaitMs({ ...status(20), at }, at, 0.05, 10_000)).toBe(800);
    // 1 s later it has refilled past the reserve
    expect(preflightWaitMs({ ...status(20), at }, at + 1000, 0.05, 10_000)).toBe(0);
  });
});

describe("throttleShopifyAdmin", () => {
  function harness(answers: Array<() => Response>) {
    const calls: string[] = [];
    const sleeps: number[] = [];
    let i = 0;
    const inner = (async (input: Parameters<typeof fetch>[0]) => {
      calls.push(String(input));
      const next = answers[Math.min(i, answers.length - 1)];
      i += 1;
      return next!();
    }) as typeof fetch;
    const wrapped = throttleShopifyAdmin(inner, {
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      random: () => 1,
    });
    return { wrapped, calls, sleeps };
  }

  it("resends a THROTTLED request after waiting, and returns the good answer", async () => {
    const h = harness([() => json(throttledBody), () => json(okBody)]);
    const response = await h.wrapped(URL_GQL, { method: "POST", body: JSON.stringify({ query: "{ shop { name } }" }) });
    expect(await response.json()).toEqual(okBody);
    expect(h.calls).toHaveLength(2);
    expect(h.sleeps).toEqual([2500]);
  });

  it("honours Retry-After on HTTP 429", async () => {
    const h = harness([() => new Response("slow down", { status: 429, headers: { "retry-after": "1" } }), () => json(okBody)]);
    const response = await h.wrapped(URL_GQL, { method: "POST", body: "{}" });
    expect(response.status).toBe(200);
    expect(h.sleeps).toEqual([1000]);
  });

  it("gives up after the attempt limit and returns the last throttled answer", async () => {
    const h = harness([() => json(throttledBody)]);
    const response = await h.wrapped(URL_GQL, { method: "POST", body: "{}" });
    expect(readCost(await response.json()).throttled).toBe(true);
    expect(h.calls).toHaveLength(5);
  });

  it("never retries a 5xx (a mutation may already have been applied)", async () => {
    const h = harness([() => new Response("boom", { status: 502 }), () => json(okBody)]);
    const response = await h.wrapped(URL_GQL, { method: "POST", body: "{}" });
    expect(response.status).toBe(502);
    expect(h.calls).toHaveLength(1);
  });

  it("leaves other URLs alone", async () => {
    const h = harness([() => new Response("x", { status: 429 })]);
    const response = await h.wrapped("https://app.bosta.co/api/v2/deliveries", { method: "GET" });
    expect(response.status).toBe(429);
    expect(h.calls).toHaveLength(1);
  });

  it("paces the next call when the last answer left the bucket nearly empty", async () => {
    const low = { data: {}, extensions: { cost: { requestedQueryCost: 10, throttleStatus: status(0) } } };
    const h = harness([() => json(low), () => json(okBody)]);
    await h.wrapped(URL_GQL, { method: "POST", body: "{}" });
    await h.wrapped(URL_GQL, { method: "POST", body: "{}" });
    expect(h.calls).toHaveLength(2);
    expect(h.sleeps.length).toBe(1);
    expect(h.sleeps[0]).toBeGreaterThan(0);
  });
});

import { nextAttemptDelayMs, statusAfterFailure } from "../src/contexts/integration/integrations/shopify/pending-writes";

describe("Shopify edit retry timing (pure)", () => {
  it("waits about 1, 5, 15, then 60 minutes, with jitter", () => {
    expect(nextAttemptDelayMs(1, () => 0.5)).toBe(60_000);
    expect(nextAttemptDelayMs(2, () => 0.5)).toBe(300_000);
    expect(nextAttemptDelayMs(3, () => 0.5)).toBe(900_000);
    expect(nextAttemptDelayMs(9, () => 0.5)).toBe(3_600_000);
    expect(nextAttemptDelayMs(1, () => 0)).toBe(48_000);
    expect(nextAttemptDelayMs(1, () => 1)).toBe(72_000);
  });
  it("gives up after five tries", () => {
    expect(statusAfterFailure(4)).toBe("pending");
    expect(statusAfterFailure(5)).toBe("failed");
  });
});
