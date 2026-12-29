import { describe, expect, it } from "vitest";

import { callbackProblem, followUpAfter, MAX_UNANSWERED_CALLS, nextCallingTime, withinCallingHours } from "@saturn/domain";

// Cairo is UTC+2 in winter and UTC+3 in summer.
const at = (iso: string) => new Date(iso);

describe("call queue rules", () => {
  it("calls only between 10:00 and 21:00 in Cairo, summer and winter", () => {
    expect(withinCallingHours(at("2027-01-10T08:00:00Z"))).toBe(true); // 10:00
    expect(withinCallingHours(at("2027-01-10T07:59:00Z"))).toBe(false);
    expect(withinCallingHours(at("2027-01-10T19:00:00Z"))).toBe(false); // 21:00
    expect(withinCallingHours(at("2027-07-10T07:00:00Z"))).toBe(true); // 10:00, summer time
    expect(nextCallingTime(at("2027-01-10T19:12:34Z")).toISOString()).toBe("2027-01-11T08:00:00.000Z");
    expect(nextCallingTime(at("2027-01-10T01:05:00Z")).toISOString()).toBe("2027-01-10T08:00:00.000Z");
    expect(nextCallingTime(at("2027-01-10T12:00:00Z")).toISOString()).toBe("2027-01-10T12:00:00.000Z");
  });

  it("plans the next call by what happened", () => {
    const now = at("2027-01-10T09:00:00Z");
    expect(followUpAfter("busy", 1, now, null)).toEqual({ kind: "call", at: at("2027-01-10T09:30:00Z") });
    expect(followUpAfter("no_answer", 1, now, null)).toEqual({ kind: "call", at: at("2027-01-10T12:00:00Z") });
    // Late in the day: tomorrow morning, not at night.
    expect(followUpAfter("no_answer", 1, at("2027-01-10T18:00:00Z"), null)).toEqual({ kind: "call", at: at("2027-01-11T08:00:00Z") });
    // The time a customer chose is kept, also outside calling hours.
    expect(followUpAfter("call_back", 0, now, at("2027-01-10T20:00:00Z"))).toEqual({ kind: "call", at: at("2027-01-10T20:00:00Z") });
    for (const r of ["wrong_number", "changed"] as const) expect(followUpAfter(r, 0, now, null)).toEqual({ kind: "decide" });
    for (const r of ["confirmed", "cancelled"] as const) expect(followUpAfter(r, 0, now, null)).toEqual({ kind: "none" });
    expect(followUpAfter("no_answer", MAX_UNANSWERED_CALLS, now, null)).toEqual({ kind: "decide" });
  });

  it("refuses callback times that can't be kept", () => {
    const now = at("2027-01-10T09:00:00Z");
    expect(callbackProblem(null, now)).not.toBeNull();
    expect(callbackProblem(at("nonsense"), now)).not.toBeNull();
    expect(callbackProblem(at("2027-01-10T08:00:00Z"), now)).not.toBeNull();
    expect(callbackProblem(at("2027-02-10T08:00:00Z"), now)).not.toBeNull();
    expect(callbackProblem(at("2027-01-10T10:00:00Z"), now)).toBeNull();
  });
});
