import { afterEach, describe, expect, it, vi } from "vitest";

import { apiFetch, onWriteSettled, type WriteOutcome } from "./client";

const ok = () => new Response(JSON.stringify({ done: true }), { status: 200, headers: { "content-type": "application/json" } });
const fail = () =>
  new Response(JSON.stringify({ title: "Bad", status: 422, detail: "nope" }), {
    status: 422,
    headers: { "content-type": "application/problem+json" },
  });

describe("change requests report how they finished", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reports changes, but not reads or excluded paths", async () => {
    const seen: WriteOutcome[] = [];
    const stop = onWriteSettled((o) => seen.push(o));
    vi.stubGlobal("fetch", vi.fn(async () => ok()));
    await apiFetch("/v1/orders");
    await apiFetch("/v1/orders/1/transition", { method: "POST", body: {} });
    await apiFetch("/v1/auth/login", { method: "POST", body: {} });
    await apiFetch("/v1/connections/x/test", { method: "POST" });
    stop();
    expect(seen.map((o) => `${o.ok}:${o.method} ${o.path}`)).toEqual(["true:POST /v1/orders/1/transition"]);
  });

  it("reports a failed change with its error, and still throws it", async () => {
    const seen: WriteOutcome[] = [];
    const stop = onWriteSettled((o) => seen.push(o));
    vi.stubGlobal("fetch", vi.fn(async () => fail()));
    await expect(apiFetch("/v1/products/1", { method: "PATCH", body: {} })).rejects.toThrow();
    stop();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.ok).toBe(false);
  });
});
