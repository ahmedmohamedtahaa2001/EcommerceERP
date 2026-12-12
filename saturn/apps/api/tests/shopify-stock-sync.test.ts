import { describe, expect, it } from "vitest";

import { availableOf, locationCode } from "../src/contexts/integration/integrations/shopify/stock-sync";

describe("Shopify stock sync helpers", () => {
  it("derives a stable SATURN location code from the Shopify location id", () => {
    expect(locationCode("gid://shopify/Location/86421782746")).toBe("SHOPIFY-86421782746");
  });

  it("uses the available quantity and never goes below zero", () => {
    expect(availableOf([{ name: "available", quantity: 7 }])).toBe(7);
    expect(availableOf([{ name: "available", quantity: -1 }])).toBe(0);
    expect(availableOf([{ name: "on_hand", quantity: 4 }])).toBe(0);
  });
});
