import { describe, expect, it } from "vitest";

import {
  pullDecision,
  pushTarget,
  shopifySideStatus,
  type ShopifyOrderState,
} from "../src/contexts/integration/integrations/shopify/order-sync";
import { mergeStock, onHandOf } from "../src/contexts/integration/integrations/shopify/stock-sync";

describe("three-way stock merge", () => {
  it("first sync: Shopify's number wins", () => {
    expect(mergeStock(10, 0, null)).toEqual({ merged: 10, adjustSaturn: 10, setShopify: null, agreed: 10 });
  });

  it("only Shopify changed (a sale): SATURN follows", () => {
    expect(mergeStock(8, 10, 10)).toEqual({ merged: 8, adjustSaturn: -2, setShopify: null, agreed: 8 });
  });

  it("only SATURN changed (a recount): Shopify follows", () => {
    expect(mergeStock(10, 13, 10)).toEqual({ merged: 13, adjustSaturn: 0, setShopify: 13, agreed: 13 });
  });

  it("both changed at once: both changes survive", () => {
    // agreed 10; Shopify sold 2 (8); SATURN received 5 (15) → 13 on both sides
    expect(mergeStock(8, 15, 10)).toEqual({ merged: 13, adjustSaturn: -2, setShopify: 13, agreed: 13 });
  });

  it("never goes below zero, and leaves an oversold Shopify item alone at zero", () => {
    expect(mergeStock(0, 0, 5).merged).toBe(0);
    expect(mergeStock(-1, 0, null)).toEqual({ merged: 0, adjustSaturn: 0, setShopify: null, agreed: -1 });
    // stays stable on the next sync (no drift)
    expect(mergeStock(-1, 0, -1)).toEqual({ merged: 0, adjustSaturn: 0, setShopify: null, agreed: -1 });
  });

  it("an oversold item fulfilled in Shopify creates no phantom stock", () => {
    // agreed -1; SATURN fulfils, Shopify goes to -2 and the baseline is lowered to -2
    expect(mergeStock(-2, 0, -2)).toEqual({ merged: 0, adjustSaturn: 0, setShopify: null, agreed: -2 });
  });

  it("a parcel shipped from a SATURN-only warehouse restores Shopify's location", () => {
    // Shopify took the unit from its location (5 → 4, baseline lowered to 4);
    // physically it left SATURN's own warehouse, so Shopify goes back to 5
    expect(mergeStock(4, 5, 4)).toEqual({ merged: 5, adjustSaturn: 0, setShopify: 5, agreed: 5 });
  });

  it("in step: nothing to do", () => {
    expect(mergeStock(7, 7, 7)).toEqual({ merged: 7, adjustSaturn: 0, setShopify: null, agreed: 7 });
  });

  it("reads on-hand, not available", () => {
    expect(onHandOf([{ name: "available", quantity: 3 }, { name: "on_hand", quantity: 5 }])).toBe(5);
  });
});

const state = (o: Partial<ShopifyOrderState>): ShopifyOrderState => ({
  cancelledAt: null,
  displayFulfillmentStatus: "UNFULFILLED",
  fulfillments: [],
  ...o,
});

describe("order status between Shopify and SATURN", () => {
  it("reduces Shopify's order to four states", () => {
    expect(shopifySideStatus(state({}))).toBe("open");
    expect(shopifySideStatus(state({ displayFulfillmentStatus: "FULFILLED" }))).toBe("fulfilled");
    expect(shopifySideStatus(state({ fulfillments: [{ displayStatus: "DELIVERED", trackingInfo: [] }] }))).toBe("delivered");
    // One parcel of two, or items still to send: the customer does not have the whole order.
    const parcel = (displayStatus: string) => ({ displayStatus, trackingInfo: [] });
    expect(shopifySideStatus(state({ displayFulfillmentStatus: "FULFILLED", fulfillments: [parcel("DELIVERED"), parcel("IN_TRANSIT")] }))).toBe("fulfilled");
    expect(shopifySideStatus(state({ displayFulfillmentStatus: "PARTIALLY_FULFILLED", fulfillments: [parcel("DELIVERED")] }))).toBe("open");
    // One came back while another is on its way, or items are still to send: not the order coming back.
    expect(shopifySideStatus(state({ displayFulfillmentStatus: "FULFILLED", fulfillments: [parcel("DELIVERED"), parcel("FAILURE"), parcel("IN_TRANSIT")] }))).toBe("fulfilled");
    expect(shopifySideStatus(state({ displayFulfillmentStatus: "PARTIALLY_FULFILLED", fulfillments: [parcel("DELIVERED"), parcel("NOT_DELIVERED")] }))).toBe("open");
    expect(shopifySideStatus(state({ cancelledAt: "2026-11-29T10:00:00Z", displayFulfillmentStatus: "FULFILLED" }))).toBe("cancelled");
  });

  it("a delivery the carrier failed (Bosta's \"Failed delivery\") is returned to sender", () => {
    const failed = state({ displayFulfillmentStatus: "FULFILLED", fulfillments: [{ displayStatus: "FAILURE", trackingInfo: [] }] });
    expect(shopifySideStatus(failed)).toBe("returned");
    expect(shopifySideStatus(state({ fulfillments: [{ displayStatus: "NOT_DELIVERED", trackingInfo: [] }] }))).toBe("returned");
    // a later successful delivery wins over an earlier failed one
    expect(shopifySideStatus(state({ fulfillments: [
      { displayStatus: "FAILURE", trackingInfo: [] }, { displayStatus: "DELIVERED", trackingInfo: [] },
    ] }))).toBe("delivered");
    expect(pullDecision("pending", "returned")).toEqual({ to: "returned_to_sender", flag: null });
    expect(pullDecision("shipped", "returned")).toEqual({ to: "returned_to_sender", flag: null });
    expect(pullDecision("returned_to_sender", "returned")).toEqual({ to: null, flag: null });
    expect(pullDecision("delivered", "returned")).toEqual({ to: null, flag: null });
    // One failed attempt is not a refusal while the courier still has the parcel.
    expect(pullDecision("out_for_delivery", "returned", true)).toEqual({ to: null, flag: null });
  });

  it("moves SATURN orders forward only", () => {
    expect(pullDecision("pending", "fulfilled")).toEqual({ to: "shipped", flag: null });
    expect(pullDecision("allocated", "cancelled")).toEqual({ to: "cancelled", flag: null });
    expect(pullDecision("shipped", "delivered")).toEqual({ to: "delivered", flag: null });
    expect(pullDecision("delivered", "fulfilled")).toEqual({ to: null, flag: null });
    expect(pullDecision("pending", "open")).toEqual({ to: null, flag: null });
  });

  it("flags a Shopify cancellation that arrives after the parcel left", () => {
    expect(pullDecision("shipped", "cancelled")).toEqual({ to: null, flag: "SHOPIFY_CANCELLED_AFTER_DISPATCH" });
    expect(pullDecision("cancelled", "cancelled")).toEqual({ to: null, flag: null });
  });

  it("knows what to tell Shopify", () => {
    expect(pushTarget("cancelled")).toBe("cancelled");
    expect(pushTarget("shipped")).toBe("fulfilled");
    expect(pushTarget("out_for_delivery")).toBe("fulfilled");
    expect(pushTarget("delivered")).toBe("delivered");
    expect(pushTarget("allocated")).toBeNull();
    expect(pushTarget("closed", true)).toBe("delivered");
    // Refused, then closed: the store must never say it was delivered.
    expect(pushTarget("closed", false)).toBe("fulfilled");
  });

  it("doesn't echo: a fulfilment SATURN sent comes back as no change", () => {
    expect(pullDecision("shipped", pushTarget("shipped")!)).toEqual({ to: null, flag: null });
    expect(pullDecision("cancelled", pushTarget("cancelled")!)).toEqual({ to: null, flag: null });
  });
});

describe("customers between SATURN and Shopify", () => {
  it("decides who wins", async () => {
    const { customerDecision, fingerprint } = await import("../src/contexts/integration/integrations/shopify/customer-sync");
    const a = { fullName: "Mona Ibrahim", email: "mona@x.com", phone: "+201112345678" };
    const b = { ...a, fullName: "Mona I. Ali" };
    expect(customerDecision(a, { ...a, email: "MONA@x.com " }, fingerprint(a))).toBe("none");
    expect(customerDecision(b, a, fingerprint(a))).toBe("take");
    expect(customerDecision(a, b, fingerprint(a))).toBe("send");
    expect(customerDecision(b, { ...a, email: "new@x.com" }, fingerprint(a))).toBe("send");
    expect(customerDecision(b, a, null)).toBe("take");
  });
});
