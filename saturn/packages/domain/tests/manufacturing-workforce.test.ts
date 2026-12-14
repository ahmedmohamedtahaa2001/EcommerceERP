import { describe, expect, it } from "vitest";

import { overlapMinutes, shiftAt, skillGaps, splitOutput } from "../src/manufacturing";

describe("team output", () => {
  it("shares whole pieces fairly and adds up", () => {
    expect(splitOutput(20, 3)).toEqual([7, 7, 6]);
    expect(splitOutput(2, 3)).toEqual([1, 1, 0]);
    expect(splitOutput(18, 1)).toEqual([18]);
    expect(splitOutput(10, 0)).toEqual([]);
    for (const [p, n] of [[97, 7], [5, 5], [0, 4]] as const) {
      expect(splitOutput(p, n).reduce((a, b) => a + b, 0)).toBe(p);
    }
  });
});

describe("downtime in a day", () => {
  const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 14, h, m));
  const dayFrom = at(0);
  const dayTo = new Date(Date.UTC(2026, 11, 15, 0, 0));

  it("counts only the part inside the day", () => {
    expect(overlapMinutes(at(9), at(9, 45), dayFrom, dayTo, at(12))).toBe(45);
    expect(overlapMinutes(new Date(Date.UTC(2026, 11, 13, 23, 30)), at(0, 20), dayFrom, dayTo, at(12))).toBe(20);
  });

  it("counts open downtime up to now", () => {
    expect(overlapMinutes(at(10), null, dayFrom, dayTo, at(11, 5))).toBe(65);
  });

  it("is zero outside the day", () => {
    expect(overlapMinutes(new Date(Date.UTC(2026, 11, 13, 9)), new Date(Date.UTC(2026, 11, 13, 10)), dayFrom, dayTo, at(12))).toBe(0);
  });
});

describe("shifts", () => {
  const shifts = [
    { code: "A", startsAt: "06:00", endsAt: "14:00" },
    { code: "B", startsAt: "14:00", endsAt: "22:00" },
    { code: "N", startsAt: "22:00", endsAt: "06:00" },
  ];
  it("finds the running shift, night shift over midnight included", () => {
    expect(shiftAt("06:00", shifts)?.code).toBe("A");
    expect(shiftAt("13:59", shifts)?.code).toBe("A");
    expect(shiftAt("14:00", shifts)?.code).toBe("B");
    expect(shiftAt("23:10", shifts)?.code).toBe("N");
    expect(shiftAt("03:00", shifts)?.code).toBe("N");
  });
  it("is null between shifts", () => {
    expect(shiftAt("23:00", shifts.slice(0, 2))).toBeNull();
  });
});

describe("skills", () => {
  it("names workers without the operation's skill", () => {
    const skills = new Map([["w1", new Set(["sew"])], ["w2", new Set(["cut"])]]);
    expect(skillGaps(["w1", "w2", "w3"], skills, "sew")).toEqual(["w2", "w3"]);
    expect(skillGaps(["w2"], skills, null)).toEqual([]);
  });
});
