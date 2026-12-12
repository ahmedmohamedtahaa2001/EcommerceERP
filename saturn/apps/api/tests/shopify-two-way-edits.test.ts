import { describe, expect, it } from "vitest";

import { planLineEdit, shopifyProvince } from "../src/contexts/integration/integrations/shopify/order-edits";
import { parseAddressEdit, parseLinesEdit } from "../src/contexts/sales/orders/edit-service";

describe("planLineEdit", () => {
  const variants = new Map([
    ["8031-82-2", "gid://shopify/ProductVariant/2"],
    ["TEE", "gid://shopify/ProductVariant/9"],
  ]);

  it("swaps a size: the old line goes to 0, the new SKU is added", () => {
    const plan = planLineEdit(
      [{ id: "L1", sku: "8031-82-1", quantity: 1 }],
      new Map([["8031-82-2", 1]]),
      variants,
    );
    expect(plan).toEqual({
      setQuantity: [{ lineItemId: "L1", quantity: 0 }],
      add: [{ variantId: "gid://shopify/ProductVariant/2", quantity: 1 }],
      missing: [],
    });
  });

  it("changes only quantities that differ and skips lines already removed", () => {
    const plan = planLineEdit(
      [
        { id: "L1", sku: "TEE", quantity: 1 },
        { id: "L2", sku: "8031-82-2", quantity: 2 },
        { id: "L3", sku: "OLD", quantity: 0 },
      ],
      new Map([
        ["TEE", 3],
        ["8031-82-2", 2],
      ]),
      variants,
    );
    expect(plan.setQuantity).toEqual([{ lineItemId: "L1", quantity: 3 }]);
    expect(plan.add).toEqual([]);
  });

  it("reports a SKU that has no Shopify variant instead of guessing", () => {
    const plan = planLineEdit([], new Map([["LOCAL-ONLY", 1]]), variants);
    expect(plan.missing).toEqual(["LOCAL-ONLY"]);
  });
});

describe("shopifyProvince", () => {
  it("uses the English governorate name when SATURN knows it, else the text as typed", () => {
    expect(shopifyProvince("CAI", "القاهرة")).toBe("Cairo");
    expect(shopifyProvince(null, "Somewhere")).toBe("Somewhere");
  });
});

describe("order edit bodies", () => {
  it("needs a street and a governorate", () => {
    expect(() => parseAddressEdit({ governorate: "Cairo" })).toThrow(/line1/);
    expect(() => parseAddressEdit({ line1: "12 St" })).toThrow(/governorate/);
    expect(parseAddressEdit({ line1: " 12 St ", governorate: "Cairo", city: "" })).toEqual({
      line1: "12 St",
      line2: null,
      city: null,
      governorate: "Cairo",
    });
  });

  it("merges repeated SKUs and refuses bad quantities", () => {
    expect(parseLinesEdit({ lines: [{ sku: "A", quantity: 1 }, { sku: "A", quantity: 2 }] })).toEqual({
      lines: [{ sku: "A", quantity: 3 }],
    });
    expect(() => parseLinesEdit({ lines: [] })).toThrow();
    expect(() => parseLinesEdit({ lines: [{ sku: "A", quantity: 0 }] })).toThrow();
    expect(() => parseLinesEdit({ lines: [{ sku: "A", quantity: 1.5 }] })).toThrow();
  });
});
