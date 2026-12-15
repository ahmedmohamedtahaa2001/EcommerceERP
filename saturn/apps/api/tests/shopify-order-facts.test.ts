import { describe, expect, it } from "vitest";

import { orderAmounts } from "../src/contexts/integration/integrations/shopify/inbound";
import { shopifyStatusTime, type ShopifyOrderState } from "../src/contexts/integration/integrations/shopify/order-sync";

describe("orderAmounts", () => {
  const base = {
    id: 1,
    current_subtotal_price: "999.00",
    current_total_discounts: "2997.00",
    current_total_tax: "0.00",
    current_total_price: "1074.00",
    total_shipping_price_set: { shop_money: { amount: "75.00" } },
    subtotal_price: "999.00",
    total_discounts: "2997.00",
    total_tax: "0.00",
    total_price: "1074.00",
  };

  it("takes Shopify's current money for a live order", () => {
    expect(orderAmounts(base)).toEqual({
      subtotalMinor: 99900, discountMinor: 299700, shippingMinor: 7500, taxMinor: 0, totalMinor: 107400,
    });
  });

  it("keeps the original money of a cancelled order whose current total fell to 0", () => {
    const cancelled = {
      ...base,
      cancelled_at: "2026-12-01T10:00:00Z",
      current_subtotal_price: "0.00",
      current_total_discounts: "0.00",
      current_total_price: "0.00",
      total_shipping_price_set: { shop_money: { amount: "0.00" } },
      original_shipping_price: "75.00",
    };
    expect(orderAmounts(cancelled)).toEqual({
      subtotalMinor: 99900, discountMinor: 299700, shippingMinor: 7500, taxMinor: 0, totalMinor: 107400,
    });
  });

  it("does not use the original money for an order that is not cancelled", () => {
    const refunded = { ...base, current_subtotal_price: "0.00", current_total_price: "0.00" };
    expect(orderAmounts(refunded)?.totalMinor).toBe(0);
  });
});

describe("shopifyStatusTime", () => {
  const state = (over: Partial<ShopifyOrderState>): ShopifyOrderState => ({
    cancelledAt: null,
    displayFulfillmentStatus: null,
    fulfillments: [],
    ...over,
  });

  it("uses Shopify's own times for each state", () => {
    expect(shopifyStatusTime(state({ cancelledAt: "2026-11-02T09:00:00Z" }), "cancelled")?.toISOString())
      .toBe("2026-11-02T09:00:00.000Z");
    const f = { displayStatus: "DELIVERED", trackingInfo: [], createdAt: "2026-11-03T10:00:00Z", deliveredAt: "2026-11-05T12:00:00Z" };
    expect(shopifyStatusTime(state({ fulfillments: [f] }), "delivered")?.toISOString()).toBe("2026-11-05T12:00:00.000Z");
    expect(shopifyStatusTime(state({ fulfillments: [f] }), "fulfilled")?.toISOString()).toBe("2026-11-03T10:00:00.000Z");
    const failed = { displayStatus: "FAILURE", trackingInfo: [], createdAt: "2026-11-03T10:00:00Z", updatedAt: "2026-11-06T08:00:00Z" };
    expect(shopifyStatusTime(state({ fulfillments: [failed] }), "returned")?.toISOString()).toBe("2026-11-06T08:00:00.000Z");
  });

  it("is null when Shopify gave no time", () => {
    expect(shopifyStatusTime(state({}), "open")).toBeNull();
    expect(shopifyStatusTime(state({ fulfillments: [{ displayStatus: "FULFILLED", trackingInfo: [] }] }), "fulfilled")).toBeNull();
  });
});
