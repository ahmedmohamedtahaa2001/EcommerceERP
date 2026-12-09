import { describe, expect, it } from "vitest";

import { ORDER_STATUSES } from "../../components/ui";
import { comparePeriods, countOrders, isStageId, stageOf } from "./stages";

describe("order stages", () => {
  it("puts every status in exactly one stage", () => {
    for (const status of ORDER_STATUSES) expect(stageOf(status)).not.toBeNull();
  });

  it("counts by status and by stage", () => {
    const { byStatus, byStage } = countOrders([
      { status: "pending" },
      { status: "on_hold" },
      { status: "shipped" },
      { status: "delivered" },
      { status: "returned_to_sender" },
    ]);
    expect(byStatus.pending).toBe(1);
    expect(byStage).toEqual({ action: 2, preparing: 0, shipping: 1, done: 1, cancelled: 0, returned: 1 });
  });

  it("recognises stage ids", () => {
    expect(isStageId("shipping")).toBe(true);
    expect(isStageId("shipped")).toBe(false);
  });
});

describe("comparePeriods", () => {
  const daily = ["01", "02", "03", "04"].map((d, i) => ({ date: `2026-12-${d}`, n: [1, 2, 3, 5][i]! }));
  it("compares the last days with the days before", () => {
    expect(comparePeriods(daily, 2, (d) => d.n)).toEqual({
      current: 8,
      previous: 3,
      change: 5 / 3,
    });
  });
  it("has no change without a previous figure", () => {
    expect(comparePeriods(daily.slice(2), 2, (d) => d.n).change).toBeNull();
  });
});
