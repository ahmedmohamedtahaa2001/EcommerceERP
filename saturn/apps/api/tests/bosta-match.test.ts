import { describe, expect, it } from "vitest";

import { decideMatch } from "../src/contexts/integration/integrations/bosta/match";
import { BostaClient } from "../src/contexts/integration/integrations/bosta/client";

const now = new Date("2026-12-29T12:00:00Z");
const order = (id: string, status = "confirmed", days = 2) => ({ id, status, createdAt: new Date(now.getTime() - days * 86_400_000) });
const none = { byTracking: [], byReference: [], byPhone: [] };

describe("which order a Bosta parcel belongs to", () => {
  it("Shopify's number first, then the reference, then phone with the exact amount", () => {
    expect(decideMatch({ ...none, byTracking: [order("a")] }, now)).toEqual({ kind: "match", orderId: "a", method: "shopify_tracking" });
    expect(decideMatch({ ...none, byTracking: [order("a")], byReference: [order("a")] }, now)).toMatchObject({ kind: "match", method: "shopify_tracking" });
    expect(decideMatch({ ...none, byReference: [order("a")] }, now)).toMatchObject({ kind: "match", method: "reference" });
    expect(decideMatch({ ...none, byPhone: [{ ...order("a"), sameAmount: true }, { ...order("b"), sameAmount: false }] }, now))
      .toEqual({ kind: "match", orderId: "a", method: "phone_and_amount" });
    expect(decideMatch(none, now)).toEqual({ kind: "none" });
  });

  it("never guesses: several orders, clues that disagree, another amount, a cancelled order", () => {
    expect(decideMatch({ ...none, byTracking: [order("a"), order("b")] }, now)).toEqual({ kind: "conflict", orderIds: ["a", "b"], reason: "several_orders" });
    expect(decideMatch({ ...none, byTracking: [order("a")], byReference: [order("b")] }, now)).toMatchObject({ kind: "conflict", reason: "several_orders" });
    expect(decideMatch({ ...none, byPhone: [{ ...order("a"), sameAmount: false }] }, now)).toMatchObject({ kind: "conflict", reason: "amount_differs" });
    expect(decideMatch({ ...none, byPhone: [{ ...order("a"), sameAmount: true }, { ...order("b"), sameAmount: true }] }, now)).toMatchObject({ kind: "conflict" });
    expect(decideMatch({ ...none, byReference: [order("a", "cancelled")] }, now)).toMatchObject({ kind: "conflict", reason: "order_cancelled" });
  });

  it("an old order still marked as sent waits for a person", () => {
    expect(decideMatch({ ...none, byTracking: [order("a", "shipped", 500)] }, now)).toEqual({ kind: "historical", orderId: "a" });
    expect(decideMatch({ ...none, byTracking: [order("a", "shipped", 5)] }, now)).toMatchObject({ kind: "match" });
  });

  it.each(["pending", "on_hold", "validated", "confirmed", "allocated", "label_created", "out_for_delivery"])("an old %s order waits too", (status) => {
    expect(decideMatch({ ...none, byReference: [order("a", status, 61)] }, now)).toEqual({ kind: "historical", orderId: "a" });
  });

  it("an old order that already has its result can be linked", () => {
    expect(decideMatch({ ...none, byReference: [order("a", "delivered", 200)] }, now)).toMatchObject({ kind: "match" });
  });
});

describe("Bosta's list answer", () => {
  it("an answer without the list is an error, not 'no deliveries'", async () => {
    const client = new BostaClient("k", "https://bosta.test", (async () => new Response(JSON.stringify({ success: true, data: {} }), { status: 200 })) as typeof fetch);
    await expect(client.searchDeliveries(1)).rejects.toMatchObject({ code: "bosta-unavailable" });
  });
});
