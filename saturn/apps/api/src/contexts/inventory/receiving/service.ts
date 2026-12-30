import { withOrg } from "../../../infrastructure/supabase/with-org";
import { randomUUID } from "node:crypto";

import type { Pool, PoolClient } from "pg";

import { StockService } from "../stock/service";
import type { MovementActor, StockBucket, StockStore } from "../stock/types";
import type { PurchaseOrderRecord, SourcingService } from "../suppliers/service";

export type ReceiptStatus = "received" | "released" | "voided";

export interface ReceiptLineRecord {
  id: string;
  tenantId: string;
  receiptId: string;
  variantId: string;
  sku: string;
  expectedQty: number | null;
  receivedQty: number;
  damagedQty: number;
  substitutionSku: string | null;
  releasedBinId: string | null;
  releasedQty: number;
}

export interface ReceiptRecord {
  id: string;
  tenantId: string;
  poId: string | null;
  locationId: string;
  status: ReceiptStatus;
  receivedAt: Date;
  releasedAt: Date | null;
  createdAt: Date;
}

export class ReceivingError extends Error {
  readonly statusCode: number;
  readonly code?: string;
  readonly problemParams?: Record<string, string>;
  constructor(message: string, statusCode = 422, code?: string, problemParams?: Record<string, string>) {
    super(message);
    this.name = "ReceivingError";
    this.statusCode = statusCode;
    if (code) this.code = code;
    if (problemParams) this.problemParams = problemParams;
  }
}

/**
 * Receiving, putaway and cycle counts.
 *
 * Every received unit lands in `incoming`: counted, but neither on hand nor
 * subtracted from what can be sold. Releasing it to `on_hand` needs a matching
 * SKU scan and a bin scan. Each step is one transaction, so a failure leaves
 * nothing half saved, and a repeated request (same key) changes nothing.
 */
export interface ReceiptInput {
  locationId: string;
  poId?: string | null;
  lines: {
    variantId: string;
    sku: string;
    expectedQty?: number | null;
    receivedQty: number;
    /** Arrived broken: kept on the receipt only, like a returned item that can't be sold. */
    damagedQty?: number;
    substitutionSku?: string | null;
  }[];
}
interface ReceiptResult {
  receipt: ReceiptRecord;
  lines: ReceiptLineRecord[];
  /** True when this request had already been saved. */
  replayed: boolean;
}

/** `quarantined` is where receipts were booked before 2027-01-03. */
const WAITING_BUCKETS: readonly StockBucket[] = ["incoming", "quarantined"];

const LINE_SELECT = `select rl.*, v.sku from receipt_lines rl join variants v on v.id = rl.variant_id`;

function toLine(row: Record<string, unknown>): ReceiptLineRecord {
  return {
    id: String(row.id),
    tenantId: String(row.organization_id),
    receiptId: String(row.receipt_id),
    variantId: String(row.variant_id),
    sku: String(row.sku),
    expectedQty: row.expected_qty === null ? null : Number(row.expected_qty),
    receivedQty: Number(row.received_qty),
    damagedQty: Number(row.damaged_qty),
    substitutionSku: (row.substitution_sku as string | null) ?? null,
    releasedBinId: (row.released_bin_id as string | null) ?? null,
    releasedQty: Number(row.released_qty),
  };
}

function toReceipt(row: Record<string, unknown>): ReceiptRecord {
  return {
    id: String(row.id),
    tenantId: String(row.organization_id),
    poId: row.po_id === null ? null : String(row.po_id),
    locationId: String(row.location_id),
    status: row.status as ReceiptStatus,
    receivedAt: new Date(row.received_at as string),
    releasedAt: row.released_at ? new Date(row.released_at as string) : null,
    createdAt: new Date(row.created_at as string),
  };
}

const usedKey = () =>
  new ReceivingError("This request was already used for something else. Reload the page and try again.", 409, "request-key-reused");

export class ReceivingService {
  constructor(
    private readonly deps: {
      pool: Pool;
      stock: StockService;
      store: StockStore;
      clock: { now(): Date };
      /** Counts arrivals on the purchase order, inside the same transaction. */
      orders?: Pick<SourcingService, "receiveLineWith" | "undoReceiveWith">;
    },
  ) {}

  async createReceipt(
    tenantId: string,
    input: ReceiptInput,
    actor: MovementActor | null,
    requestKey: string | null = null,
  ): Promise<ReceiptResult> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      await this.lockKey(client, tenantId, requestKey);
      const earlier = await this.byKey(client, tenantId, requestKey);
      if (earlier) {
        const same =
          earlier.receipt.locationId === input.locationId &&
          earlier.receipt.poId === (input.poId ?? null) &&
          earlier.lines.map((l) => `${l.variantId}:${l.receivedQty}`).sort().join() ===
            input.lines.map((l) => `${l.variantId}:${l.receivedQty}`).sort().join();
        if (!same) throw usedKey();
        return earlier;
      }
      return this.createReceiptWith(client, tenantId, input, actor, requestKey);
    });
  }

  /** Goods of one purchase order line arrived: the order, the receipt and the stock, together. */
  async receivePurchaseOrderLine(
    tenantId: string,
    input: { poId: string; poLineId: string; quantity: number; locationId: string },
    actor: MovementActor | null,
    requestKey: string | null = null,
  ): Promise<{ order: PurchaseOrderRecord; receiptId: string; replayed: boolean }> {
    const orders = this.orders();
    return withOrg(this.deps.pool, tenantId, async (client) => {
      await this.lockKey(client, tenantId, requestKey);
      const earlier = await this.byKey(client, tenantId, requestKey);
      const counted = await orders.receiveLineWith(client, tenantId, input, { onlyRead: earlier !== null });
      if (earlier) {
        const line = earlier.lines[0];
        if (
          earlier.receipt.poId !== input.poId || earlier.receipt.locationId !== input.locationId ||
          line?.variantId !== counted.line.variantId || line.receivedQty !== input.quantity
        ) {
          throw usedKey();
        }
        return { order: counted.order, receiptId: earlier.receipt.id, replayed: true };
      }
      const made = await this.createReceiptWith(
        client,
        tenantId,
        {
          locationId: input.locationId,
          poId: input.poId,
          lines: [{ variantId: counted.line.variantId, sku: "", expectedQty: counted.line.quantity, receivedQty: input.quantity }],
        },
        actor,
        requestKey,
        input.poLineId,
      );
      return { order: counted.order, receiptId: made.receipt.id, replayed: false };
    });
  }

  /**
   * Takes back a receipt entered by mistake, while none of it is on a shelf.
   * The receipt stays, marked; the ledger gets the opposite movements.
   */
  async voidReceipt(
    tenantId: string,
    receiptId: string,
    reason: string,
    actor: MovementActor | null,
  ): Promise<{ receipt: ReceiptRecord; replayed: boolean }> {
    const why = reason.trim();
    if (why.length < 3 || why.length > 500) {
      throw new ReceivingError("Write why this receipt is undone (3 to 500 characters).", 422, "receipt-void-reason");
    }
    return withOrg(this.deps.pool, tenantId, async (client) => {
      // The order first, then the receipt: receiving locks in the same order.
      const found = await client.query<{ po_id: string | null }>(
        "select po_id from receipts where organization_id = $1 and id = $2", [tenantId, receiptId]);
      if (!found.rows[0]) throw new ReceivingError("Receipt not found.", 404);
      const poId = found.rows[0].po_id;
      if (poId) {
        await client.query("select 1 from purchase_orders where organization_id = $1 and id = $2 for update", [tenantId, poId]);
      }
      const receipt = await this.lockReceipt(client, tenantId, receiptId);
      if (receipt.status === "voided") return { receipt, replayed: true };
      const lines = await client.query<Record<string, unknown> & { po_line_id: string | null }>(
        `${LINE_SELECT} where rl.organization_id = $1 and rl.receipt_id = $2 order by rl.id`, [tenantId, receiptId]);
      if (lines.rows.some((l) => Number(l.released_qty) > 0)) {
        throw new ReceivingError(
          "Part of this receipt is already on a shelf. Correct the stock with an adjustment instead.", 409, "receipt-already-shelved");
      }
      for (const row of lines.rows) {
        const line = toLine(row);
        if (line.receivedQty > 0) await this.takeWaiting(client, tenantId, receipt, line, line.receivedQty, "RECEIPT_VOID", actor);
        // An older receipt without the line's link counts only if the order says it counted it.
        const counted = poId && line.receivedQty > 0 && (row.po_line_id !== null || (await client.query(
          `select 1 from po_events e join po_lines l on l.id::text = e.payload->>'poLineId' and l.variant_id = $3
            where e.organization_id = $1 and e.po_id = $2 and e.event = 'received' and (e.payload->>'quantity')::int = $4
              and e.created_at between $5::timestamptz - interval '2 minutes' and $5::timestamptz + interval '2 minutes'`,
          [tenantId, poId, line.variantId, line.receivedQty, receipt.receivedAt])).rowCount! > 0);
        if (poId && counted) {
          await this.orders().undoReceiveWith(client, tenantId, {
            poId, poLineId: row.po_line_id, variantId: line.variantId, quantity: line.receivedQty, receiptId,
          });
        }
      }
      const done = await client.query<Record<string, unknown>>(
        `update receipts set status = 'voided', voided_at = $3, voided_by = $4, void_reason = $5
          where organization_id = $1 and id = $2 returning *`,
        [tenantId, receiptId, this.deps.clock.now(), actor?.type === "user" ? actor.id : null, why]);
      return { receipt: toReceipt(done.rows[0]!), replayed: false };
    });
  }

  private orders() {
    if (!this.deps.orders) throw new Error("ReceivingService was built without purchase orders.");
    return this.deps.orders;
  }

  /** Two copies of one request wait for each other, so the second finds the first one's result. */
  private async lockKey(client: PoolClient, tenantId: string, key: string | null): Promise<void> {
    if (key) await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`receiving:${tenantId}:${key}`]);
  }

  private async byKey(client: PoolClient, tenantId: string, key: string | null): Promise<ReceiptResult | null> {
    if (!key) return null;
    const receipt = await client.query<Record<string, unknown>>(
      "select * from receipts where organization_id = $1 and request_key = $2", [tenantId, key]);
    if (!receipt.rows[0]) return null;
    const lines = await client.query<Record<string, unknown>>(
      `${LINE_SELECT} where rl.organization_id = $1 and rl.receipt_id = $2`, [tenantId, receipt.rows[0].id]);
    return { receipt: toReceipt(receipt.rows[0]), lines: lines.rows.map(toLine), replayed: true };
  }

  private async lockReceipt(client: PoolClient, tenantId: string, receiptId: string): Promise<ReceiptRecord> {
    const r = await client.query<Record<string, unknown>>(
      "select * from receipts where organization_id = $1 and id = $2 for update", [tenantId, receiptId]);
    if (!r.rows[0]) throw new ReceivingError("Receipt not found.", 404);
    return toReceipt(r.rows[0]);
  }

  private async createReceiptWith(
    client: PoolClient,
    tenantId: string,
    input: ReceiptInput,
    actor: MovementActor | null,
    requestKey: string | null,
    poLineId: string | null = null,
  ): Promise<ReceiptResult> {
    if (input.lines.length === 0) {
      throw new ReceivingError("A receipt needs at least one line.");
    }
    for (const line of input.lines) {
      if (!Number.isInteger(line.receivedQty) || line.receivedQty < 0) {
        throw new ReceivingError("receivedQty must be a non-negative integer.");
      }
      if (!Number.isInteger(line.damagedQty ?? 0) || (line.damagedQty ?? 0) < 0) {
        throw new ReceivingError("damagedQty must be a non-negative integer.");
      }
    }
    const made = await client.query<Record<string, unknown>>(
      `insert into receipts (id, organization_id, po_id, location_id, status, received_at, request_key)
       values ($1,$2,$3,$4,'received',$5,$6) returning *`,
      [randomUUID(), tenantId, input.poId ?? null, input.locationId, this.deps.clock.now(), requestKey],
    );
    const receipt = toReceipt(made.rows[0]!);
    const lines: ReceiptLineRecord[] = [];
    for (const line of input.lines) {
      const r = await client.query<Record<string, unknown>>(
        `with made as (
           insert into receipt_lines
             (organization_id, receipt_id, variant_id, expected_qty, received_qty, damaged_qty, substitution_sku, po_line_id)
           values ($1,$2,$3,$4,$5,$6,$7,$8) returning *)
         select made.*, v.sku from made join variants v on v.id = made.variant_id`,
        [tenantId, receipt.id, line.variantId, line.expectedQty ?? null, line.receivedQty, line.damagedQty ?? 0,
          line.substitutionSku ?? null, poLineId],
      );
      if (!r.rows[0]) throw new ReceivingError("One of the products was not found.", 404);
      lines.push(toLine(r.rows[0]));
      if (line.receivedQty > 0) {
        await this.deps.stock.recordInTransaction(
          client,
          {
            variantId: line.variantId,
            locationId: input.locationId,
            bucket: "incoming",
            delta: line.receivedQty,
            reason: "RECEIPT",
            reference: receipt.id,
          },
          tenantId,
          actor,
        );
      }
    }
    return { receipt, lines, replayed: false };
  }

  /** Takes units of a receipt out of the bucket the ledger booked them in. */
  private async takeWaiting(
    client: PoolClient,
    tenantId: string,
    receipt: ReceiptRecord,
    line: ReceiptLineRecord,
    quantity: number,
    reason: string,
    actor: MovementActor | null,
  ): Promise<void> {
    const booked = await client.query<{ bucket: StockBucket; qty: number }>(
      `select bucket, sum(delta)::int as qty from stock_movements
        where organization_id = $1 and reference = $2 and variant_id = $3 and location_id = $4 and bucket = any($5)
        group by bucket`,
      [tenantId, receipt.id, line.variantId, receipt.locationId, WAITING_BUCKETS],
    );
    let left = quantity;
    for (const bucket of WAITING_BUCKETS) {
      const take = Math.min(left, Math.max(0, booked.rows.find((b) => b.bucket === bucket)?.qty ?? 0));
      if (take === 0) continue;
      await this.deps.stock.recordInTransaction(
        client,
        { variantId: line.variantId, locationId: receipt.locationId, bucket, delta: -take, reason, reference: receipt.id },
        tenantId,
        actor,
      );
      left -= take;
    }
    // Possible only for receipts saved before 2027-01-03, when a failure could
    // leave one half saved. Guessing would count goods twice.
    if (left > 0) {
      throw new ReceivingError(
        "The stock record of this receipt is incomplete. Count the goods and correct the stock with an adjustment.",
        409,
        "receipt-ledger-mismatch",
      );
    }
  }

  /** Receipt lines with units not on a shelf yet, oldest first (the release queue). */
  async pendingLines(tenantId: string): Promise<
    {
      receiptId: string;
      lineId: string;
      sku: string;
      waiting: number;
      shelved: number;
      locationName: string;
      poNumber: string | null;
      receivedAt: Date;
    }[]
  > {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const { rows } = await client.query(
        `select r.id as receipt_id, rl.id as line_id, v.sku, rl.received_qty - rl.released_qty as waiting,
                (select sum(x.released_qty) from receipt_lines x where x.receipt_id = r.id) as shelved,
                l.name as location_name, po.number as po_number, r.received_at
           from receipt_lines rl
           join receipts r on r.id = rl.receipt_id
           join variants v on v.id = rl.variant_id
           join locations l on l.id = r.location_id
           left join purchase_orders po on po.id = r.po_id
          where rl.organization_id = $1 and rl.received_qty > rl.released_qty and r.status <> 'voided'
          order by r.received_at asc limit 500`,
        [tenantId],
      );
      return rows.map((r) => ({
        receiptId: r.receipt_id,
        lineId: r.line_id,
        sku: r.sku,
        waiting: Number(r.waiting),
        shelved: Number(r.shelved),
        locationName: r.location_name,
        poNumber: r.po_number,
        receivedAt: r.received_at,
      }));
    });
  }

  async listReceipts(tenantId: string): Promise<ReceiptRecord[]> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query<Record<string, unknown>>(
        `select * from receipts where organization_id=$1 order by received_at desc`,
        [tenantId],
      );
      return r.rows.map(toReceipt);
    });
  }

  /**
   * Puts waiting units on a shelf: only then are they on hand. The SKU scan
   * must match the line and the bin must be where the goods arrived.
   */
  async releaseToBin(
    tenantId: string,
    input: {
      receiptId: string;
      lineId: string;
      scannedSku: string;
      binCode: string;
      quantity: number;
    },
    actor: MovementActor | null,
    requestKey: string | null = null,
  ): Promise<ReceiptLineRecord & { replayed: boolean }> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      // One release of a receipt at a time: the second sees what the first left.
      const receipt = await this.lockReceipt(client, tenantId, input.receiptId);
      const readLine = async () => {
        const r = await client.query<Record<string, unknown>>(
          `${LINE_SELECT} where rl.organization_id = $1 and rl.id = $2 and rl.receipt_id = $3`,
          [tenantId, input.lineId, input.receiptId]);
        if (!r.rows[0]) throw new ReceivingError("Receipt line not found.", 404);
        return toLine(r.rows[0]);
      };
      const line = await readLine();
      if (requestKey) {
        const earlier = await client.query<{ receipt_line_id: string; quantity: number }>(
          "select receipt_line_id, quantity from receipt_releases where organization_id = $1 and request_key = $2",
          [tenantId, requestKey]);
        const row = earlier.rows[0];
        if (row) {
          if (row.receipt_line_id !== line.id || row.quantity !== input.quantity) throw usedKey();
          return { ...line, replayed: true };
        }
      }
      if (receipt.status === "voided") {
        throw new ReceivingError("This receipt was undone.", 409, "receipt-voided");
      }
      if (line.sku !== input.scannedSku) {
        throw new ReceivingError(
          `SKU scan mismatch: expected ${line.sku}, scanned ${input.scannedSku}.`,
          422,
          "receipt-sku-mismatch",
          { expected: line.sku, scanned: input.scannedSku },
        );
      }
      if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
        throw new ReceivingError("quantity must be a positive integer.");
      }
      const remaining = line.receivedQty - line.releasedQty;
      if (input.quantity > remaining) {
        throw new ReceivingError(`Only ${remaining} unit(s) left to release on this line.`);
      }

      // The shelf has to be where the goods arrived: a shelf of another location
      // would move the stock there and leave the arrival waiting for good.
      const bin = await client.query<{ id: string }>(
        "select id from bins where organization_id = $1 and location_id = $2 and code = $3",
        [tenantId, receipt.locationId, input.binCode]);
      const binId = bin.rows[0]?.id;
      if (!binId) {
        throw new ReceivingError(`Bin ${input.binCode} not found.`, 404, "receipt-bin-not-found", { bin: input.binCode });
      }

      await this.takeWaiting(client, tenantId, receipt, line, input.quantity, "RECEIPT_RELEASE", actor);
      await this.deps.stock.recordInTransaction(
        client,
        {
          variantId: line.variantId,
          locationId: receipt.locationId,
          bucket: "on_hand",
          delta: input.quantity,
          reason: "RECEIPT_RELEASE",
          reference: receipt.id,
        },
        tenantId,
        actor,
      );
      await client.query(
        `insert into bin_stock (organization_id, bin_id, variant_id, quantity)
         values ($1,$2,$3,$4)
         on conflict (organization_id, bin_id, variant_id)
         do update set quantity = bin_stock.quantity + $4, updated_at = now()`,
        [tenantId, binId, line.variantId, input.quantity],
      );
      await client.query(
        `insert into receipt_releases (organization_id, receipt_id, receipt_line_id, bin_id, quantity, request_key, actor_type, actor_id)
         values ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [tenantId, receipt.id, line.id, binId, input.quantity, requestKey, actor?.type ?? null, actor?.id ?? null],
      );
      await client.query(
        "update receipt_lines set released_bin_id = $3, released_qty = released_qty + $4 where organization_id = $1 and id = $2",
        [tenantId, line.id, binId, input.quantity],
      );
      await client.query(
        `update receipts set status = 'released', released_at = now()
          where organization_id = $1 and id = $2
            and not exists (select 1 from receipt_lines where organization_id = $1 and receipt_id = $2 and released_qty < received_qty)`,
        [tenantId, receipt.id],
      );
      return { ...(await readLine()), replayed: false };
    });
  }

  /** Guided putaway: prefer a bin that already holds the SKU, else the
   * nearest free bin in the right zone, never a full one. */
  async suggestPutaway(
    tenantId: string,
    input: { variantId: string; locationId: string; zone?: string },
  ): Promise<{ binId: string; binCode: string; reason: string }> {
    const bins = await this.listBins(tenantId, input.locationId);
    if (bins.length === 0) {
      throw new ReceivingError("This location has no bins.", 404);
    }

    const sameSku = await withOrg(
      this.deps.pool,
      tenantId,
      async (client) => {
        const r = await client.query<{ bin_id: string }>(
          `select distinct bin_id from bin_stock
          where organization_id=$1 and variant_id=$2 and quantity > 0`,
          [tenantId, input.variantId],
        );
        return r.rows.map((row) => row.bin_id);
      },
    );

    for (const bin of bins) {
      if (sameSku.includes(bin.id)) {
        return {
          binId: bin.id,
          binCode: bin.code,
          reason: "already holds this SKU",
        };
      }
    }
    const zoneBins = input.zone
      ? bins.filter((b) => b.zone === input.zone)
      : bins;
    const free = (zoneBins.length > 0 ? zoneBins : bins).find(
      (b) => b.capacity === null || b.used < b.capacity,
    );
    if (!free) {
      throw new ReceivingError("Every bin in this location is full.", 409);
    }
    return {
      binId: free.id,
      binCode: free.code,
      reason: input.zone
        ? `nearest free bin in zone ${input.zone}`
        : "nearest free bin",
    };
  }

  private async findBin(
    tenantId: string,
    receiptId: string,
    code: string,
  ): Promise<{ id: string; locationId: string } | null> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query<{ id: string; location_id: string }>(
        `select b.id, b.location_id
           from bins b
           join receipts r on r.organization_id = b.organization_id and r.location_id = b.location_id
          where b.organization_id=$1 and r.id=$2 and b.code=$3`,
        [tenantId, receiptId, code],
      );
      const row = r.rows[0];
      return row ? { id: row.id, locationId: row.location_id } : null;
    });
  }

  private async listBins(
    tenantId: string,
    locationId: string,
  ): Promise<
    {
      id: string;
      code: string;
      zone: string | null;
      capacity: number | null;
      used: number;
    }[]
  > {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query<{
        id: string;
        code: string;
        zone: string | null;
        capacity: number | null;
        used: string;
      }>(
        `select b.id, b.code, b.zone, b.capacity,
                coalesce((select sum(bs.quantity) from bin_stock bs
                           where bs.organization_id=b.organization_id and bs.bin_id=b.id),0)::text as used
           from bins b where b.organization_id=$1 and b.location_id=$2
          order by b.code asc`,
        [tenantId, locationId],
      );
      return r.rows.map((row) => ({
        id: row.id,
        code: row.code,
        zone: row.zone,
        capacity: row.capacity,
        used: Number(row.used),
      }));
    });
  }
}

/**
 * ABC classification by value and velocity: `A` items are counted weekly,
 * `B` monthly, `C` quarterly.
 */
export function classifyAbc(
  rows: { valueMinor: number; unitsSold: number }[],
): "A" | "B" | "C" {
  const totalValue = rows.reduce((sum, r) => sum + r.valueMinor, 0);
  if (totalValue <= 0) return "C";
  const sorted = [...rows].sort((a, b) => b.valueMinor - a.valueMinor);
  let cumulative = 0;
  for (const row of sorted) {
    cumulative += row.valueMinor;
    if (cumulative / totalValue <= 0.8) return "A";
  }
  const totalUnits = rows.reduce((sum, r) => sum + r.unitsSold, 0);
  const highVelocity = rows.filter((r) => r.unitsSold > 0).length;
  if (totalUnits > 0 && highVelocity / rows.length > 0.5) return "B";
  return "C";
}
