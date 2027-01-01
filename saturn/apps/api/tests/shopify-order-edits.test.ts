import { describe, expect, it } from "vitest";

import { currentLines, toWebhookPayload } from "../src/contexts/integration/integrations/shopify/order-backfill";
import { mapShopifyOrder, sameLines } from "../src/contexts/integration/integrations/shopify/inbound";

const line = (sku: string, quantity: number, currentQuantity?: number) => ({
  sku,
  title: sku,
  quantity,
  ...(currentQuantity === undefined ? {} : { currentQuantity }),
  originalUnitPriceSet: { shopMoney: { amount: "100.00" } },
});

describe("currentLines", () => {
  it("leaves out lines removed in a Shopify order edit and uses current quantities", () => {
    const lines = currentLines([line("8031-82-1", 1, 0), line("8031-82-2", 2, 1), line("TEE", 1, 1)]);
    expect(lines.map((l) => [l.sku, l.quantity])).toEqual([
      ["8031-82-2", 1],
      ["TEE", 1],
    ]);
  });

  it("keeps the original items when nothing is left (cancelled or fully refunded)", () => {
    const lines = currentLines([line("A", 2, 0), line("B", 1, 0)]);
    expect(lines.map((l) => [l.sku, l.quantity])).toEqual([
      ["A", 2],
      ["B", 1],
    ]);
  });

  it("reads quantity as is when Shopify sends no current quantity", () => {
    expect(currentLines([line("A", 3)]).map((l) => l.quantity)).toEqual([3]);
  });
});

describe("toWebhookPayload", () => {
  it("carries the second address line and the order's current items", () => {
    const address = {
      firstName: "Mona",
      lastName: "Ali",
      address1: "12 Abbas El Akkad",
      address2: "Floor 3",
      city: "Nasr City",
      province: "Cairo",
      phone: "+201001234567",
      zip: null,
      country: "Egypt",
    };
    const payload = toWebhookPayload({
      id: "gid://shopify/Order/42",
      name: "#1042",
      email: null,
      phone: null,
      currencyCode: "EGP",
      displayFinancialStatus: "PENDING",
      customer: null,
      shippingAddress: address,
      billingAddress: null,
      lineItems: { nodes: [line("8031-82-1", 1, 0), line("8031-82-2", 1, 1)] },
    });
    const order = mapShopifyOrder(payload);
    expect(order.address).toMatchObject({ line1: "12 Abbas El Akkad", line2: "Floor 3", city: "Nasr City", governorate: "Cairo" });
    expect(order.lines.map((l) => [l.sku, l.quantity])).toEqual([["8031-82-2", 1]]);
  });
});

describe("sameLines", () => {
  it("ignores line order", () => {
    expect(
      sameLines(
        [
          { sku: "A", quantity: 1, unitPriceMinor: 100 },
          { sku: "B", quantity: 2, unitPriceMinor: 50 },
        ],
        [
          { sku: "B", quantity: 2, unitPriceMinor: 50 },
          { sku: "A", quantity: 1, unitPriceMinor: 100 },
        ],
      ),
    ).toBe(true);
  });

  it("counts an item split over two lines together, unless the prices differ", () => {
    const line = (quantity: number, unitPriceMinor = 100) => ({ sku: "A", quantity, unitPriceMinor });
    expect(sameLines([line(2), line(1)], [line(3)])).toBe(true);
    expect(sameLines([line(2), line(1, 90)], [line(3)])).toBe(false);
  });

  it("sees a swapped size, a changed quantity and a removed item", () => {
    const base = [{ sku: "8031-82-1", quantity: 1, unitPriceMinor: 100 }];
    expect(sameLines(base, [{ sku: "8031-82-2", quantity: 1, unitPriceMinor: 100 }])).toBe(false);
    expect(sameLines(base, [{ sku: "8031-82-1", quantity: 2, unitPriceMinor: 100 }])).toBe(false);
    expect(sameLines([...base, { sku: "X", quantity: 1, unitPriceMinor: 5 }], base)).toBe(false);
  });
});
