import { describe, expect, it } from "vitest";

import {
  mergePrice,
  mergeVariantPrices,
  minorToPriceString,
  priceStringToMinor,
} from "../src/contexts/integration/integrations/shopify/price-merge";

describe("priceStringToMinor (Shopify price → minor units)", () => {
  it("reads whole, decimal and one-decimal prices exactly", () => {
    expect(priceStringToMinor("200")).toBe(20000);
    expect(priceStringToMinor("200.00")).toBe(20000);
    expect(priceStringToMinor("199.99")).toBe(19999);
    expect(priceStringToMinor("0.5")).toBe(50);
    expect(priceStringToMinor("1650.0")).toBe(165000);
  });

  it("has no floating-point drift (19.99 * 100 = 1998.9999… in floats)", () => {
    expect(priceStringToMinor("19.99")).toBe(1999);
    expect(priceStringToMinor("1.005")).toBe(101);
    expect(priceStringToMinor("4.35")).toBe(435);
  });

  it("an unknown price is null, never 0", () => {
    expect(priceStringToMinor(null)).toBeNull();
    expect(priceStringToMinor(undefined)).toBeNull();
    expect(priceStringToMinor("")).toBeNull();
    expect(priceStringToMinor("abc")).toBeNull();
    expect(priceStringToMinor("0.00")).toBe(0); // a real zero stays zero
  });

  it("round-trips through minorToPriceString", () => {
    for (const minor of [0, 1, 50, 1999, 20000, 165000, 123456789]) {
      expect(priceStringToMinor(minorToPriceString(minor))).toBe(minor);
    }
    expect(minorToPriceString(19999)).toBe("199.99");
    expect(minorToPriceString(5)).toBe("0.05");
  });
});

describe("mergePrice (SATURN vs Shopify, against the last agreed price)", () => {
  it("only Shopify changed the price: Shopify's price is kept", () => {
    expect(mergePrice(20000, 20000, 25000)).toBe(25000);
  });
  it("only SATURN changed the price: the person's edit is sent", () => {
    expect(mergePrice(18000, 20000, 20000)).toBe(18000);
  });
  it("both changed it: the person's SATURN edit wins (it is what they asked to send)", () => {
    expect(mergePrice(18000, 20000, 25000)).toBe(18000);
  });
  it("nobody changed it", () => {
    expect(mergePrice(20000, 20000, 20000)).toBe(20000);
  });
  it("unknown baseline (older links): SATURN's value is kept, as before", () => {
    expect(mergePrice(20000, undefined, 25000)).toBe(20000);
  });
  it("compare-at price added or removed in Shopify", () => {
    expect(mergePrice(null, null, 30000)).toBe(30000);
    expect(mergePrice(30000, 30000, null)).toBeNull();
  });
});

describe("mergeVariantPrices", () => {
  it("merges price and compare-at independently", () => {
    // Person changed the compare-at in SATURN; Shopify changed the price.
    expect(
      mergeVariantPrices(
        { priceMinor: 20000, compareAtPriceMinor: 26000 },
        { priceMinor: 20000, compareAtPriceMinor: 25000 },
        { priceMinor: 21000, compareAtPriceMinor: 25000 },
      ),
    ).toEqual({ priceMinor: 21000, compareAtPriceMinor: 26000 });
  });
  it("returns null when SATURN already holds the merged values", () => {
    expect(
      mergeVariantPrices(
        { priceMinor: 18000, compareAtPriceMinor: null },
        { priceMinor: 20000, compareAtPriceMinor: null },
        { priceMinor: 20000, compareAtPriceMinor: null },
      ),
    ).toBeNull();
  });
});
