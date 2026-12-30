import type { Pool, PoolClient } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import { assertUuid, matchesOrderRef, orderRefForms, WarehouseError } from "./service";

/**
 * Courier handover: one sheet per pickup, filled by scanning. Each scan is
 * saved at once, so a closed browser loses nothing, and answered at once, so
 * a wrong parcel is caught at the door. A closed sheet is never edited.
 * It proves what left our hands and never moves an order to shipped: that
 * stays with the courier's own scan.
 * Design: madar-rea/modules/warehouse/saturn-design.md
 */
export const SCAN_RESULTS = [
  "added",
  "already_here",
  "other_handover",
  "not_packed",
  "wrong_courier",
  "no_parcel",
  "several_parcels",
  "already_gone",
  "order_cancelled",
  "order_waiting",
  "unknown",
] as const;
export type ScanResult = (typeof SCAN_RESULTS)[number];

/** The courier may have scanned the parcel at the door before we did. */
const AT_THE_DOOR = ["label_created", "carrier_accepted", "in_transit"];

export interface HandoverParcel {
  orderId: string;
  orderNumber: string;
  trackingNumber: string;
  /** What the courier says about the parcel. */
  shipmentStatus: string;
  scannedAt: Date;
  scannedBy: string | null;
}
export interface HandoverSummary {
  id: string;
  carrier: string | null;
  status: "open" | "closed" | "void";
  openedAt: Date;
  openedBy: string | null;
  closedAt: Date | null;
  closedBy: string | null;
  receiverName: string | null;
  voidReason: string | null;
  parcels: number;
  refused: number;
  /** Parcels on a closed sheet that the courier has not scanned yet. */
  notScannedByCourier: number;
}
export interface HandoverDetail extends HandoverSummary {
  proofPhoto: string | null;
  items: HandoverParcel[];
}

interface Sheet {
  id: string;
  carrier: string | null;
  status: HandoverSummary["status"];
}

const SUMMARY = `
  select h.*, app_member_name(h.organization_id, h.opened_by) as opened_name, app_member_name(h.organization_id, h.closed_by) as closed_name,
         case when h.status = 'open' then p.n else coalesce(h.parcel_count, 0) end as parcels,
         case when h.status = 'closed' then p.waiting else 0 end as waiting,
         (select count(*)::int from warehouse_handover_refusals r where r.handover_id = h.id) as refused
    from warehouse_handovers h
    cross join lateral (
      select count(*)::int as n, (count(*) filter (where s.status = 'label_created'))::int as waiting
        from warehouse_handover_parcels hp join shipments s on s.id = hp.shipment_id
       where hp.handover_id = h.id and hp.removed_at is null) p`;

function toSummary(r: Record<string, unknown>): HandoverSummary {
  return {
    id: String(r.id),
    carrier: (r.carrier as string | null) ?? null,
    status: r.status as HandoverSummary["status"],
    openedAt: r.opened_at as Date,
    openedBy: (r.opened_name as string | null) ?? null,
    closedAt: (r.closed_at as Date | null) ?? null,
    closedBy: (r.closed_name as string | null) ?? null,
    receiverName: (r.receiver_name as string | null) ?? null,
    voidReason: (r.void_reason as string | null) ?? null,
    parcels: Number(r.parcels),
    refused: Number(r.refused),
    notScannedByCourier: Number(r.waiting),
  };
}

function refuse(message: string, code: string, params?: Record<string, string>): WarehouseError {
  const error = new WarehouseError(message, 409);
  error.code = code;
  if (params) error.problemParams = params;
  return error;
}

export class HandoverService {
  constructor(private readonly pool: Pool) {}

  async open(tenantId: string, userId: string | null): Promise<HandoverDetail> {
    return withOrg(this.pool, tenantId, async (c) => {
      const { rows } = await c.query<{ id: string }>(
        "insert into warehouse_handovers (organization_id, opened_by) values ($1, $2) returning id", [tenantId, userId]);
      return this.read(c, tenantId, rows[0]!.id);
    });
  }

  /** Open sheets first, then the latest ones. */
  async list(tenantId: string, limit = 50): Promise<HandoverSummary[]> {
    return withOrg(this.pool, tenantId, async (c) => {
      const { rows } = await c.query(
        `${SUMMARY} where h.organization_id = $1 order by (h.status = 'open') desc, h.opened_at desc limit $2`, [tenantId, limit]);
      return rows.map(toSummary);
    });
  }

  async get(tenantId: string, id: string): Promise<HandoverDetail> {
    assertUuid(id, "Handover");
    return withOrg(this.pool, tenantId, (c) => this.read(c, tenantId, id));
  }

  /** One scanned code: a tracking number or an order number. Never throws for a wrong parcel. */
  async scan(
    tenantId: string,
    id: string,
    rawCode: string,
    userId: string | null,
  ): Promise<{ result: ScanResult; orderNumber: string | null; orderId: string | null; carrier: string | null; parcels: number }> {
    assertUuid(id, "Handover");
    const code = rawCode.trim().slice(0, 100);
    if (code === "") throw new WarehouseError("Scan or type a parcel number.");
    return withOrg(this.pool, tenantId, async (c) => {
      // Scans of one sheet wait for each other and for its closing.
      const sheet = await this.lock(c, tenantId, id);
      if (sheet.status !== "open") throw refuse("This handover is already closed.", "handover-closed");
      const found = await this.find(c, tenantId, code);
      const result = found.shipment ? await this.place(c, tenantId, sheet, found.shipment, userId) : found.result;
      if (result !== "added" && result !== "already_here") {
        await c.query(
          "insert into warehouse_handover_refusals (organization_id, handover_id, code, result, scanned_by) values ($1, $2, $3, $4, $5)",
          [tenantId, id, code, result, userId]);
      }
      const now = await this.read(c, tenantId, id);
      return { result, orderNumber: found.orderNumber, orderId: found.orderId, carrier: now.carrier, parcels: now.parcels };
    });
  }

  /** Takes a parcel off an open sheet. */
  async remove(tenantId: string, id: string, orderId: string, userId: string | null): Promise<HandoverDetail> {
    assertUuid(id, "Handover");
    assertUuid(orderId, "Order");
    return withOrg(this.pool, tenantId, async (c) => {
      const sheet = await this.lock(c, tenantId, id);
      if (sheet.status !== "open") throw refuse("This handover is already closed.", "handover-closed");
      await c.query(
        `update warehouse_handover_parcels set removed_at = now(), removed_by = $4
          where organization_id = $1 and handover_id = $2 and order_id = $3 and removed_at is null`, [tenantId, id, orderId, userId]);
      // An empty sheet belongs to no courier again.
      await c.query(
        `update warehouse_handovers h set carrier = null where h.organization_id = $1 and h.id = $2
            and not exists (select 1 from warehouse_handover_parcels p where p.handover_id = h.id and p.removed_at is null)`, [tenantId, id]);
      return this.read(c, tenantId, id);
    });
  }

  /**
   * Closes the sheet. `parcels` is the number the person counted on the
   * screen: if a colleague scanned one more meanwhile, nothing is closed.
   */
  async close(
    tenantId: string,
    id: string,
    input: { parcels: number; receiverName: string; proofPhoto: string | null },
    userId: string | null,
  ): Promise<{ handover: HandoverDetail; replayed: boolean }> {
    assertUuid(id, "Handover");
    const receiver = input.receiverName.trim();
    if (receiver.length < 2 || receiver.length > 120) throw new WarehouseError("Write who took the parcels.");
    if (input.proofPhoto !== null && (!/^data:image\/(jpeg|png|webp);base64,/.test(input.proofPhoto) || input.proofPhoto.length > 900_000)) {
      throw new WarehouseError("The photo must be an image under about 650 KB.");
    }
    return withOrg(this.pool, tenantId, async (c) => {
      const sheet = await this.lock(c, tenantId, id);
      if (sheet.status === "closed") return { handover: await this.read(c, tenantId, id), replayed: true };
      if (sheet.status === "void") throw refuse("This handover was voided.", "handover-closed");
      const { rows } = await c.query<{ order_id: string; order_number: string; gone: boolean }>(
        `select p.order_id, o.order_number, (o.status = 'cancelled' or s.status = 'cancelled') as gone
           from warehouse_handover_parcels p join orders o on o.id = p.order_id join shipments s on s.id = p.shipment_id
          where p.organization_id = $1 and p.handover_id = $2 and p.removed_at is null`, [tenantId, id]);
      if (rows.length === 0) throw refuse("Scan at least one parcel first.", "handover-empty");
      if (rows.length !== input.parcels) {
        throw refuse(`The sheet now has ${rows.length} parcels, not ${input.parcels}. Check the list again.`, "handover-count-changed",
          { now: String(rows.length), seen: String(input.parcels) });
      }
      const gone = rows.filter((r) => r.gone).map((r) => r.order_number);
      if (gone.length > 0) {
        throw refuse(`Cancelled since they were scanned: ${gone.join(", ")}. Take them off the sheet.`, "handover-has-cancelled", { orders: gone.join("، ") });
      }
      await c.query(
        `update warehouse_handovers set status = 'closed', closed_at = now(), closed_by = $3, parcel_count = $4, receiver_name = $5, proof_photo = $6
          where organization_id = $1 and id = $2`, [tenantId, id, userId, rows.length, receiver, input.proofPhoto]);
      await c.query(
        "update pack_records set handed_over_at = now() where organization_id = $1 and order_id = any($2::uuid[]) and handed_over_at is null",
        [tenantId, rows.map((r) => r.order_id)]);
      return { handover: await this.read(c, tenantId, id), replayed: false };
    });
  }

  /** A wrong sheet stays, marked; its parcels can go on another one. */
  async void(tenantId: string, id: string, reason: string, userId: string | null): Promise<{ handover: HandoverDetail; replayed: boolean }> {
    assertUuid(id, "Handover");
    const why = reason.trim();
    if (why.length < 3 || why.length > 500) throw new WarehouseError("Write why this handover is voided (3 to 500 characters).");
    return withOrg(this.pool, tenantId, async (c) => {
      const sheet = await this.lock(c, tenantId, id);
      if (sheet.status === "void") return { handover: await this.read(c, tenantId, id), replayed: true };
      if (sheet.status === "closed") {
        // A parcel the courier has already scanned did leave: it stays handed over.
        await c.query(
          `update pack_records set handed_over_at = null where organization_id = $1 and order_id in (
             select p.order_id from warehouse_handover_parcels p join shipments s on s.id = p.shipment_id
              where p.handover_id = $2 and p.removed_at is null and s.status in ('label_created', 'cancelled'))`, [tenantId, id]);
      }
      await c.query(
        "update warehouse_handover_parcels set removed_at = now(), removed_by = $3 where organization_id = $1 and handover_id = $2 and removed_at is null",
        [tenantId, id, userId]);
      await c.query(
        "update warehouse_handovers set status = 'void', voided_at = now(), voided_by = $3, void_reason = $4 where organization_id = $1 and id = $2",
        [tenantId, id, userId, why]);
      return { handover: await this.read(c, tenantId, id), replayed: false };
    });
  }

  private async lock(c: PoolClient, tenantId: string, id: string): Promise<Sheet> {
    const { rows } = await c.query<Sheet>(
      "select id, carrier, status from warehouse_handovers where organization_id = $1 and id = $2 for update", [tenantId, id]);
    if (!rows[0]) throw new WarehouseError("Handover not found.", 404);
    return rows[0];
  }

  private async find(c: PoolClient, tenantId: string, code: string): Promise<{
    result: ScanResult; orderId: string | null; orderNumber: string | null;
    shipment?: { id: string; orderId: string; carrier: string; tracking: string };
  }> {
    interface Row {
      order_id: string; order_number: string; previous_order_number: string | null; order_status: string; packed: boolean; waiting: boolean;
      shipment_id: string | null; carrier: string; tracking_number: string; status: string;
    }
    const { rows } = await c.query<Row>(
      `select o.id as order_id, o.order_number, o.previous_order_number, o.status as order_status,
              exists (select 1 from pack_records k where k.organization_id = o.organization_id and k.order_id = o.id) as packed,
              o.status = 'on_hold' or exists (select 1 from order_cancellations x join organizations g on g.id = x.organization_id and g.access_policy = 'approved'
                where x.organization_id = o.organization_id and x.order_id = o.id and x.status in ('waiting_approval', 'blocked', 'authorized')) as waiting,
              s.id as shipment_id, s.carrier, s.tracking_number, s.status
         from orders o
         left join shipments s on s.organization_id = o.organization_id and s.order_id = o.id
              and nullif(btrim(s.tracking_number), '') is not null
        where o.organization_id = $1
          and (s.tracking_number = $2 or o.order_number = any($3::text[]) or o.previous_order_number = any($3::text[]))`,
      [tenantId, code, orderRefForms(code)]);
    const byTracking = rows.filter((r) => r.tracking_number === code);
    const matches = byTracking.length > 0 ? byTracking : rows.filter((r) => matchesOrderRef(r, code));
    const first = matches[0];
    if (!first) return { result: "unknown", orderId: null, orderNumber: null };
    const known = { orderId: first.order_id, orderNumber: first.order_number };
    // Two orders for one code: nobody may guess which.
    if (new Set(matches.map((r) => r.order_id)).size > 1) return { result: "several_parcels", orderId: null, orderNumber: null };
    if (first.order_status === "cancelled") return { ...known, result: "order_cancelled" };
    if (first.waiting) return { ...known, result: "order_waiting" };
    const live = matches.filter((r) => r.shipment_id !== null && r.status !== "cancelled");
    if (live.length === 0) return { ...known, result: "no_parcel" };
    const here = live.filter((r) => AT_THE_DOOR.includes(r.status));
    if (here.length === 0) return { ...known, result: "already_gone" };
    if (here.length > 1) return { ...known, result: "several_parcels" };
    if (!first.packed) return { ...known, result: "not_packed" };
    const s = here[0]!;
    return { ...known, result: "added", shipment: { id: s.shipment_id!, orderId: s.order_id, carrier: s.carrier, tracking: s.tracking_number } };
  }

  private async place(
    c: PoolClient,
    tenantId: string,
    sheet: Sheet,
    parcel: { id: string; orderId: string; carrier: string; tracking: string },
    userId: string | null,
  ): Promise<ScanResult> {
    if (sheet.carrier !== null && sheet.carrier.toLowerCase() !== parcel.carrier.toLowerCase()) return "wrong_courier";
    // The unique index decides when two people scan the same parcel at once.
    const added = await c.query(
      `insert into warehouse_handover_parcels (organization_id, handover_id, order_id, shipment_id, tracking_number, scanned_by)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (organization_id, shipment_id) where removed_at is null do nothing`,
      [tenantId, sheet.id, parcel.orderId, parcel.id, parcel.tracking, userId]);
    if (!added.rowCount) {
      const on = await c.query<{ handover_id: string }>(
        "select handover_id from warehouse_handover_parcels where organization_id = $1 and shipment_id = $2 and removed_at is null", [tenantId, parcel.id]);
      return on.rows[0]?.handover_id === sheet.id ? "already_here" : "other_handover";
    }
    if (sheet.carrier === null) {
      await c.query("update warehouse_handovers set carrier = $3 where organization_id = $1 and id = $2", [tenantId, sheet.id, parcel.carrier]);
    }
    return "added";
  }

  private async read(c: PoolClient, tenantId: string, id: string): Promise<HandoverDetail> {
    const { rows } = await c.query(`${SUMMARY} where h.organization_id = $1 and h.id = $2`, [tenantId, id]);
    if (!rows[0]) throw new WarehouseError("Handover not found.", 404);
    const items = await c.query(
      `select p.order_id, o.order_number, p.tracking_number, s.status, p.scanned_at, app_member_name(p.organization_id, p.scanned_by) as by
         from warehouse_handover_parcels p join orders o on o.id = p.order_id join shipments s on s.id = p.shipment_id
         join warehouse_handovers h on h.id = p.handover_id
        where p.organization_id = $1 and p.handover_id = $2
          -- A voided sheet still shows what was on it.
          and (p.removed_at is null or p.removed_at = h.voided_at)
        order by p.scanned_at desc, p.id`, [tenantId, id]);
    return {
      ...toSummary(rows[0]),
      proofPhoto: (rows[0].proof_photo as string | null) ?? null,
      items: items.rows.map((r) => ({
        orderId: r.order_id, orderNumber: r.order_number, trackingNumber: r.tracking_number, shipmentStatus: r.status,
        scannedAt: r.scanned_at, scannedBy: r.by ?? null,
      })),
    };
  }
}
