import { describe, expect, it } from "vitest";

import { CALL_RESULTS as DOMAIN_RESULTS, CANCEL_REASONS as DOMAIN_REASONS, SYSTEM_CANCEL_REASONS } from "../../../../../packages/domain/src/call-queue";
import { CALL_RESULTS, CANCEL_REASONS } from "../../lib/call-queue";
import { atHour, localInput } from "./call-times";
import { dict } from "./i18n";

describe("call times and lists", () => {
  it("writes the viewer's own time, also past midnight and at month ends", () => {
    expect(localInput(new Date(2027, 0, 5, 9, 7))).toBe("2027-01-05T09:07");
    expect(localInput(atHour(1, 11, new Date(2027, 0, 31, 23, 50)))).toBe("2027-02-01T11:00");
  });
  it("offers exactly the results and reasons the server accepts, each with its words", () => {
    expect(CALL_RESULTS).toEqual(DOMAIN_RESULTS);
    expect(CANCEL_REASONS).toEqual(DOMAIN_REASONS);
    for (const words of [dict.ar, dict.en] as Record<string, string>[]) {
      for (const r of CALL_RESULTS) expect(words[`call.result.${r}`], r).toBeTruthy();
      for (const r of [...CANCEL_REASONS, ...SYSTEM_CANCEL_REASONS, "not_recorded"]) expect(words[`call.reason.${r}`], r).toBeTruthy();
    }
  });
});
