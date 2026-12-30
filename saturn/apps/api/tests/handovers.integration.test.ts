import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { HandoverService } from "../src/contexts/inventory/warehouse/handover-service";
import { OperixPool } from "../src/infrastructure/supabase/pool";

const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-0000000b0e44";
const PHOTO = "data:image/png;base64,iVBORw0KGgo=";

describe.skipIf(!runDbTests)("courier handover sheets", () => {
  const pool = new OperixPool({ connectionString: process.env.DATABASE_URL });
  const service = new HandoverService(pool);
  let n = 0;
  let customer = "";
  const one = async <T extends object>(sql: string, params: unknown[] = []) => (await pool.query<T>(sql, params)).rows[0]!;

  /** An order with a packed parcel, unless told otherwise. */
  const parcel = async (o: { carrier?: string; packed?: boolean; order?: string; shipment?: string | null } = {}) => {
    const number = `HO-${++n}`;
    const { id } = await one<{ id: string }>(
      `insert into orders (organization_id, customer_id, order_number, status, currency, total_minor)
       values ($1, $2, $3, $4, 'EGP', 1000) returning id`, [ORG, customer, number, o.order ?? "label_created"]);
    const tracking = `TRK${1000 + n}`;
    if (o.shipment !== null) {
      await pool.query("insert into shipments (organization_id, order_id, carrier, tracking_number, status) values ($1, $2, $3, $4, $5)",
        [ORG, id, o.carrier ?? "bosta", tracking, o.shipment ?? "label_created"]);
    }
    if (o.packed !== false) {
      await pool.query("insert into pack_records (organization_id, order_id, packed_by, photo_url) values ($1, $2, $3, 'x')", [ORG, id, randomUUID()]);
    }
    return { id, number, tracking };
  };
  const handedOver = async (id: string) => (await one<{ at: Date | null }>("select handed_over_at as at from pack_records where order_id = $1", [id])).at !== null;

  beforeAll(async () => {
    await pool.query("delete from organizations where id = $1", [ORG]);
    await pool.query("insert into organizations (id, slug, name) values ($1, 'ho-test', 'HO')", [ORG]);
    customer = (await one<{ id: string }>("insert into customers (organization_id, phone, full_name) values ($1, '+201000000044', 'Test') returning id", [ORG])).id;
  });
  afterAll(async () => {
    await pool.query("delete from organizations where id = $1", [ORG]);
    await pool.end();
  });

  it("answers each wrong parcel with its reason, keeps the refusals, and saves nothing else", async () => {
    const sheet = await service.open(ORG, null);
    const good = await parcel();
    expect(await service.scan(ORG, sheet.id, good.tracking, null)).toMatchObject({ result: "added", orderNumber: good.number, carrier: "bosta", parcels: 1 });
    expect((await service.scan(ORG, sheet.id, good.number, null)).result).toBe("already_here");
    const cases = [
      [await parcel({ packed: false }), "not_packed"],
      [await parcel({ carrier: "aramex" }), "wrong_courier"],
      [await parcel({ shipment: null }), "no_parcel"],
      [await parcel({ shipment: "cancelled" }), "no_parcel"],
      [await parcel({ order: "cancelled" }), "order_cancelled"],
      [await parcel({ order: "on_hold" }), "order_waiting"],
      [await parcel({ shipment: "delivered" }), "already_gone"],
    ] as const;
    for (const [p, result] of cases) expect((await service.scan(ORG, sheet.id, p.number, null)).result).toBe(result);
    expect((await service.scan(ORG, sheet.id, "NOPE", null)).result).toBe("unknown");
    expect(await service.get(ORG, sheet.id)).toMatchObject({ parcels: 1, refused: 8, status: "open" });
    expect(await handedOver(good.id)).toBe(false);
    await service.void(ORG, sheet.id, "end of test", null);
  });

  it("one parcel is on one sheet only, whoever scans it at the same moment", async () => {
    const [a, b] = [await service.open(ORG, null), await service.open(ORG, null)];
    const p = await parcel();
    const results = await Promise.all([a, b, a, b].map((s) => service.scan(ORG, s.id, p.tracking, null)));
    expect(results.filter((r) => r.result === "added")).toHaveLength(1);
    expect(results.every((r) => ["added", "already_here", "other_handover"].includes(r.result))).toBe(true);
    await Promise.all([a, b].map((s) => service.void(ORG, s.id, "end of test", null)));
  });

  it("closes only what was counted, once, and never marks the order as shipped", async () => {
    const sheet = await service.open(ORG, null);
    const [p, q] = [await parcel(), await parcel()];
    const close = (parcels: number) => service.close(ORG, sheet.id, { parcels, receiverName: "Driver", proofPhoto: PHOTO }, null);
    await expect(close(0)).rejects.toMatchObject({ code: "handover-empty" });
    await service.scan(ORG, sheet.id, p.tracking, null);
    await service.scan(ORG, sheet.id, q.tracking, null);
    await expect(close(1)).rejects.toMatchObject({ code: "handover-count-changed" });
    await pool.query("update orders set status = 'cancelled' where id = $1", [q.id]);
    await expect(close(2)).rejects.toMatchObject({ code: "handover-has-cancelled" });
    await service.remove(ORG, sheet.id, q.id, null);
    await expect(service.close(ORG, sheet.id, { parcels: 1, receiverName: " ", proofPhoto: null }, null)).rejects.toThrow("who took");
    const both = await Promise.all([close(1), close(1)]);
    expect(both.map((r) => r.replayed).sort()).toEqual([false, true]);
    expect(both[0]!.handover).toMatchObject({ status: "closed", parcels: 1, receiverName: "Driver", notScannedByCourier: 1 });
    expect(await handedOver(p.id)).toBe(true);
    expect(await handedOver(q.id)).toBe(false);
    expect((await one<{ status: string }>("select status from orders where id = $1", [p.id])).status).toBe("label_created");
    await expect(service.scan(ORG, sheet.id, q.tracking, null)).rejects.toMatchObject({ code: "handover-closed" });
    await expect(service.remove(ORG, sheet.id, p.id, null)).rejects.toMatchObject({ code: "handover-closed" });
    await pool.query("update shipments set status = 'in_transit' where order_id = $1", [p.id]);
    expect((await service.get(ORG, sheet.id)).notScannedByCourier).toBe(0);
  });

  it("a voided sheet stays readable, frees its parcels, and keeps what the courier already has", async () => {
    const sheet = await service.open(ORG, null);
    const [p, q] = [await parcel(), await parcel()];
    for (const x of [p, q]) await service.scan(ORG, sheet.id, x.tracking, null);
    await service.close(ORG, sheet.id, { parcels: 2, receiverName: "Driver", proofPhoto: null }, null);
    await pool.query("update shipments set status = 'carrier_accepted' where order_id = $1", [q.id]);
    await expect(service.void(ORG, sheet.id, " ", null)).rejects.toThrow("why");
    const { handover } = await service.void(ORG, sheet.id, "Wrong driver", null);
    expect(handover).toMatchObject({ status: "void", voidReason: "Wrong driver" });
    expect(handover.items).toHaveLength(2);
    expect([await handedOver(p.id), await handedOver(q.id)]).toEqual([false, true]);
    const again = await service.open(ORG, null);
    expect((await service.scan(ORG, again.id, p.tracking, null)).result).toBe("added");
  });
});
