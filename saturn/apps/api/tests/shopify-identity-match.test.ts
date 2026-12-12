import { describe, expect, it } from "vitest";

import { mapShopifyOrder } from "../src/contexts/integration/integrations/shopify/inbound";
import { otherLinkState } from "../src/contexts/integration/integrations/shopify/product-sync";

const order = {
  id: 5_550_001,
  name: "#1002",
  created_at: "2026-12-01T10:00:00Z",
  financial_status: "pending",
  phone: "+201001234567",
  shipping_address: { address1: "12 Tahrir St", city: "Cairo", province: "Cairo", phone: "+201001234567" },
  line_items: [{ sku: "8031-82-2", quantity: 1, price: "100.00", title: "Shirt" }],
} as Parameters<typeof mapShopifyOrder>[0];

describe("orders keep Shopify's own number", () => {
  it("passes the Shopify order name as the channel order number", () => {
    expect(mapShopifyOrder(order).channelOrderNumber).toBe("#1002");
  });

  it("leaves it out when Shopify sent no name", () => {
    expect(mapShopifyOrder({ ...order, name: null }).channelOrderNumber).toBeUndefined();
  });
});

describe("otherLinkState (SKU links follow Shopify)", () => {
  const mapped = {
    variants: [
      { shopifyVariantId: "gid://shopify/ProductVariant/1", sku: "A-1" },
      { shopifyVariantId: "gid://shopify/ProductVariant/2", sku: "A-1" },
      { shopifyVariantId: "gid://shopify/ProductVariant/3", sku: "B-2" },
    ],
  } as Parameters<typeof otherLinkState>[0];

  it("flags two Shopify variants sharing a SKU", () => {
    expect(otherLinkState(mapped, "gid://shopify/ProductVariant/1", "A-1")).toBe("duplicate");
  });

  it("waits a sync when SKUs moved between variants", () => {
    expect(otherLinkState(mapped, "gid://shopify/ProductVariant/3", "A-1")).toBe("renamed");
  });

  it("moves the link when the linked Shopify variant was deleted and re-created", () => {
    expect(otherLinkState(mapped, "gid://shopify/ProductVariant/99", "A-1")).toBe("gone");
  });
});
