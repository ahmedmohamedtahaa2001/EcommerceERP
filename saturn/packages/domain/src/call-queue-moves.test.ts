import { describe, expect, it } from "vitest";
import { DEFAULT_QUEUE_RULES, followUpAfter, planMoves, queueRulesProblem } from "./call-queue";

const people = (...loads: number[]) => loads.map((load, i) => ({ userId: `p${i}`, load }));
const names = (n: number) => Array.from({ length: n }, (_, i) => `c${i}`);

describe("moving customers", () => {
  it("gives each to whoever has the least", () => {
    const moves = planMoves(names(5), 5, people(3, 0), { kind: "all" });
    expect(moves.map((m) => m.to)).toEqual(["p1", "p1", "p1", "p0", "p1"]);
    expect(moves.map((m) => m.customer)).toEqual(names(5));
  });
  it("moves no more than the number asked", () => {
    expect(planMoves(names(5), 5, people(0), { kind: "count", count: 2 })).toHaveLength(2);
    expect(planMoves(names(2), 2, people(0), { kind: "count", count: 9 })).toHaveLength(2);
  });
  it("evens out and never swaps who has more", () => {
    for (const [giver, ...loads] of [[10, 0], [7, 0, 0], [5, 4], [5, 5], [3, 9], [9, 1, 6]] as const) {
      const moves = planMoves(names(giver), giver, people(...loads), { kind: "balance" });
      const after = loads.map((l, i) => l + moves.filter((m) => m.to === `p${i}`).length);
      if (moves.length > 0) expect(giver - moves.length).toBeGreaterThanOrEqual(Math.min(...after));
      expect(giver - moves.length - Math.min(...after)).toBeLessThan(2);
    }
  });
  it("does nothing without receivers", () => expect(planMoves(names(3), 3, [], { kind: "all" })).toEqual([]));
});

describe("queue rules", () => {
  it("accepts the default and the edges, refuses the rest", () => {
    for (const good of [DEFAULT_QUEUE_RULES, { maxTries: 2, giveBackAfterHours: 1 }, { maxTries: 12, giveBackAfterHours: 72 }]) expect(queueRulesProblem(good)).toBeNull();
    for (const bad of [null, {}, { maxTries: 1, giveBackAfterHours: null }, { maxTries: 13, giveBackAfterHours: null }, { maxTries: 2.5, giveBackAfterHours: null },
      { maxTries: 6, giveBackAfterHours: 0 }, { maxTries: 6, giveBackAfterHours: 73 }, { maxTries: 6 }]) expect(queueRulesProblem(bad)).not.toBeNull();
  });
  it("stops planning calls after the chosen number of tries", () => {
    const now = new Date("2026-12-31T10:00:00Z");
    expect(JSON.stringify(followUpAfter("no_answer", 2, now, null, 3))).toContain("Z");
    expect(JSON.stringify(followUpAfter("no_answer", 3, now, null, 3))).not.toContain("Z");
  });
});
