import type { CreateOrderRequest } from "@saturn/contracts";
import { describe, expect, it } from "vitest";

import { OrderPricingError, priceFromCatalog, priceFromSource } from "../src/contexts/sales/orders/pricing";

const base: Omit<CreateOrderRequest, "lines"> = {
  customer: { phone: "01012345678" },
  address: { line1: "1 St", governorate: "Cairo" },
  payment: { method: "cod" },
};
const catalog = new Map([
  ["TEE", { priceMinor: 2500, currency: "USD" }],
  ["CAP", { priceMinor: 1000, currency: "USD" }],
  ["OLD", { priceMinor: 27500, currency: "EGP" }],
  ["NEW", { priceMinor: null, currency: "USD" }],
]);

function code(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (error) {
    return error instanceof OrderPricingError ? error.code : `not a pricing error: ${String(error)}`;
  }
}

describe("orders made in SATURN are priced from the catalog", () => {
  it("takes the catalog price and currency; the client sends only SKU and quantity", () => {
    const priced = priceFromCatalog({ ...base, lines: [{ sku: "TEE", quantity: 2 }, { sku: "CAP", quantity: 1 }] }, catalog, "USD");
    expect(priced.lines).toEqual([
      { sku: "TEE", quantity: 2, unitPriceMinor: 2500, currency: "USD" },
      { sku: "CAP", quantity: 1, unitPriceMinor: 1000, currency: "USD" },
    ]);
    expect(priced.amounts).toBeUndefined();
  });

  it("accepts a sent price and currency only when they equal the catalog's", () => {
    const ok = { ...base, lines: [{ sku: "TEE", quantity: 1, unitPriceMinor: 2500, currency: "usd" }] };
    expect(priceFromCatalog(ok, catalog, "USD").lines[0]).toMatchObject({ unitPriceMinor: 2500, currency: "USD" });
    expect(code(() => priceFromCatalog({ ...base, lines: [{ sku: "TEE", quantity: 1, unitPriceMinor: 100 }] }, catalog, "USD"))).toBe("price-mismatch");
    expect(code(() => priceFromCatalog({ ...base, lines: [{ sku: "TEE", quantity: 1, currency: "EGP" }] }, catalog, "USD"))).toBe("price-mismatch");
  });

  it("refuses an unpriced product and one priced in another currency than the business's", () => {
    expect(code(() => priceFromCatalog({ ...base, lines: [{ sku: "NEW", quantity: 1 }] }, catalog, "USD"))).toBe("variant-unpriced");
    expect(code(() => priceFromCatalog({ ...base, lines: [{ sku: "OLD", quantity: 1 }] }, catalog, "USD"))).toBe("currency-not-business");
    // The E£275 item never becomes $275, and is never added to a USD total.
    expect(code(() => priceFromCatalog({ ...base, lines: [{ sku: "TEE", quantity: 1 }, { sku: "OLD", quantity: 1 }] }, catalog, "USD"))).toBe("currency-not-business");
  });

  it("computes the totals; only a discount and shipping may be given", () => {
    const priced = priceFromCatalog(
      { ...base, lines: [{ sku: "TEE", quantity: 2 }], amounts: { discountMinor: 500, shippingMinor: 300 } },
      catalog,
      "USD",
    );
    expect(priced.amounts).toEqual({ subtotalMinor: 4500, discountMinor: 500, shippingMinor: 300, taxMinor: 0, totalMinor: 4800 });
    const lines = [{ sku: "TEE", quantity: 2 }];
    expect(code(() => priceFromCatalog({ ...base, lines, amounts: { subtotalMinor: 1 } }, catalog, "USD"))).toBe("amounts-not-allowed");
    expect(code(() => priceFromCatalog({ ...base, lines, amounts: { totalMinor: 1 } }, catalog, "USD"))).toBe("amounts-not-allowed");
    expect(code(() => priceFromCatalog({ ...base, lines, amounts: { taxMinor: 10 } }, catalog, "USD"))).toBe("amounts-not-allowed");
    expect(code(() => priceFromCatalog({ ...base, lines, amounts: { discountMinor: 6000 } }, catalog, "USD"))).toBe("amounts-not-allowed");
    // Sending the totals the server computes is fine.
    expect(
      priceFromCatalog({ ...base, lines, amounts: { subtotalMinor: 5000, totalMinor: 5000, taxMinor: 0 } }, catalog, "USD").amounts?.totalMinor,
    ).toBe(5000);
  });
});

describe("orders sold elsewhere keep their prices, in one currency", () => {
  it("keeps the channel's prices", () => {
    const priced = priceFromSource({ ...base, lines: [{ sku: "TEE", quantity: 1, unitPriceMinor: 1999, currency: "usd" }] });
    expect(priced.lines[0]).toMatchObject({ unitPriceMinor: 1999, currency: "USD" });
  });

  it("refuses lines in two currencies, and a line without a price or currency", () => {
    expect(
      code(() =>
        priceFromSource({
          ...base,
          lines: [
            { sku: "TEE", quantity: 1, unitPriceMinor: 2500, currency: "USD" },
            { sku: "OLD", quantity: 1, unitPriceMinor: 27500, currency: "EGP" },
          ],
        }),
      ),
    ).toBe("mixed-currency");
    expect(code(() => priceFromSource({ ...base, lines: [{ sku: "TEE", quantity: 1, currency: "USD" }] }))).toBe("missing-price");
    expect(code(() => priceFromSource({ ...base, lines: [{ sku: "TEE", quantity: 1, unitPriceMinor: 5 }] }))).toBe("missing-price");
  });
});
