import { describe, expect, it } from "vitest";

import {
  DEFAULT_RETURN_POLICY,
  isStandardReturnReason,
  resolveReturnPolicy,
} from "../src/contexts/fulfillment/returns/service";

describe("Return policy (MR-02)", () => {
  it("uses the 14-day window and no final-sale SKUs when nothing is stored", () => {
    expect(resolveReturnPolicy({})).toEqual(DEFAULT_RETURN_POLICY);
  });

  it("uses a stored window and final-sale list", () => {
    expect(
      resolveReturnPolicy({ windowDays: 30, finalSaleSkus: ["SALE-1"] }),
    ).toEqual({ windowDays: 30, finalSaleSkus: ["SALE-1"] });
  });

  it("falls back to defaults for an invalid stored value", () => {
    expect(
      resolveReturnPolicy({ windowDays: -5, finalSaleSkus: "SALE-1" as never }),
    ).toEqual(DEFAULT_RETURN_POLICY);
    expect(resolveReturnPolicy({ windowDays: Number.NaN }).windowDays).toBe(14);
  });

  it("allows a zero-day window (returns closed)", () => {
    expect(resolveReturnPolicy({ windowDays: 0 }).windowDays).toBe(0);
  });
});

describe("Return reasons (MR-04)", () => {
  it("accepts the seven standard reasons", () => {
    for (const reason of [
      "too_small",
      "too_large",
      "color_mismatch",
      "quality",
      "changed_mind",
      "damaged",
      "late_delivery",
    ]) {
      expect(isStandardReturnReason(reason)).toBe(true);
    }
  });

  it("rejects free text and the old FINAL_SALE code", () => {
    expect(isStandardReturnReason("FINAL_SALE")).toBe(false);
    expect(isStandardReturnReason("it does not fit")).toBe(false);
    expect(isStandardReturnReason("")).toBe(false);
  });
});
