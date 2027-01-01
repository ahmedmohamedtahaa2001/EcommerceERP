import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PgOrderRelatedStore } from "../src/contexts/sales/orders/related-store";
import { latinDigits, orderWindowSql } from "../src/contexts/sales/orders/window";
import { toPage } from "../src/contexts/platform/platform/list-contract";
import { runWithUser } from "../src/infrastructure/supabase/request-context";
import { addTestMember, removeTestMembers } from "./helpers/act-as";
import { orderWorld, type OrderWorld } from "./helpers/order-world";

it("finds orders by digits typed on an Arabic keyboard", () => {
  expect(latinDigits("٠١٠ ۱۲۳ #5")).toBe("010 123 #5");
  const params: unknown[] = [];
  orderWindowSql({ q: "٠١٠٠٠" }, params);
  expect(params).toContain("%01000%");
});

it("starts the next page with the next row, also within one second", () => {
  const at = (ms: number) => ({ id: String(ms), createdAt: new Date(ms) });
  const { nextCursor } = toPage([at(1_900), at(1_500), at(1_100)], 2);
  expect(JSON.parse(Buffer.from(nextCursor!, "base64url").toString())).toEqual({ createdAt: new Date(1_500).toISOString(), id: "1500" });
});

/** What the order page shows besides the order itself. */
describe.skipIf(process.env.RUN_DB_TESTS !== "1")("the order page's facts", () => {
  let w: OrderWorld;
  let related: PgOrderRelatedStore;
  const all = { refunds: true, customers: true };
  beforeAll(async () => {
    w = await orderWorld("00000000-0000-4000-8000-00000000c004");
    related = new PgOrderRelatedStore(w.pool);
  });
  afterAll(async () => { await removeTestMembers(w.client); await w.close(); });

  it("names the product of each line, and says when a store item is not matched", async () => {
    const variant = await w.product("SHOW-1");
    await w.client.query("update variants set attributes = '{\"Size\": \"M\", \"Colour\": \"Blue\"}', images = '[\"https://invented.test/a.jpg\"]' where id = $1", [variant]);
    const id = await w.order("SHOW-1");
    expect((await w.store.getById(w.orgId, id))!.lines[0]!.product).toMatchObject({ nameEn: "SHOW-1", options: "Blue / M", imageUrl: "https://invented.test/a.jpg", unknown: false });
    await w.client.query("update products set tags = '[\"shopify-order-only\"]' where id = (select product_id from variants where id = $1)", [variant]);
    expect((await w.store.getById(w.orgId, id))!.lines[0]!.product!.unknown).toBe(true);
  });

  it("gathers problems, returns, calls, tickets and the buyer's other orders, and no other business's", async () => {
    await w.product("REL-1");
    const customer = { phone: "01077777777" };
    const id = await w.order("REL-1", { customer });
    const earlier = await w.order("REL-1", { customer });
    const q = (sql: string, params: unknown[] = []) => w.client.query<{ id: string }>(sql, [w.orgId, id, ...params]);
    await q("insert into exceptions (organization_id, order_id, reason_code, status, due_at) values ($1, $2, 'PRODUCT_NOT_ACTIVE', 'open', now()), ($1, $2, 'INVALID_PHONE', 'resolved', now())");
    const ret = (await q("insert into returns (organization_id, order_id, status, reason_code) values ($1, $2, 'inspected', 'WRONG_SIZE') returning id")).rows[0]!.id;
    const line = (await q("select id from order_lines where organization_id = $1 and order_id = $2")).rows[0]!.id;
    await w.client.query("insert into return_lines (organization_id, return_id, order_line_id, quantity, amount_minor, currency) values ($1, $2, $3, 2, 1000, 'EGP')", [w.orgId, ret, line]);
    await w.client.query(
      `insert into return_inspections (organization_id, return_id, order_line_id, outcome, quantity, after_repair, location_id, cause)
       values ($1, $2, $3, 'needs_repair', 1, false, null, null), ($1, $2, $3, 'sellable', 1, true, $4, null), ($1, $2, $3, 'damaged', 1, false, null, 'courier')`, [w.orgId, ret, line, w.locationId]);
    await q("insert into refunds (organization_id, order_id, return_id, amount_minor, currency, status) values ($1, $2, $3, 1000, 'EGP', 'pending')", [ret]);
    await q("insert into cod_tasks (organization_id, order_id, status, attempts, last_result, due_at) values ($1, $2, 'needs_agent', 2, 'no_answer', now())");
    await q("insert into tickets (organization_id, order_id, type, priority, status, subject, sla_due_at) values ($1, $2, 'other', 'normal', 'open', 'Where is it?', now())");

    const owner = await addTestMember(w.client, w.orgId, "owner");
    const seen = await runWithUser(owner, () => related.read(w.orgId, id, all));
    expect(seen.problems.map((p) => p.reasonCode)).toEqual(["PRODUCT_NOT_ACTIVE"]);
    // One piece came good after repair, one is damaged: neither is counted twice.
    expect(seen.returns).toMatchObject([{ status: "inspected", units: 2, sellable: 1, notSellable: 1 }]);
    expect(seen.refunds).toMatchObject([{ status: "pending", amountMinor: 1000 }]);
    expect(seen.call).toMatchObject({ status: "needs_agent", attempts: 2, lastResult: "no_answer" });
    expect(seen.tickets).toMatchObject([{ subject: "Where is it?" }]);
    expect(seen.otherOrders).toMatchObject({ total: 1, latest: [{ id: earlier }] });

    // Not allowed is said as such, not shown as "none".
    expect(await runWithUser(owner, () => related.read(w.orgId, id, { refunds: false, customers: false }))).toMatchObject({ refunds: null, tickets: null, otherOrders: null });

    const other = await orderWorld("00000000-0000-4000-8000-00000000c005");
    try {
      const stranger = await addTestMember(w.client, other.orgId, "owner");
      for (const org of [w.orgId, other.orgId]) {
        expect(await runWithUser(stranger, () => related.read(org, id, all))).toMatchObject({ problems: [], returns: [], refunds: [], call: null, tickets: [], otherOrders: { total: 0 } });
      }
    } finally { await removeTestMembers(w.client); await other.close(); }
  });

  it("offers the warehouses where this person may hold stock, and refuses the others without moving the order", async () => {
    const agent = await addTestMember(w.client, w.orgId, "support");
    const who = { type: "user" as const, id: agent };
    const world = { id: w.locationId, name: "World WH", code: null };
    await w.product("PLACE-1");
    const id = await w.order("PLACE-1");
    const check = () => runWithUser(agent, () => w.validation.validate(w.orgId, id, w.locationId, who));
    expect(await runWithUser(agent, () => related.checkLocations(w.orgId))).toEqual([]);
    await expect(check()).rejects.toMatchObject({ code: "not-your-warehouse", statusCode: 403 });
    expect((await w.store.getById(w.orgId, id))!.order.status).toBe("pending");
    expect(await w.stock("PLACE-1")).toEqual([20, 0]);

    await w.client.query("insert into user_locations (organization_id, user_id, location_id) values ($1, $2, $3)", [w.orgId, agent, w.locationId]);
    expect(await runWithUser(agent, () => related.checkLocations(w.orgId))).toEqual([world]);
    expect((await check()).status).toBe("validated");
    const owner = await addTestMember(w.client, w.orgId, "owner");
    expect(await runWithUser(owner, () => related.checkLocations(w.orgId))).toEqual([world]);
  });

  it("gives a problem only to somebody of the team", async () => {
    await w.product("OWN-1");
    const id = await w.order("OWN-1");
    const problem = await w.validationDeps.exceptions.create(w.orgId, id, "INVALID_PHONE", new Date());
    const member = await addTestMember(w.client, w.orgId, "support");
    const assign = (to: string) => w.validationDeps.exceptions.assign(w.orgId, problem.id, to);
    await expect(assign("00000000-0000-4000-8000-0000000000ff")).rejects.toThrow("your team");
    await expect(assign("somebody")).rejects.toThrow("your team");
    expect(await assign(member)).toMatchObject({ ownerId: member });
    await w.client.query("update memberships set active = false where user_id = $1", [member]);
    await expect(assign(member)).rejects.toThrow("your team");
  });

  it("finds an order by its parcel's number", async () => {
    await w.product("TRK-1");
    const id = await w.order("TRK-1");
    await w.client.query("insert into shipments (organization_id, order_id, carrier, tracking_number, status, sequence) values ($1, $2, 'bosta', '88123456', 'label_created', 1)", [w.orgId, id]);
    const found = await w.store.list(w.orgId, { search: "88123456", limit: 5, cursor: null });
    expect(found.map((o) => o.id)).toEqual([id]);
  });
});
