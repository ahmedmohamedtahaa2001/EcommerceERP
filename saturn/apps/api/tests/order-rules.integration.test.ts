import { randomUUID } from "node:crypto";

import { orderActions } from "@saturn/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ReconcilerService } from "../src/contexts/finance/reconciliation/reconciler-service";
import { planLineEdit } from "../src/contexts/integration/integrations/shopify/order-edits";
import { DuplicateDetectionService } from "../src/contexts/sales/orders/duplicate-detection-service";
import { OrderEditService } from "../src/contexts/sales/orders/edit-service";
import { orderWorld, type OrderWorld } from "./helpers/order-world";

describe("what may be done to an order, and why not", () => {
  const facts = { mayWrite: true, cancelWaiting: false, hasShipment: false };
  const of = (list: ReturnType<typeof orderActions>, action: string, to?: string) => list.find((a) => a.action === action && (to === undefined || a.to === to));

  it("names the reason instead of only leaving a button out", () => {
    expect(of(orderActions("allocated", facts), "move", "label_created")).toMatchObject({ allowed: false, reason: "shipment_required" });
    expect(of(orderActions("allocated", { ...facts, hasShipment: true }), "move", "label_created")).toMatchObject({ allowed: true });
    expect(of(orderActions("label_created", facts), "cancel")).toMatchObject({ allowed: false, reason: "status" });
    expect(of(orderActions("confirmed", facts), "edit_items")).toMatchObject({ allowed: false, reason: "status" });
    expect(of(orderActions("pending", { ...facts, cancelWaiting: true }), "validate")).toMatchObject({ allowed: false, reason: "cancel_waiting" });
    expect(orderActions("pending", { ...facts, mayWrite: false }).every((a) => !a.allowed && a.reason === "permission")).toBe(true);
  });
});

describe("sending changed items to the store", () => {
  const line = (id: string, sku: string, quantity: number) => ({ id, sku, quantity });
  it("leaves the same item on two lines as it is, and moves only the difference", () => {
    const shop = [line("a", "TEE", 1), line("b", "TEE", 2)];
    const plan = (n: number) => planLineEdit(shop, new Map([["TEE", n]]), new Map()).setQuantity;
    expect(plan(3)).toEqual([]);
    expect(plan(4)).toEqual([{ lineItemId: "a", quantity: 2 }]);
    expect(plan(2)).toEqual([{ lineItemId: "b", quantity: 1 }]);
    expect(plan(1)).toEqual([{ lineItemId: "b", quantity: 0 }]);
    expect(planLineEdit(shop, new Map(), new Map()).setQuantity.every((c) => c.quantity === 0)).toBe(true);
  });
});

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("rules of an order", () => {
  let w: OrderWorld;
  beforeAll(async () => { w = await orderWorld("00000000-0000-4000-8000-00000000c002"); });
  afterAll(() => w.close());
  const lines = async (id: string) =>
    (await w.client.query<{ sku: string; quantity: number; unit_price_minor: number }>("select sku, quantity, unit_price_minor from order_lines where order_id = $1 order by unit_price_minor", [id])).rows;

  it("refuses a move decided on an old screen", async () => {
    await w.product("STALE-1");
    const id = await w.order("STALE-1");
    await w.lifecycle.transition(w.orgId, id, "on_hold", null);
    await expect(w.lifecycle.transition(w.orgId, id, "cancelled", null, undefined, { expectedFrom: "pending" })).rejects.toMatchObject({ statusCode: 409 });
    expect(await w.status(id)).toBe("on_hold");
  });

  it("keeps both prices of an item sold on two lines, and refuses to guess one", async () => {
    await w.product("TWICE");
    await w.product("OTHER");
    const id = await w.order("TWICE");
    await w.client.query("insert into order_lines (organization_id, order_id, variant_id, sku, quantity, unit_price_minor, currency) select organization_id, order_id, variant_id, sku, 1, 700, currency from order_lines where order_id = $1", [id]);
    const edits = new OrderEditService(w.pool);
    await edits.editLines(w.orgId, id, { lines: [{ sku: "TWICE", quantity: 3 }, { sku: "OTHER", quantity: 1 }] });
    expect(await lines(id)).toEqual([
      { sku: "TWICE", quantity: 1, unit_price_minor: 700 },
      expect.objectContaining({ unit_price_minor: 1000 }), expect.objectContaining({ unit_price_minor: 1000 }),
    ]);
    await expect(edits.editLines(w.orgId, id, { lines: [{ sku: "TWICE", quantity: 2 }] })).rejects.toMatchObject({ code: "item-at-two-prices" });
    expect(await lines(id)).toHaveLength(3);
  });

  it("does not cancel a duplicate that was sent out meanwhile", async () => {
    await w.product("DUP-1");
    const [first, second] = [await w.order("DUP-1"), await w.order("DUP-1")];
    const problem = await w.validationDeps.exceptions.create(w.orgId, second, "DUPLICATE_SUSPECTED", new Date(), { matchedOrderId: first });
    await w.client.query("update orders set status = 'shipped' where id = $1", [second]);
    const review = new DuplicateDetectionService(w.store, w.validationDeps.exceptions, { now: () => new Date() }, w.reservations);
    await expect(review.review(w.orgId, problem.id, "merge", null)).rejects.toMatchObject({ statusCode: 409 });
    expect(await w.status(second)).toBe("shipped");
  });

  it("reports an order the store has and SATURN has not, and never makes one up", async () => {
    await w.product("REC-1");
    const id = await w.order("REC-1");
    await w.client.query("update orders set external_order_id = 'EXT-1' where id = $1", [id]);
    const count = async () => (await w.client.query("select 1 from orders where organization_id = $1", [w.orgId])).rowCount;
    const before = await count();
    expect(await new ReconcilerService({ pool: w.pool }).reconcileOrders(w.orgId, [
      { externalOrderId: "EXT-1", status: "delivered" }, { externalOrderId: `EXT-${randomUUID()}`, orderNumber: "#9", status: "pending" },
    ])).toMatchObject({ missing: [{ orderNumber: "#9" }], conflicts: [{ externalOrderId: "EXT-1", internal: "pending", source: "delivered" }], unchanged: 0 });
    expect(await count()).toBe(before);
  });
});
