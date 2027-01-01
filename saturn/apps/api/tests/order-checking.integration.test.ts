import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PgStockStore } from "../src/contexts/inventory/stock/pg-store";
import { OrderEditService } from "../src/contexts/sales/orders/edit-service";
import { OrderValidationService } from "../src/contexts/sales/orders/validation-service";
import { runWithUser } from "../src/infrastructure/supabase/request-context";
import { addTestMember, removeTestMembers } from "./helpers/act-as";
import { orderWorld, type OrderWorld } from "./helpers/order-world";

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("checking an order and holding its stock", () => {
  let w: OrderWorld;
  beforeAll(async () => { w = await orderWorld("00000000-0000-4000-8000-00000000c001"); });
  afterAll(async () => { await removeTestMembers(w.client); await w.close(); });
  const check = (id: string) => w.validation.validate(w.orgId, id, w.locationId, null);
  const problems = async (id: string) =>
    (await w.client.query<{ reason_code: string; status: string }>("select reason_code, status from exceptions where order_id = $1 order by created_at", [id])).rows;

  it("holds stock once when the order is put on hold and checked again, and ships only what was ordered", async () => {
    await w.product("HOLD-1");
    const id = await w.order("HOLD-1");
    await check(id);
    await w.lifecycle.transition(w.orgId, id, "on_hold", null);
    expect((await check(id)).status).toBe("validated");
    expect(await w.stock("HOLD-1")).toEqual([20, 2]);
    for (const to of ["confirmed", "allocated", "label_created", "shipped"]) await w.lifecycle.transition(w.orgId, id, to, null);
    expect(await w.stock("HOLD-1")).toEqual([18, 0]);
  });

  it("passes again when the order already holds the last units", async () => {
    await w.product("LAST-1", 2);
    const id = await w.order("LAST-1");
    await check(id);
    await w.lifecycle.transition(w.orgId, id, "on_hold", null);
    expect((await check(id)).status).toBe("validated");
    expect(await w.stock("LAST-1")).toEqual([2, 2]);
  });

  it("says again what is wrong with an order that is still on hold, in one open problem", async () => {
    await w.product("BAD-ADDRESS");
    const id = await w.order("BAD-ADDRESS", { address: { line1: "1", governorate: "Nowhereland" } });
    const first = await check(id);
    const second = await check(id);
    expect(second).toMatchObject({ status: "on_hold", reasonCode: "ADDRESS_INCOMPLETE", exceptionId: first.exceptionId });
    expect(await problems(id)).toEqual([{ reason_code: "ADDRESS_INCOMPLETE", status: "open" }]);
  });

  it("closes the old problem when another one is found", async () => {
    await w.product("TWO-PROBLEMS", 0);
    const id = await w.order("TWO-PROBLEMS", { address: { line1: "1", governorate: "Nowhereland" } });
    await check(id);
    await w.client.query("update addresses set governorate_code = 'GIZ' where id = (select address_id from orders where id = $1)", [id]);
    expect((await check(id)).reasonCode).toBe("INSUFFICIENT_STOCK");
    expect(await problems(id)).toEqual([{ reason_code: "ADDRESS_INCOMPLETE", status: "resolved" }, { reason_code: "INSUFFICIENT_STOCK", status: "open" }]);
  });

  it("refuses an order that has moved on with a clear conflict, not a server error", async () => {
    await w.product("MOVED-1");
    const id = await w.order("MOVED-1");
    await check(id);
    await expect(check(id)).rejects.toMatchObject({ statusCode: 409, code: "invalid-transition" });
    expect(await w.stock("MOVED-1")).toEqual([20, 2]);
  });

  it("holds stock once when two people check at the same moment", async () => {
    await w.product("RACE-1");
    const id = await w.order("RACE-1");
    const done = await Promise.allSettled([check(id), check(id), check(id)]);
    expect(done.filter((d) => d.status === "fulfilled")).toHaveLength(1);
    expect(await w.stock("RACE-1")).toEqual([20, 2]);
  });

  it("never brings back an order that was cancelled during the check, and frees its stock", async () => {
    await w.product("CANCEL-RACE");
    const id = await w.order("CANCEL-RACE");
    const slow = w.checkingAfter(() => w.store.updateStatus(w.orgId, id, "cancelled", null));
    await expect(slow.validate(w.orgId, id, w.locationId, null)).rejects.toMatchObject({ statusCode: 409 });
    expect(await w.status(id)).toBe("cancelled");
    expect(await w.stock("CANCEL-RACE")).toEqual([20, 0]);
  });

  it("keeps nothing when one of several items is missing, and the hold it had before stays", async () => {
    await w.product("BREAK-1");
    await w.product("BREAK-2", 0);
    const id = await w.order("BREAK-1", { lines: [{ sku: "BREAK-1", quantity: 2 }, { sku: "BREAK-2", quantity: 1 }] });
    expect((await check(id)).reasonCode).toBe("INSUFFICIENT_STOCK");
    expect([await w.stock("BREAK-1"), await w.stock("BREAK-2")]).toEqual([[20, 0], [0, 0]]);
    // Checked again at an empty warehouse, an order keeps the units it has.
    await w.product("KEEP-1", 2);
    const kept = await w.order("KEEP-1");
    await check(kept);
    await w.lifecycle.transition(w.orgId, kept, "on_hold", null);
    const { rows } = await w.client.query("insert into locations (organization_id, type, name) values ($1, 'warehouse', 'Empty') returning id", [w.orgId]);
    expect((await w.validation.validate(w.orgId, kept, rows[0].id, null)).status).toBe("on_hold");
    expect(await w.stock("KEEP-1")).toEqual([2, 2]);
  });

  it("holds nothing when writing the movement fails, and the next check holds it properly", async () => {
    await w.product("LEDGER-1", 2);
    const [first, second] = [await w.order("LEDGER-1"), await w.order("LEDGER-1")];
    await w.client.query("create or replace function test_no_ledger() returns trigger language plpgsql as $$ begin raise exception 'the database went away'; end $$");
    await w.client.query(`create trigger test_no_ledger before insert on stock_movements for each row when (new.organization_id = '${w.orgId}' and new.reason = 'RESERVATION_CREATED') execute function test_no_ledger()`);
    try {
      await expect(check(first)).rejects.toThrow("went away");
    } finally {
      await w.client.query("drop trigger test_no_ledger on stock_movements");
      await w.client.query("drop function test_no_ledger()");
    }
    expect([await w.status(first), await w.stock("LEDGER-1")]).toEqual(["pending", [2, 0]]);
    expect((await w.client.query("select 1 from stock_reservations where order_id = $1 and status = 'active'", [first])).rowCount).toBe(0);
    expect((await check(first)).status).toBe("validated");
    expect(await w.stock("LEDGER-1")).toEqual([2, 2]);
    // The same two units are not sold twice.
    expect((await check(second)).reasonCode).toBe("INSUFFICIENT_STOCK");
    await w.lifecycle.transition(w.orgId, first, "cancelled", null);
    expect(await w.stock("LEDGER-1")).toEqual([2, 0]);
  });

  it("holds the new items when they change during the check", async () => {
    await w.product("DURING-1");
    await w.product("DURING-2");
    const id = await w.order("DURING-1");
    const slow = w.checkingAfter(() => new OrderEditService(w.pool).editLines(w.orgId, id, { lines: [{ sku: "DURING-2", quantity: 7 }] }));
    expect((await slow.validate(w.orgId, id, w.locationId, null)).status).toBe("validated");
    expect([await w.stock("DURING-1"), await w.stock("DURING-2")]).toEqual([[20, 0], [20, 7]]);
  });

  it("sells the last units once when many orders are checked together", async () => {
    await w.product("CROWD-1", 6);
    await w.product("CROWD-2", 6);
    const ids = await Promise.all(Array.from({ length: 8 }, (_, i) => w.order("CROWD-1", { lines: (i % 2 ? ["CROWD-1", "CROWD-2"] : ["CROWD-2", "CROWD-1"]).map((sku) => ({ sku, quantity: 2 })) })));
    const done = await Promise.all(ids.map(check));
    expect(done.filter((d) => d.status === "validated")).toHaveLength(3);
    expect([await w.stock("CROWD-1"), await w.stock("CROWD-2")]).toEqual([[6, 6], [6, 6]]);
  });

  it("never waits in a circle with transfers and restocking", async () => {
    const other = randomUUID();
    await w.client.query("insert into locations (id, organization_id, type, name) values ($1, $2, 'warehouse', 'Second WH')", [other, w.orgId]);
    const ledger = new PgStockStore(w.pool);
    const id = await w.product("CIRCLE-1", 200);
    const move = (from: string, to: string) => ledger.transfer({ tenantId: w.orgId, variantId: id, fromLocationId: from, toLocationId: to, quantity: 1, reason: "test", transferId: randomUUID(), createdAt: new Date(), actor: null } as never);
    const before = async () => Number((await w.client.query("select deadlocks as n from pg_stat_database where datname = current_database()")).rows[0].n);
    const was = await before();
    for (let round = 0; round < 10; round += 1) {
      const ids = await Promise.all(Array.from({ length: 5 }, () => w.order("CIRCLE-1", { lines: [{ sku: "CIRCLE-1", quantity: 1 }] })));
      const done = await Promise.allSettled([...ids.map(check), ...Array.from({ length: 4 }, () => move(w.locationId, other)), ...(round > 0 ? [0, 1, 2].map(() => move(other, w.locationId)) : [])]);
      expect(done.flatMap((d) => (d.status === "rejected" ? [String(d.reason)] : []))).toEqual([]);
    }
    await w.client.query("select pg_sleep(1.2)"); // the database's own count of circles it had to break
    expect(await before()).toBe(was);
    expect((await w.stock("CIRCLE-1"))[1]).toBe(50);
  });

  it.each(["support", "sales_agent", "manager"])("a %s holds stock only where they are assigned, and is told so", async (role) => {
    await w.product(`BLIND-${role}`);
    const id = await w.order(`BLIND-${role}`);
    const user = await addTestMember(w.client, w.orgId, role);
    const go = () => runWithUser(user, () => w.validation.validate(w.orgId, id, w.locationId, { type: "user", id: user }));
    // Not "out of stock", and the order stays where it was.
    await expect(go()).rejects.toMatchObject({ statusCode: 403, code: "not-your-warehouse" });
    expect(await w.status(id)).toBe("pending");
    expect(await w.stock(`BLIND-${role}`)).toEqual([20, 0]);
    await w.client.query("insert into user_locations (organization_id, user_id, location_id) values ($1, $2, $3)", [w.orgId, user, w.locationId]);
    expect((await go()).status).toBe("validated");
    expect(await w.stock(`BLIND-${role}`)).toEqual([20, 2]);
  });

  it("puts no problem on an order that was cancelled while it was checked again", async () => {
    await w.product("LATE-1");
    const id = await w.order("LATE-1", { address: { line1: "1", governorate: "Nowhereland" } });
    await check(id);
    const exceptions = Object.assign(Object.create(w.validationDeps.exceptions) as typeof w.validationDeps.exceptions, {
      createWhileOnHold: async (...a: Parameters<typeof w.validationDeps.exceptions.createWhileOnHold>) => {
        await w.store.updateStatus(w.orgId, id, "cancelled", null);
        return w.validationDeps.exceptions.createWhileOnHold(...a);
      },
      list: async () => [],
    });
    await expect(new OrderValidationService({ ...w.validationDeps, exceptions }).validate(w.orgId, id, w.locationId, null)).rejects.toMatchObject({ statusCode: 409 });
    expect((await problems(id)).filter((p) => p.status === "open")).toEqual([]);
  });

  it("refuses a warehouse that is not this business's, and leaves the order alone", async () => {
    await w.product("WHERE-1");
    const id = await w.order("WHERE-1");
    await expect(w.validation.validate(w.orgId, id, "00000000-0000-4000-8000-00000000ffff", null)).rejects.toMatchObject({ statusCode: 404, code: "location-not-found" });
    expect(await w.status(id)).toBe("pending");
  });

  it("frees the held stock when the items of an order on hold change, and holds the new items at the next check", async () => {
    await w.product("EDIT-1");
    await w.product("EDIT-2");
    const id = await w.order("EDIT-1");
    await check(id);
    await w.lifecycle.transition(w.orgId, id, "on_hold", null);
    await new OrderEditService(w.pool).editLines(w.orgId, id, { lines: [{ sku: "EDIT-2", quantity: 3 }] });
    expect([await w.stock("EDIT-1"), await w.stock("EDIT-2")]).toEqual([[20, 0], [20, 0]]);
    await check(id);
    expect([await w.stock("EDIT-1"), await w.stock("EDIT-2")]).toEqual([[20, 0], [20, 3]]);
  });

  it("still knows the product when its SKU was renamed after the order", async () => {
    const variant = await w.product("OLD-NAME");
    const id = await w.order("OLD-NAME");
    await w.client.query("update variants set sku = 'NEW-NAME' where id = $1", [variant]);
    expect((await check(id)).status).toBe("validated");
  });
});
