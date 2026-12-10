import { describe, expect, it } from "vitest";

import { nextRange, rangeSince, summaryCounts, summaryTotals } from "./ranges";

const row = (status: string, count: number, stale = 0) => ({
  status,
  count,
  totalMinor: count * 100,
  codCount: count,
  codMinor: count * 100,
  staleCount: stale,
});

describe("order ranges", () => {
  it("starts each window at local midnight", () => {
    const now = new Date(2026, 11, 10, 15, 30);
    expect(new Date(rangeSince("today", now)!).getTime()).toBe(new Date(2026, 11, 10).getTime());
    expect(new Date(rangeSince("3d", now)!).getTime()).toBe(new Date(2026, 11, 8).getTime());
    expect(new Date(rangeSince("30d", now)!).getTime()).toBe(new Date(2026, 10, 11).getTime());
    expect(rangeSince("all", now)).toBeUndefined();
  });

  it("widens one step at a time", () => {
    expect(nextRange("3d")).toBe("7d");
    expect(nextRange("90d")).toBe("all");
    expect(nextRange("all")).toBeNull();
  });

  it("counts stages and totals from the server summary", () => {
    const rows = [row("pending", 4, 2), row("shipped", 3, 3), row("delivered", 5)];
    const counts = summaryCounts(rows);
    expect(counts.total).toBe(12);
    expect(counts.byStage.action).toBe(4);
    expect(counts.byStage.shipping).toBe(3);
    expect(summaryTotals(rows, [])).toMatchObject({ count: 12, valueMinor: 1200, stale: 2 });
    expect(summaryTotals(rows, ["shipped"])).toMatchObject({ count: 3, stale: 0 });
  });
});
