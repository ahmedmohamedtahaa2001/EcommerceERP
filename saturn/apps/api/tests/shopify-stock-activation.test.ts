import { describe, expect, it } from "vitest";
import { isNotStockedAtLocation } from "../src/contexts/integration/integrations/shopify/pending-writes";

describe("isNotStockedAtLocation", () => {
  it("knows Shopify's not-stocked refusal by code or message", () => {
    expect(isNotStockedAtLocation({ code: "ITEM_NOT_STOCKED_AT_LOCATION", message: "x" })).toBe(true);
    expect(isNotStockedAtLocation({ message: "The specified inventory item is not stocked at the location." })).toBe(true);
  });

  it("leaves every other refusal alone", () => {
    expect(isNotStockedAtLocation(undefined)).toBe(false);
    expect(isNotStockedAtLocation({ code: "INVALID_QUANTITY", message: "Quantity is too large" })).toBe(false);
  });
});
