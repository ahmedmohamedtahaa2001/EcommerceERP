import { describe, expect, it } from "vitest";

import { weekly } from "./SalesOverview";

const day = (n: number) => ({ date: `2026-12-${String(n).padStart(2, "0")}`, units: 1, revenueMinor: 100 });

describe("weekly", () => {
  it("counts full weeks back from the last day", () => {
    const days = Array.from({ length: 10 }, (_, i) => day(i + 1));
    const weeks = weekly(days);
    expect(weeks).toHaveLength(2);
    expect(weeks[1]).toEqual({ date: "2026-12-04", units: 7, revenueMinor: 700 });
    expect(weeks[0]).toEqual({ date: "2026-12-01", units: 3, revenueMinor: 300 });
  });

  it("returns nothing for no days", () => {
    expect(weekly([])).toEqual([]);
  });
});
