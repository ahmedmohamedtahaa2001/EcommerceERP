import { describe, expect, it } from "vitest";

import { dayEnd, dayStart, toMinor, toWhole } from "./filters";

describe("list filter helpers", () => {
  it("turns days into an inclusive window", () => {
    const start = dayStart("2026-12-01")!;
    const end = dayEnd("2026-12-01")!;
    expect(new Date(end).getTime() - new Date(start).getTime()).toBe(24 * 60 * 60 * 1000);
    expect(dayStart("bad")).toBeUndefined();
    expect(dayEnd("")).toBeUndefined();
  });

  it("reads money and counts", () => {
    expect(toMinor("1,250.5")).toBe(125050);
    expect(toMinor("")).toBeUndefined();
    expect(toMinor("-3")).toBeUndefined();
    expect(toWhole("3")).toBe(3);
    expect(toWhole("2.5")).toBeUndefined();
  });
});
