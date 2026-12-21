import { describe, expect, it } from "vitest";

import {
  COMMON_CURRENCIES,
  hasHundredths,
  isCurrencyCode,
  normalizeBusinessCurrency,
  normalizeCurrency,
  sharedCurrency,
} from "../src/currency";

describe("currency codes", () => {
  it("accepts ISO codes and rejects anything else", () => {
    expect(isCurrencyCode("EGP")).toBe(true);
    expect(isCurrencyCode("KWD")).toBe(true);
    expect(isCurrencyCode("egp")).toBe(false);
    expect(isCurrencyCode("XYZ1")).toBe(false);
    expect(isCurrencyCode("ZZQ")).toBe(false);
    expect(isCurrencyCode(42)).toBe(false);
  });

  it("normalizes case and spaces", () => {
    expect(normalizeCurrency(" usd ")).toBe("USD");
    expect(normalizeCurrency("dollars")).toBeNull();
  });

  it("allows only two-decimal currencies for a business", () => {
    expect(hasHundredths("EGP")).toBe(true);
    expect(hasHundredths("KWD")).toBe(false);
    expect(hasHundredths("JPY")).toBe(false);
    expect(normalizeBusinessCurrency("usd")).toBe("USD");
    expect(normalizeBusinessCurrency("KWD")).toBeNull();
    for (const code of COMMON_CURRENCIES) expect(normalizeBusinessCurrency(code)).toBe(code);
  });

  it("finds the one shared currency or reports the clash", () => {
    expect(sharedCurrency([])).toEqual({ ok: true, currency: null });
    expect(sharedCurrency(["USD", "USD"])).toEqual({ ok: true, currency: "USD" });
    expect(sharedCurrency(["USD", "EGP", "USD"])).toEqual({ ok: false, currencies: ["EGP", "USD"] });
  });
});
