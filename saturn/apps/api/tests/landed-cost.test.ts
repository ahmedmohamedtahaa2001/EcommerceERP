import { describe, expect, it } from "vitest";

import { splitByWeight } from "../src/contexts/analytics/scorecards/landed-cost";

const sum = (n: number[]) => n.reduce((a, b) => a + b, 0);

describe("splitting a cost over purchase order lines", () => {
  it("gives the first line its share, also when it is not the largest", () => {
    expect(splitByWeight(1000, [100, 300, 600])).toEqual([100, 300, 600]);
  });
  it("adds up to the total when it does not divide", () => {
    expect(splitByWeight(1000, [1, 1, 1])).toEqual([334, 333, 333]);
    for (const total of [1, 7, 99, 100_001]) for (const w of [[1, 2, 4], [5, 5], [3, 0, 8, 1]]) expect(sum(splitByWeight(total, w))).toBe(total);
  });
  it("gives nothing to a line without weight, and nothing at all without any weight", () => {
    expect(splitByWeight(500, [0, 10])).toEqual([0, 500]);
    expect(splitByWeight(500, [0, 0])).toEqual([0, 0]);
  });
});
