import { describe, expect, it } from "vitest";

import { coverageNote, coverageVerdict, mustWalkAgain, orderAccess } from "../src/contexts/integration/integrations/shopify/history-coverage";
import { readAllPages, type Connection } from "../src/contexts/integration/integrations/shopify/read-all";

describe("order history coverage", () => {
  it("reads the access from the token's scopes", () => {
    expect(orderAccess("read_orders,read_all_orders")).toBe("all");
    expect(orderAccess("write_orders read_all_orders")).toBe("all");
    expect(orderAccess("read_products, write_orders")).toBe("last_60_days");
    // read_all_orders gives nothing on its own; no scopes known, nothing claimed.
    for (const s of ["read_all_orders", "read_products", "", null]) expect(orderAccess(s)).toBe("unknown");
  });

  it("is complete only with proof", () => {
    expect(coverageVerdict({ done: true, access: "all" })).toBe("complete");
    expect(coverageVerdict({ done: true, access: "last_60_days" })).toBe("limited_60_days");
    expect(coverageVerdict({ done: true, access: "unknown" })).toBe("unknown");
    expect(coverageVerdict({ done: true, access: null })).toBe("unknown");
    expect(coverageVerdict({ done: false, access: "all" })).toBe("in_progress");
  });

  it("walks again only when full access is new", () => {
    expect(mustWalkAgain({ done: true, access: "last_60_days" }, "all")).toBe(true);
    expect(mustWalkAgain({ done: true, access: null }, "all")).toBe(true);
    expect(mustWalkAgain({ done: true, access: "all" }, "all")).toBe(false);
    expect(mustWalkAgain({ done: false, access: null }, "all")).toBe(false);
    expect(mustWalkAgain({ done: true, access: "unknown" }, "last_60_days")).toBe(false);
  });

  it("only a complete history is called all", () => {
    const c = { access: null, finishedAt: null, oldestReadAt: "2026-11-02T00:00:00.000Z" };
    expect(coverageNote({ ...c, verdict: "complete" }, null)).toMatch(/all history in/);
    for (const verdict of ["limited_60_days", "unknown", "in_progress"] as const) expect(coverageNote({ ...c, verdict }, null)).not.toMatch(/all history/);
  });
});

describe("readAllPages", () => {
  const page = (ids: number[], next: string | null): Connection<{ id: string }> => ({ pageInfo: { hasNextPage: next !== null, endCursor: next }, nodes: ids.map((i) => ({ id: String(i) })) });

  it("returns every entry, or throws", async () => {
    expect(await readAllPages("x", page([1, 2], "a"), async () => page([3], null))).toHaveLength(3);
    await expect(readAllPages("x", page([1], "a"), async () => page([1], null))).rejects.toThrow(/listed twice/);
    await expect(readAllPages("x", page([1], "a"), async () => page([2], "a"))).rejects.toThrow(/next page/);
    await expect(readAllPages("x", page([1], "a"), async () => null)).rejects.toThrow(/missing/);
    await expect(readAllPages("x", { nodes: [{ id: "1" }] } as never, async () => null)).rejects.toThrow(/missing/);
  });
});
