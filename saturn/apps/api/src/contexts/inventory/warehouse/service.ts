import { withOrg } from "../../../infrastructure/supabase/with-org";
import { randomUUID } from "node:crypto";

import type { Pool } from "pg";

import { handoverMetCutoff, matchScans, ratePerHour, type ScanMatch } from "./rules";

/** Statuses an order can be picked from: validated, or customer-confirmed / allocated. */
const PICKABLE = ["validated", "confirmed", "allocated"];

export class WarehouseError extends Error {
  readonly statusCode: number;
  readonly details?: unknown;
  /** Problem code for the screen to translate (defaults to the class name). */
  code?: string;
  problemParams?: Record<string, string>;
  constructor(message: string, statusCode = 422, details?: unknown) {
    super(message);
    this.name = "WarehouseError";
    this.statusCode = statusCode;
    this.details = details;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Order states in which an order may still be packed (before it ships). */
export const PACKABLE_ORDER_STATES = [
  "validated",
  "confirmed",
  "allocated",
  "label_created",
] as const;

export const PACK_PROBLEM_REASONS = ["item_missing", "item_damaged", "wrong_item", "other"] as const;
export type PackProblemReason = (typeof PACK_PROBLEM_REASONS)[number];

function problem(message: string, statusCode: number, code: string): WarehouseError {
  const error = new WarehouseError(message, statusCode);
  error.code = code;
  return error;
}

/** Rejects ids that are not UUIDs, so a bad path is a 404 and not a database error. */
export function assertUuid(value: string, what: string): void {
  if (!UUID.test(value)) {
    throw new WarehouseError(`${what} not found.`, 404);
  }
}

export const HANDOVER_CUTOFF_KEY = "warehouse.handoverCutoff";
export const DEFAULT_HANDOVER_CUTOFF = "18:00";

/** Where one order stands on the warehouse floor. */
export interface WarehouseProgress {
  orderId: string;
  orderNumber: string;
  status: string;
  customerName: string | null;
  units: number;
  inBatch: boolean;
  pickedUnits: number;
  packedAt: string | null;
  photoUrl: string | null;
  handedOverAt: string | null;
}

const PROGRESS_SELECT = `
  select o.id as order_id, o.order_number, o.status, c.full_name as customer_name,
         coalesce((select sum(ol.quantity) from order_lines ol
                    where ol.organization_id = o.organization_id and ol.order_id = o.id), 0)::int as units,
         exists(select 1 from pick_lines pl
                 where pl.organization_id = o.organization_id and pl.order_id = o.id) as in_batch,
         coalesce((select sum(pl.picked_quantity) from pick_lines pl
                    where pl.organization_id = o.organization_id and pl.order_id = o.id), 0)::int as picked_units,
         pr.packed_at, pr.photo_url, pr.handed_over_at
    from orders o
    left join customers c on c.id = o.customer_id
    left join pack_records pr on pr.organization_id = o.organization_id and pr.order_id = o.id`;

interface ProgressRow {
  order_id: string;
  order_number: string;
  status: string;
  customer_name: string | null;
  units: number;
  in_batch: boolean;
  picked_units: number;
  packed_at: Date | null;
  photo_url: string | null;
  handed_over_at: Date | null;
}

function toProgress(r: ProgressRow): WarehouseProgress {
  return {
    orderId: r.order_id,
    orderNumber: r.order_number,
    status: r.status,
    customerName: r.customer_name,
    units: r.units,
    inBatch: r.in_batch,
    pickedUnits: r.picked_units,
    packedAt: r.packed_at?.toISOString() ?? null,
    photoUrl: r.photo_url,
    handedOverAt: r.handed_over_at?.toISOString() ?? null,
  };
}

export class WarehouseService {
  constructor(private readonly pool: Pool) {}

  /**
   * Orders waiting on the warehouse floor (ready to pick, or picked/packed
   * but not yet handed to the courier), oldest first.
   */
  async queue(tenantId: string): Promise<WarehouseProgress[]> {
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<ProgressRow>(
        `${PROGRESS_SELECT}
          where o.organization_id = $1
            and o.status = any($2::text[])
            and (pr.handed_over_at is null)
          order by o.created_at asc
          limit 200`,
        [tenantId, [...PICKABLE, "label_created"]],
      );
      return r.rows.map(toProgress);
    });
  }

  /** One order's warehouse progress, or null when the order doesn't exist. */
  async progress(tenantId: string, orderId: string): Promise<WarehouseProgress | null> {
    if (!UUID.test(orderId)) return null;
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<ProgressRow>(
        `${PROGRESS_SELECT} where o.organization_id = $1 and o.id = $2`,
        [tenantId, orderId],
      );
      return r.rows[0] ? toProgress(r.rows[0]) : null;
    });
  }

  /**
   * Groups orders that are ready to pick into one batch (MR-13). Accepts
   * order numbers (what people type, e.g. OP-10005) or order ids. Ready means
   * validated, or confirmed by the customer / allocated (COD flow).
   */
  async createBatch(
    tenantId: string,
    orderRefs: string[],
  ): Promise<{
    batchId: string;
    lines: number;
    items: { lineId: string; orderNumber: string; sku: string; quantity: number }[];
  }> {
    const refs = [...new Set(orderRefs.map((r) => r.trim()).filter(Boolean))];
    if (refs.length === 0) throw new WarehouseError("A batch needs at least one order.");
    return withOrg(this.pool, tenantId, async (client) => {
      const orders = await client.query<{ id: string; status: string; order_number: string; previous_order_number: string | null }>(
        `select id, status, order_number, previous_order_number from orders
          where organization_id=$1
            and (order_number = any($2::text[]) or previous_order_number = any($2::text[]) or id::text = any($2::text[]))`,
        [tenantId, refs.flatMap(orderRefForms)],
      );
      const found = (r: string) => orders.rows.some((o) => o.id === r || matchesOrderRef(o, r));
      const missing = refs.filter((r) => !found(r));
      // An order already in a batch would be picked twice.
      const batched = (
        await client.query<{ order_id: string }>(
          "select distinct order_id from pick_lines where organization_id = $1 and order_id = any($2::uuid[])",
          [tenantId, orders.rows.map((o) => o.id)],
        )
      ).rows.map((r) => r.order_id);
      const notReady = orders.rows
        .filter((o) => !PICKABLE.includes(o.status) || batched.includes(o.id))
        .map((o) => `${o.order_number} (${batched.includes(o.id) ? "already in a pick batch" : o.status})`);
      if (missing.length > 0 || notReady.length > 0) {
        const parts = [
          missing.length ? `not found: ${missing.join(", ")}` : null,
          notReady.length ? `not ready to pick: ${notReady.join(", ")}` : null,
        ].filter(Boolean);
        const error = new WarehouseError(`Every order in a batch must exist and be ready to pick — ${parts.join("; ")}.`, 422, {
          notReady,
          missing,
        });
        error.code = "batch-not-ready";
        const none = "—";
        const batchedNums = orders.rows.filter((o) => batched.includes(o.id)).map((o) => o.order_number);
        const wrongStatus = orders.rows.filter((o) => !batched.includes(o.id) && !PICKABLE.includes(o.status)).map((o) => o.order_number);
        error.problemParams = {
          orders: wrongStatus.join("، ") || none,
          batched: batchedNums.join("، ") || none,
          missing: missing.join("، ") || none,
        };
        throw error;
      }
      const orderIds = orders.rows.map((o) => o.id);
      const batchId = randomUUID();
      await client.query(`insert into pick_batches (id, organization_id) values ($1,$2)`, [batchId, tenantId]);
      const lines = await client.query(
        `insert into pick_lines
           (organization_id, batch_id, order_id, order_line_id, variant_id, sku, quantity)
         select ol.organization_id, $2, ol.order_id, ol.id, ol.variant_id, ol.sku, ol.quantity
           from order_lines ol
          where ol.organization_id=$1 and ol.order_id = any($3::uuid[])`,
        [tenantId, batchId, orderIds],
      );
      // The lines to pick, so the screen can show them instead of asking for ids.
      const items = await client.query<{ id: string; order_number: string; sku: string; quantity: number }>(
        `select pl.id, o.order_number, pl.sku, pl.quantity from pick_lines pl join orders o on o.id = pl.order_id
          where pl.organization_id = $1 and pl.batch_id = $2 order by pl.sku, o.order_number`,
        [tenantId, batchId],
      );
      return {
        batchId,
        lines: lines.rowCount ?? 0,
        items: items.rows.map((r) => ({ lineId: r.id, orderNumber: r.order_number, sku: r.sku, quantity: r.quantity })),
      };
    });
  }

  /** Records a picked quantity for one line; the batch is `picked` when every line is done. */
  async pickLine(
    tenantId: string,
    batchId: string,
    lineId: string,
    quantity: number,
    workerId: string,
  ): Promise<{ pickedQuantity: number; batchStatus: string }> {
    assertUuid(batchId, "Batch");
    assertUuid(lineId, "Pick line");
    if (!Number.isInteger(quantity) || quantity <= 0) {
      throw new WarehouseError("Picked quantity must be a whole number above 0.");
    }
    return withOrg(this.pool, tenantId, async (client) => {
      const line = await client.query<{ quantity: number; picked_quantity: number }>(
        `select quantity, picked_quantity from pick_lines
          where organization_id=$1 and batch_id=$2 and id=$3`,
        [tenantId, batchId, lineId],
      );
      const row = line.rows[0];
      if (!row) throw new WarehouseError("Pick line not found.", 404);
      const next = row.picked_quantity + quantity;
      if (next > row.quantity) {
        throw new WarehouseError(`Cannot pick ${next} of ${row.quantity}.`);
      }
      await client.query(
        `update pick_lines set picked_quantity=$4, picked_by=$5, picked_at=now()
          where organization_id=$1 and batch_id=$2 and id=$3`,
        [tenantId, batchId, lineId, next, workerId],
      );
      await client.query(
        `insert into pick_events (organization_id, line_id, worker_id, quantity)
         values ($1,$2,$3,$4)`,
        [tenantId, lineId, workerId, quantity],
      );
      const open = await client.query<{ n: string }>(
        `select count(*)::text as n from pick_lines
          where organization_id=$1 and batch_id=$2 and picked_quantity < quantity`,
        [tenantId, batchId],
      );
      const batchStatus = Number(open.rows[0]?.n ?? 0) === 0 ? "picked" : "open";
      await client.query(
        `update pick_batches set status=$3 where organization_id=$1 and id=$2`,
        [tenantId, batchId, batchStatus],
      );
      return { pickedQuantity: next, batchStatus };
    });
  }

  /** Order numbers (OP-10005) or ids → ids; unknown references are returned as-is so they report "not found". */
  private async resolveOrders(tenantId: string, refs: string[]): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const numbers = refs.filter((r) => !UUID.test(r));
    for (const r of refs) if (UUID.test(r)) map.set(r, r);
    if (numbers.length > 0) {
      await withOrg(this.pool, tenantId, async (client) => {
        const { rows } = await client.query<{ id: string; order_number: string; previous_order_number: string | null }>(
          `select id, order_number, previous_order_number from orders
            where organization_id = $1 and (order_number = any($2::text[]) or previous_order_number = any($2::text[]))`,
          [tenantId, numbers.flatMap(orderRefForms)],
        );
        for (const ref of numbers) {
          const row = rows.find((o) => matchesOrderRef(o, ref));
          if (row) map.set(ref, row.id);
        }
      });
    }
    return map;
  }

  /**
   * Packs an order from its scanned barcodes (MR-14). A mismatch is refused
   * and logged; a photo is required before the order is sealed.
   */
  async packOrder(
    tenantId: string,
    orderRef: string,
    input: { scannedBarcodes: string[]; photoUrl?: string | null; workerId: string },
  ): Promise<{ packRecordId: string }> {
    const orderId = (await this.resolveOrders(tenantId, [orderRef.trim()])).get(orderRef.trim()) ?? orderRef.trim();
    assertUuid(orderId, "Order");
    const order = await withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{ status: string }>(
        `select status from orders where organization_id=$1 and id=$2`,
        [tenantId, orderId],
      );
      return r.rows[0];
    });
    if (!order) throw new WarehouseError("Order not found.", 404);
    if (!(PACKABLE_ORDER_STATES as readonly string[]).includes(order.status)) {
      throw new WarehouseError(
        `An order in state "${order.status}" cannot be packed; it must be validated first.`,
      );
    }
    const expected = await this.expectedItems(tenantId, orderId);
    const match = matchScans(
      expected,
      input.scannedBarcodes,
    );
    if (!match.ok) {
      await withOrg(this.pool, tenantId, async (client) => {
        await client.query(
          `insert into pack_errors (organization_id, order_id, worker_id, detail) values ($1,$2,$3,$4)`,
          [tenantId, orderId, input.workerId, JSON.stringify(match)],
        );
      });
      const error = new WarehouseError("The scanned items do not match the order.", 422, match);
      error.code = "pack-scan-mismatch";
      error.problemParams = {
        missing: match.missing.map((m) => `${m.barcode} ×${m.quantity}`).join("، ") || "—",
        unexpected: match.unexpected.map((m) => `${m.barcode} ×${m.quantity}`).join("، ") || "—",
      };
      throw error;
    }
    if (!input.photoUrl) {
      throw new WarehouseError("A packing photo is required before the order is sealed.");
    }

    const packRecordId = randomUUID();
    try {
      await withOrg(this.pool, tenantId, async (client) => {
        await client.query(
          `insert into pack_records (id, organization_id, order_id, packed_by, photo_url)
           values ($1,$2,$3,$4,$5)`,
          [packRecordId, tenantId, orderId, input.workerId, input.photoUrl],
        );
      });
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        throw new WarehouseError("This order is already packed.", 409);
      }
      throw error;
    }
    return { packRecordId };
  }

  /**
   * A packer can't pack this order: opens a problem with the reason. The
   * order, its stock and its reservation stay as they are; a person decides.
   */
  async packProblem(
    tenantId: string,
    orderRef: string,
    input: { reason: string; note: string; workerId: string },
  ): Promise<{ problemId: string; orderId: string }> {
    const reason = input.reason as PackProblemReason;
    if (!PACK_PROBLEM_REASONS.includes(reason)) {
      throw new WarehouseError(`reason must be one of: ${PACK_PROBLEM_REASONS.join(", ")}.`);
    }
    const note = input.note.trim().slice(0, 500);
    if (reason === "other" && note.length < 3) throw problem("Write what is wrong.", 422, "pack-problem-note");
    const ref = orderRef.trim();
    const orderId = (await this.resolveOrders(tenantId, [ref])).get(ref) ?? ref;
    assertUuid(orderId, "Order");
    return withOrg(this.pool, tenantId, async (client) => {
      // One at a time per order, so two packers can't open the same problem twice.
      await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`pack-problem:${orderId}`]);
      const order = (await client.query<{ status: string; packed: boolean }>(
        `select o.status, exists (select 1 from pack_records p where p.organization_id = o.organization_id and p.order_id = o.id) as packed
           from orders o where o.organization_id = $1 and o.id = $2`, [tenantId, orderId])).rows[0];
      if (!order) throw new WarehouseError("Order not found.", 404);
      if (order.packed || !(PACKABLE_ORDER_STATES as readonly string[]).includes(order.status)) {
        throw problem("This order is not waiting to be packed.", 409, "pack-problem-state");
      }
      const open = await client.query(
        "select 1 from exceptions where organization_id = $1 and order_id = $2 and reason_code = 'PACKING_PROBLEM' and status = 'open'", [tenantId, orderId]);
      if (open.rows.length > 0) throw problem("This order already has an open packing problem.", 409, "pack-problem-exists");
      // A day to answer, like every other problem on an order.
      const r = await client.query<{ id: string }>(
        `insert into exceptions (organization_id, order_id, reason_code, status, metadata, due_at)
         values ($1, $2, 'PACKING_PROBLEM', 'open', $3, now() + interval '24 hours') returning id`,
        [tenantId, orderId, JSON.stringify({ reason, note: note || null, workerId: input.workerId })]);
      return { problemId: r.rows[0]!.id, orderId };
    });
  }

  /** What must be scanned to pack an order. */
  private async expectedItems(tenantId: string, orderId: string): Promise<{ barcode: string; quantity: number }[]> {
    const rows = await withOrg(this.pool, tenantId, async (client) => {
      // Many stores label stock with the SKU instead of a barcode: a product
      // without a barcode is scanned by its SKU. Every item is still checked.
      const r = await client.query<{ barcode: string | null; quantity: number }>(
        `select coalesce(nullif(v.barcode, ''), v.sku) as barcode, ol.quantity
           from order_lines ol join variants v on v.id = ol.variant_id
          where ol.organization_id=$1 and ol.order_id=$2`,
        [tenantId, orderId],
      );
      return r.rows;
    });
    if (rows.length === 0) throw new WarehouseError("Order not found or has no lines.", 404);
    if (rows.some((e) => !e.barcode)) {
      throw new WarehouseError("A product on this order has no barcode or SKU, so it cannot be packed by scan.");
    }
    return rows.map((e) => ({ barcode: e.barcode!, quantity: e.quantity }));
  }

  /** Compares what was scanned so far, for an answer per scan. Saves nothing: sealing checks everything again. */
  async packCheck(tenantId: string, orderRef: string, scannedBarcodes: string[]): Promise<ScanMatch> {
    const ref = orderRef.trim();
    const orderId = (await this.resolveOrders(tenantId, [ref])).get(ref) ?? ref;
    assertUuid(orderId, "Order");
    return matchScans(await this.expectedItems(tenantId, orderId), scannedBarcodes);
  }

  /** Scans parcels at courier handover (MR-15). Packed orders are marked handed over. */
  async handover(
    tenantId: string,
    orderRefs: string[],
  ): Promise<{ handedOver: number; notPacked: string[]; cancelled: string[] }> {
    const resolved = await this.resolveOrders(tenantId, orderRefs);
    const orderIds = orderRefs.map((r) => resolved.get(r)).filter((id): id is string => !!id);
    const refOf = new Map([...resolved].map(([ref, id]) => [id, ref]));
    return withOrg(this.pool, tenantId, async (client) => {
      const updated = await client.query<{ order_id: string }>(
        `update pack_records set handed_over_at = now()
          where organization_id=$1 and order_id = any($2::uuid[]) and handed_over_at is null
            and not exists (select 1 from orders o where o.id = order_id and o.status = 'cancelled')
          returning order_id`,
        [tenantId, orderIds],
      );
      const handed = new Set(updated.rows.map((r) => r.order_id));
      const already = await client.query<{ order_id: string }>(
        `select order_id from pack_records
          where organization_id=$1 and order_id = any($2::uuid[])`,
        [tenantId, orderIds],
      );
      const packed = new Set(already.rows.map((r) => r.order_id));
      const cancelled = await client.query<{ id: string }>(
        "select id from orders where organization_id = $1 and id = any($2::uuid[]) and status = 'cancelled'", [tenantId, orderIds]);
      return {
        handedOver: handed.size,
        // Reported the way the person typed them (order numbers stay order numbers).
        notPacked: [
          ...orderRefs.filter((r) => !resolved.has(r)),
          ...orderIds.filter((id) => !packed.has(id)).map((id) => refOf.get(id) ?? id),
        ],
        // Packed, then cancelled: these stay here.
        cancelled: cancelled.rows.map((r) => refOf.get(r.id) ?? r.id),
      };
    });
  }

  /** Per-worker metrics (MR-16) for a period. */
  async workerMetrics(
    tenantId: string,
    period: { from: Date; to: Date },
    cutoff: string,
  ): Promise<
    {
      workerId: string;
      name: string | null;
      /** Pick actions recorded for this worker (one per line pick). */
      linesPicked: number;
      linesPerHour: number | null;
      packs: number;
      packErrors: number;
      packAccuracy: number | null;
      handoverCutoffCompliance: number | null;
    }[]
  > {
    return withOrg(this.pool, tenantId, async (client) => {
      const picks = await client.query<{ worker: string; picked_at: Date }>(
        `select worker_id as worker, picked_at from pick_events
          where organization_id=$1 and picked_at >= $2 and picked_at < $3`,
        [tenantId, period.from, period.to],
      );
      const packs = await client.query<{ worker: string; packed_at: Date; handed_over_at: Date | null }>(
        `select packed_by as worker, packed_at, handed_over_at from pack_records
          where organization_id=$1 and packed_at >= $2 and packed_at < $3`,
        [tenantId, period.from, period.to],
      );
      const errors = await client.query<{ worker: string; n: string }>(
        `select worker_id as worker, count(*)::text as n from pack_errors
          where organization_id=$1 and occurred_at >= $2 and occurred_at < $3
          group by worker_id`,
        [tenantId, period.from, period.to],
      );

      const workers = new Set<string>([
        ...picks.rows.map((r) => r.worker),
        ...packs.rows.map((r) => r.worker),
        ...errors.rows.map((r) => r.worker),
      ]);
      const errorsBy = new Map(errors.rows.map((r) => [r.worker, Number(r.n)]));
      const names = new Map(
        (
          await client.query<{ id: string; name: string }>(
            "select id, coalesce(full_name, email) as name from users where id = any($1::uuid[])",
            [[...workers].filter(Boolean)],
          )
        ).rows.map((r) => [r.id, r.name]),
      );

      return [...workers].sort().map((workerId) => {
        const myPicks = picks.rows.filter((r) => r.worker === workerId);
        const myPacks = packs.rows.filter((r) => r.worker === workerId);
        const packErrors = errorsBy.get(workerId) ?? 0;
        const attempts = myPacks.length + packErrors;
        const handed = myPacks.filter((p) => p.handed_over_at !== null);
        const onTime = handed.filter((p) =>
          handoverMetCutoff(p.packed_at, p.handed_over_at!, cutoff),
        );
        let linesPerHour: number | null = null;
        if (myPicks.length > 0) {
          const times = myPicks.map((p) => p.picked_at.getTime());
          linesPerHour = ratePerHour(
            myPicks.length,
            new Date(Math.min(...times)),
            new Date(Math.max(...times)),
          );
        }
        return {
          workerId,
          name: names.get(workerId) ?? null,
          linesPicked: myPicks.length,
          linesPerHour,
          packs: myPacks.length,
          packErrors,
          packAccuracy: attempts === 0 ? null : Math.round((myPacks.length / attempts) * 1000) / 1000,
          handoverCutoffCompliance:
            handed.length === 0 ? null : Math.round((onTime.length / handed.length) * 1000) / 1000,
        };
      });
    });
  }
}

/** What a typed order reference can mean: "1002" and "#1002" are the same Shopify order. */
export function orderRefForms(ref: string): string[] {
  return [ref, ref.startsWith("#") ? ref.slice(1) : `#${ref}`];
}

/** Whether an order is the one a typed reference names (its number, in either form, or its old OP- number). */
export function matchesOrderRef(
  order: { order_number: string; previous_order_number: string | null },
  ref: string,
): boolean {
  const forms = orderRefForms(ref);
  return forms.includes(order.order_number) || (order.previous_order_number !== null && forms.includes(order.previous_order_number));
}
