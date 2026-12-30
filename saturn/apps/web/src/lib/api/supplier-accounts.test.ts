import { describe, expect, it } from "vitest";

import { coverOldestFirst } from "./supplier-accounts";

describe("coverOldestFirst", () => {
  const open = [{ id: "a", openMinor: 100 }, { id: "b", openMinor: 50 }];
  it("fills the first bill before the next, and leaves the rest over", () => {
    expect(coverOldestFirst(120, open)).toEqual([{ debitId: "a", amountMinor: 100 }, { debitId: "b", amountMinor: 20 }]);
    expect(coverOldestFirst(100, open)).toEqual([{ debitId: "a", amountMinor: 100 }]);
    expect(coverOldestFirst(500, open).reduce((s, a) => s + a.amountMinor, 0)).toBe(150);
    expect(coverOldestFirst(0, open)).toEqual([]);
  });
});
