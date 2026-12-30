import { describe, expect, it } from "vitest";

import { missingRights, RIGHT_NEEDS, rightsChange, toggleRight } from "../src/role-rules";

describe("rights of custom roles", () => {
  it("says what is missing for a right to work", () => {
    expect(missingRights(["orders:approve_cancel"])).toEqual(["orders:read", "orders:update"]);
    expect(missingRights(["orders:read", "orders:export"])).toEqual([]);
  });

  it("ticks what a right needs, and clears what needs a cleared one", () => {
    expect(toggleRight([], "orders:record_refusal")).toEqual(["orders:read", "orders:record_refusal", "orders:update"]);
    expect(toggleRight(["orders:read", "orders:record_refusal", "orders:update", "audit:read"], "orders:read")).toEqual(["audit:read"]);
    for (const right of Object.keys(RIGHT_NEEDS)) expect(missingRights(toggleRight([], right)), right).toEqual([]);
  });

  it("lists what a change gives and takes", () => {
    expect(rightsChange(["a", "b"], ["b", "c"])).toEqual({ added: ["c"], removed: ["a"] });
  });
});
