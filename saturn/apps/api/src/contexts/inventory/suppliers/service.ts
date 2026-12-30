import { withOrg } from "../../../infrastructure/supabase/with-org";
import { businessCurrencyOf, NotBusinessCurrencyError } from "../../platform/company/business-currency";
import { keysetClause, type KeysetFilter } from "../../platform/platform/service";
import { randomUUID } from "node:crypto";

import type { Pool, PoolClient } from "pg";

export type PoStatus =
  | "draft"
  | "pending_approval"
  | "sent"
  | "acknowledged"
  | "confirmed"
  | "partially_shipped"
  | "shipped"
  | "in_transit"
  | "arrived"
  | "partially_received"
  | "received"
  | "closed"
  | "cancelled"
  | "exception";

export class SourcingError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 422) {
    super(message);
    this.name = "SourcingError";
    this.statusCode = statusCode;
  }
}

/** A PO takes goods only once sent to the supplier and until fully received. */
const NOT_RECEIVABLE: ReadonlySet<PoStatus> = new Set<PoStatus>([
  "draft",
  "pending_approval",
  "received",
  "closed",
  "cancelled",
]);

const PO_TRANSITIONS: Record<PoStatus, PoStatus[]> = {
  draft: ["pending_approval", "cancelled"],
  pending_approval: ["sent", "cancelled"],
  sent: ["acknowledged", "cancelled", "exception"],
  acknowledged: ["confirmed", "exception"],
  confirmed: ["partially_shipped", "shipped", "exception"],
  partially_shipped: ["shipped", "exception"],
  shipped: ["in_transit", "exception"],
  in_transit: ["arrived", "exception"],
  arrived: ["partially_received", "received", "exception"],
  partially_received: ["received", "exception"],
  received: ["closed"],
  closed: [],
  cancelled: [],
  exception: ["cancelled"],
};

export interface SupplierRecord {
  id: string;
  tenantId: string;
  createdAt: Date;
  name: string;
  contactName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  leadTimeDays: number;
  actualLeadTimeDays: number;
  moq: number;
  paymentTermsDays: number;
  documentsChecklist: Record<string, boolean>;
  isBackup: boolean;
}

export interface PurchaseOrderRecord {
  id: string;
  tenantId: string;
  supplierId: string;
  number: string;
  status: PoStatus;
  currency: string;
  totalMinor: number;
  expectedAt: Date | null;
  createdBy: string | null;
  approvedBy: string | null;
  sentAt: Date | null;
  acknowledgedAt: Date | null;
  createdAt: Date;
}

export interface PoLineRecord {
  id: string;
  tenantId: string;
  poId: string;
  variantId: string;
  quantity: number;
  unitCostMinor: number;
  receivedQty: number;
  /** Present when the line was read with its variant (purchase order detail). */
  sku?: string | null;
}

/**
 * Suppliers, purchase orders and the reorder engine (roadmap Sprint 9).
 *
 * The reorder point uses a recency-weighted demand average so a recent
 * spike moves the estimate more than a flat average would.
 */
export class SourcingService {
  constructor(
    private readonly deps: {
      pool: Pool;
      clock: { now(): Date };
      /** POs above this amount need approval. */
      approvalThresholdMinor?: number;
      /** Half-life in days for the recency-weighted demand average. */
      demandHalfLifeDays?: number;
    },
  ) {}

  // ---- Suppliers -----------------------------------------------------------

  async createSupplier(
    tenantId: string,
    input: {
      name: string;
      contactName?: string | null;
      contactEmail?: string | null;
      contactPhone?: string | null;
      leadTimeDays?: number;
      moq?: number;
      paymentTermsDays?: number;
      documentsChecklist?: Record<string, boolean>;
    },
  ): Promise<SupplierRecord> {
    if (input.name.trim() === "") throw new SourcingError("Enter the supplier's name.");
    for (const [field, value] of [["leadTimeDays", input.leadTimeDays], ["moq", input.moq], ["paymentTermsDays", input.paymentTermsDays]] as const) {
      if (value !== undefined && (!Number.isInteger(value) || value < 0)) {
        throw new SourcingError(`${field} must be a whole number, zero or more.`);
      }
    }
    input = { ...input, name: input.name.trim() };
    const id = randomUUID();
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query<Record<string, unknown>>(
        `insert into suppliers
           (id, organization_id, name, contact_name, contact_email, contact_phone,
            lead_time_days, moq, payment_terms_days, documents_checklist)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning *`,
        [
          id,
          tenantId,
          input.name,
          input.contactName ?? null,
          input.contactEmail ?? null,
          input.contactPhone ?? null,
          input.leadTimeDays ?? 0,
          input.moq ?? 1,
          input.paymentTermsDays ?? 0,
          JSON.stringify(input.documentsChecklist ?? {}),
        ],
      );
      return this.toSupplier(r.rows[0]!);
    });
  }

  async listSuppliers(
    tenantId: string,
    filter: KeysetFilter = {},
  ): Promise<SupplierRecord[]> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const conditions = ["organization_id = $1"];
      const params: unknown[] = [tenantId];
      const limitClause = keysetClause(filter, conditions, params);
      const r = await client.query<Record<string, unknown>>(
        `select * from suppliers where ${conditions.join(" and ")}
          order by created_at desc, id desc${limitClause}`,
        params,
      );
      return r.rows.map((row) => this.toSupplier(row));
    });
  }

  /**
   * Links products to a supplier by their SKUs (what people type). Already
   * linked SKUs are skipped; unknown ones are reported back.
   */
  async linkProducts(
    tenantId: string,
    supplierId: string,
    skus: string[],
  ): Promise<{ linked: number; alreadyLinked: number; notFound: string[] }> {
    const wanted = [...new Set(skus.map((s) => s.trim()).filter(Boolean))].slice(0, 500);
    if (wanted.length === 0) throw new SourcingError("Enter at least one SKU.");
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const supplier = await client.query("select 1 from suppliers where organization_id=$1 and id=$2", [tenantId, supplierId]);
      if (supplier.rowCount === 0) throw new SourcingError("Supplier not found.", 404);
      const variants = await client.query<{ id: string; sku: string; linked: boolean }>(
        `select v.id, v.sku,
                exists (select 1 from supplier_skus ss where ss.organization_id = v.organization_id
                         and ss.supplier_id = $2 and ss.variant_id = v.id) as linked
           from variants v where v.organization_id = $1 and v.sku = any($3::text[])`,
        [tenantId, supplierId, wanted],
      );
      const toLink = variants.rows.filter((v) => !v.linked);
      if (toLink.length > 0) {
        await client.query(
          `insert into supplier_skus (organization_id, supplier_id, variant_id, supplier_sku)
           select $1, $2, unnest($3::uuid[]), unnest($4::text[])`,
          [tenantId, supplierId, toLink.map((v) => v.id), toLink.map((v) => v.sku)],
        );
      }
      return {
        linked: toLink.length,
        alreadyLinked: variants.rows.length - toLink.length,
        notFound: wanted.filter((s) => !variants.rows.some((v) => v.sku === s)),
      };
    });
  }

  async mapSupplierSku(
    tenantId: string,
    input: {
      supplierId: string;
      variantId: string;
      supplierSku: string;
      packSize?: number;
      isBackup?: boolean;
    },
  ): Promise<{
    id: string;
    supplierId: string;
    variantId: string;
    supplierSku: string;
    packSize: number;
  }> {
    const id = randomUUID();
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query<Record<string, unknown>>(
        `insert into supplier_skus
           (id, organization_id, supplier_id, variant_id, supplier_sku, pack_size, is_backup)
         values ($1,$2,$3,$4,$5,$6,$7) returning *`,
        [
          id,
          tenantId,
          input.supplierId,
          input.variantId,
          input.supplierSku,
          input.packSize ?? 1,
          input.isBackup ?? false,
        ],
      );
      const row = r.rows[0]!;
      return {
        id: String(row.id),
        supplierId: String(row.supplier_id),
        variantId: String(row.variant_id),
        supplierSku: String(row.supplier_sku),
        packSize: Number(row.pack_size),
      };
    });
  }

  // ---- Reorder engine ------------------------------------------------------

  /**
   * Reorder point = recency-weighted average daily demand × lead time +
   * safety stock.
   */
  reorderPoint(input: {
    sales: { date: Date; quantity: number }[];
    leadTimeDays: number;
    safetyStock: number;
    halfLifeDays?: number;
  }): { averageDailyDemand: number; reorderPoint: number } {
    const halfLife = input.halfLifeDays ?? this.deps.demandHalfLifeDays ?? 7;
    const now = this.deps.clock.now().getTime();
    let weighted = 0;
    let weightSum = 0;
    for (const sale of input.sales) {
      const ageDays = Math.max(
        0,
        (now - new Date(sale.date).getTime()) / (24 * 3600 * 1000),
      );
      const weight = Math.pow(0.5, ageDays / halfLife);
      weighted += sale.quantity * weight;
      weightSum += weight;
    }
    const averageDailyDemand = weightSum === 0 ? 0 : weighted / weightSum;
    return {
      averageDailyDemand,
      reorderPoint: Math.ceil(
        averageDailyDemand * input.leadTimeDays + input.safetyStock,
      ),
    };
  }

  /** Draft purchase orders grouped by supplier, respecting MOQ and pack
   * size. Nothing below the MOQ is suggested. */
  async reorderSuggestions(
    tenantId: string,
    input: { locationId?: string; safetyStockDays?: number },
  ): Promise<
    {
      supplierId: string;
      supplierName: string;
      lines: {
        variantId: string;
        sku: string;
        quantity: number;
        unitCostMinor: number;
        reason: string;
        available?: number;
        reorderPoint?: number;
      }[];
      totalMinor: number;
    }[]
  > {
    const halfLife = this.deps.demandHalfLifeDays ?? 7;
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const suppliers = await client.query<{
        id: string;
        name: string;
        lead_time_days: number;
        moq: number;
      }>(
        `select id, name, lead_time_days, moq from suppliers
          where organization_id=$1 and not is_backup`,
        [tenantId],
      );

      const stock = await client.query<{
        variant_id: string;
        sku: string;
        on_hand: string;
        reserved: string;
        supplier_id: string | null;
        supplier_sku: string | null;
        pack_size: number | null;
        unit_cost_minor: string | null;
      }>(
        `select v.id as variant_id, v.sku,
                coalesce((select sum(sb.quantity) from stock_balances sb
                           where sb.organization_id=v.organization_id and sb.variant_id=v.id
                             and sb.bucket='on_hand'),0)::text as on_hand,
                coalesce((select sum(sb.quantity) from stock_balances sb
                           where sb.organization_id=v.organization_id and sb.variant_id=v.id
                             and sb.bucket='reserved'),0)::text as reserved,
                ss.supplier_id, ss.supplier_sku, ss.pack_size,
                -- Average past purchase price, else the product's recorded cost (first order).
                coalesce(
                  (select avg(pl.unit_cost_minor) from po_lines pl
                     join purchase_orders po on po.id=pl.po_id and po.organization_id=pl.organization_id
                    where pl.organization_id=v.organization_id and pl.variant_id=v.id),
                  (select vc.unit_cost_minor from variant_costs vc
                    where vc.organization_id=v.organization_id and vc.variant_id=v.id and vc.effective_from <= now()
                    order by vc.effective_from desc limit 1)
                )::text as unit_cost_minor
           from variants v
           left join supplier_skus ss on ss.variant_id=v.id and ss.organization_id=v.organization_id
             and not ss.is_backup
          where v.organization_id=$1`,
        [tenantId],
      );

      const sales = await client.query<{
        variant_id: string;
        date: Date;
        quantity: string;
      }>(
        `select ol.variant_id, o.created_at as date, sum(ol.quantity)::text as quantity
           from order_lines ol join orders o on o.id=ol.order_id and o.organization_id=ol.organization_id
          where ol.organization_id=$1 and o.created_at > now() - interval '60 days'
          group by ol.variant_id, o.created_at`,
        [tenantId],
      );

      const salesByVariant = new Map<
        string,
        { date: Date; quantity: number }[]
      >();
      for (const row of sales.rows) {
        const list = salesByVariant.get(row.variant_id) ?? [];
        list.push({ date: row.date, quantity: Number(row.quantity) });
        salesByVariant.set(row.variant_id, list);
      }

      const safetyStockDays = input.safetyStockDays ?? 14;
      const grouped = new Map<
        string,
        {
          supplierId: string;
          supplierName: string;
          lines: {
            variantId: string;
            sku: string;
            quantity: number;
            unitCostMinor: number;
            reason: string;
            available?: number;
            reorderPoint?: number;
          }[];
          totalMinor: number;
        }
      >();

      for (const row of stock.rows) {
        if (!row.supplier_id) continue;
        const supplier = suppliers.rows.find((s) => s.id === row.supplier_id);
        if (!supplier) continue;
        const { reorderPoint } = this.reorderPoint({
          sales: salesByVariant.get(row.variant_id) ?? [],
          leadTimeDays: supplier.lead_time_days,
          safetyStock: Math.round(
            (Number(row.on_hand) || 0) * 0 + safetyStockDays * 0.5,
          ),
          halfLifeDays: halfLife,
        });
        const available = Number(row.on_hand) - Number(row.reserved);
        if (available >= reorderPoint) continue;

        const needed = Math.max(reorderPoint - available, 0);
        const packSize = row.pack_size ?? 1;
        const moq = supplier.moq;
        let quantity = Math.ceil(needed / packSize) * packSize;
        if (quantity < moq) quantity = 0; // below MOQ — never suggested
        if (quantity === 0) continue;

        const unitCostMinor = Math.round(Number(row.unit_cost_minor ?? 0));
        const entry = grouped.get(supplier.id) ?? {
          supplierId: supplier.id,
          supplierName: supplier.name,
          lines: [],
          totalMinor: 0,
        };
        entry.lines.push({
          variantId: row.variant_id,
          sku: row.sku,
          quantity,
          unitCostMinor,
          reason: `on hand ${available} below reorder point ${reorderPoint}`,
          available,
          reorderPoint,
        });
        entry.totalMinor += quantity * unitCostMinor;
        grouped.set(supplier.id, entry);
      }

      return [...grouped.values()];
    });
  }

  // ---- Purchase orders -----------------------------------------------------

  async createPurchaseOrder(
    tenantId: string,
    input: {
      supplierId: string;
      lines: { variantId: string; quantity: number; unitCostMinor: number }[];
      expectedAt?: Date | null;
      createdBy?: string | null;
      /** Optional: if sent, it must be the business currency (a PO is always in it). */
      currency?: unknown;
    },
  ): Promise<PurchaseOrderRecord> {
    if (input.lines.length === 0) {
      throw new SourcingError("A purchase order needs at least one line.");
    }
    for (const line of input.lines) {
      if (!Number.isInteger(line.quantity) || line.quantity < 1) {
        throw new SourcingError("Each line needs a quantity of at least 1.");
      }
      if (!Number.isInteger(line.unitCostMinor) || line.unitCostMinor < 0) {
        throw new SourcingError("A unit cost can't be negative.");
      }
    }
    const totalMinor = input.lines.reduce(
      (sum, l) => sum + l.quantity * l.unitCostMinor,
      0,
    );
    const threshold = this.deps.approvalThresholdMinor ?? 0;
    const status: PoStatus =
      totalMinor > threshold ? "pending_approval" : "draft";
    const id = randomUUID();
    const number = `PO-${Date.now().toString().slice(-6)}`;

    return withOrg(this.deps.pool, tenantId, async (client) => {
      // A purchase order and its line costs are in the business currency.
      const currency = await businessCurrencyOf(client, tenantId);
      if (input.currency !== undefined && input.currency !== null) {
        const asked = typeof input.currency === "string" ? input.currency.trim().toUpperCase() : String(input.currency);
        if (asked !== currency) throw new NotBusinessCurrencyError(asked, currency, "Purchase orders");
      }
      const r = await client.query<Record<string, unknown>>(
        `insert into purchase_orders
           (id, organization_id, supplier_id, number, status, currency, total_minor, expected_at, created_by)
         values ($1,$2,$3,$4,$5,$9,$6,$7,$8) returning *`,
        [
          id,
          tenantId,
          input.supplierId,
          number,
          status,
          totalMinor,
          input.expectedAt ?? null,
          input.createdBy ?? null,
          currency,
        ],
      );
      for (const line of input.lines) {
        await client.query(
          `insert into po_lines (organization_id, po_id, variant_id, quantity, unit_cost_minor)
           values ($1,$2,$3,$4,$5)`,
          [tenantId, id, line.variantId, line.quantity, line.unitCostMinor],
        );
      }
      await client.query(
        `insert into po_events (organization_id, po_id, event, payload)
         values ($1,$2,'created',$3)`,
        [tenantId, id, JSON.stringify({ totalMinor, status })],
      );
      return this.toPurchaseOrder(r.rows[0]!);
    });
  }

  async getPurchaseOrder(
    tenantId: string,
    poId: string,
  ): Promise<{ order: PurchaseOrderRecord; lines: PoLineRecord[] }> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query<Record<string, unknown>>(
        `select * from purchase_orders where organization_id=$1 and id=$2`,
        [tenantId, poId],
      );
      if (!r.rows[0]) throw new SourcingError("Purchase order not found.", 404);
      const lines = await client.query<Record<string, unknown>>(
        `select pl.*, v.sku from po_lines pl left join variants v on v.id = pl.variant_id
          where pl.organization_id=$1 and pl.po_id=$2 order by pl.created_at asc`,
        [tenantId, poId],
      );
      return {
        order: this.toPurchaseOrder(r.rows[0]),
        lines: lines.rows.map((row) => this.toPoLine(row)),
      };
    });
  }

  async listPurchaseOrders(
    tenantId: string,
    filter: {
      status?: string;
      limit?: number;
      cursor?: { createdAt: string; id: string } | null;
    } = {},
  ): Promise<PurchaseOrderRecord[]> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const conditions = ["organization_id = $1"];
      const params: unknown[] = [tenantId];
      if (filter.status) {
        params.push(filter.status);
        conditions.push(`status = $${params.length}`);
      }
      const limitClause = keysetClause(
        { limit: filter.limit, cursor: filter.cursor ?? null },
        conditions,
        params,
      );
      const r = await client.query<Record<string, unknown>>(
        `select * from purchase_orders where ${conditions.join(" and ")}
          order by created_at desc, id desc${limitClause}`,
        params,
      );
      return r.rows.map((row) => this.toPurchaseOrder(row));
    });
  }

  /** Moves a PO along its lifecycle; every change is recorded in
   * `po_events`. */
  async transition(
    tenantId: string,
    poId: string,
    status: PoStatus,
    actor: { id: string } | null,
  ): Promise<PurchaseOrderRecord> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const current = await client.query<{ status: string }>(
        `select status from purchase_orders where organization_id=$1 and id=$2`,
        [tenantId, poId],
      );
      const row = current.rows[0];
      if (!row) throw new SourcingError("Purchase order not found.", 404);
      const from = row.status as PoStatus;
      if (!PO_TRANSITIONS[from].includes(status)) {
        throw new SourcingError(
          `Cannot move a purchase order from ${from} to ${status}.`,
        );
      }
      const updated = await client.query<Record<string, unknown>>(
        `update purchase_orders set status=$3, updated_at=now(),
                approved_by = case when $3='sent' then $4 else approved_by end,
                sent_at = case when $3='sent' then now() else sent_at end,
                acknowledged_at = case when $3='acknowledged' then now() else acknowledged_at end,
                closed_at = case when $3='closed' then now() else closed_at end
          where organization_id=$1 and id=$2 returning *`,
        [tenantId, poId, status, actor?.id ?? null],
      );
      await client.query(
        `insert into po_events (organization_id, po_id, event, payload)
         values ($1,$2,$3,$4)`,
        [tenantId, poId, status, JSON.stringify({ from, to: status })],
      );
      return this.toPurchaseOrder(updated.rows[0]!);
    });
  }

  /** Records a receipt against a PO line and moves the PO's status. */
  /**
   * Counts arrived units on an order line, inside the caller's transaction
   * (the receipt and the stock belong to it too). `onlyRead` answers a
   * repeated request: nothing is checked or counted again.
   */
  async receiveLineWith(
    client: PoolClient,
    tenantId: string,
    input: { poId: string; poLineId: string; quantity: number },
    options: { onlyRead?: boolean } = {},
  ): Promise<{ order: PurchaseOrderRecord; line: { variantId: string; quantity: number } }> {
    if (!Number.isInteger(input.quantity) || input.quantity < 1) {
      throw new SourcingError("Enter how many arrived: a whole number of at least 1.");
    }
    const po = await client.query<Record<string, unknown> & { status: PoStatus }>(
      `select * from purchase_orders where organization_id=$1 and id=$2 for update`,
      [tenantId, input.poId],
    );
    const order = po.rows[0];
    if (!order) throw new SourcingError("Purchase order not found.", 404);
    const found = await client.query<{ variant_id: string; quantity: number; received_qty: number }>(
      `select variant_id, quantity, received_qty from po_lines where organization_id=$1 and id=$2 and po_id=$3`,
      [tenantId, input.poLineId, input.poId],
    );
    const row = found.rows[0];
    if (!row) throw new SourcingError("PO line not found.", 404);
    const line = { variantId: row.variant_id, quantity: row.quantity };
    if (options.onlyRead) return { order: this.toPurchaseOrder(order), line };
    if (NOT_RECEIVABLE.has(order.status)) {
      throw new SourcingError(
        `Goods can't be received on a purchase order that is ${order.status.replace("_", " ")}.`,
        409,
      );
    }
    const received = row.received_qty + input.quantity;
    if (received > row.quantity) {
      throw new SourcingError(
        `Receiving ${received} unit(s) would exceed the ${row.quantity} ordered on this line.`,
      );
    }
    await client.query(
      `update po_lines set received_qty=$3 where organization_id=$1 and id=$2`,
      [tenantId, input.poLineId, received],
    );
    await this.poEvent(client, tenantId, input.poId, "received", {
      poLineId: input.poLineId,
      quantity: input.quantity,
      fromStatus: order.status,
    });
    return { order: await this.countArrivals(client, tenantId, input.poId, order.status), line };
  }

  /** The opposite of receiving, for a receipt that is being undone. */
  async undoReceiveWith(
    client: PoolClient,
    tenantId: string,
    input: { poId: string; poLineId: string | null; variantId: string; quantity: number; receiptId: string },
  ): Promise<void> {
    const po = await client.query<{ status: PoStatus }>(
      `select status from purchase_orders where organization_id=$1 and id=$2 for update`,
      [tenantId, input.poId],
    );
    const status = po.rows[0]?.status;
    if (!status) throw new SourcingError("Purchase order not found.", 404);
    if (status === "closed" || status === "cancelled") {
      throw new SourcingError(`This purchase order is ${status}: its receipts can't be undone.`, 409);
    }
    // Receipts from before the link was kept have only the product.
    const lines = await client.query<{ id: string; received_qty: number }>(
      `select id, received_qty from po_lines
        where organization_id=$1 and po_id=$2 and ($3::uuid is null or id=$3) and variant_id=$4 order by id`,
      [tenantId, input.poId, input.poLineId, input.variantId],
    );
    const line = lines.rows[0];
    if (lines.rows.length !== 1 || !line || line.received_qty < input.quantity) {
      throw new SourcingError("The purchase order no longer matches this receipt, so it can't be undone.", 409);
    }
    await client.query(
      `update po_lines set received_qty = received_qty - $3 where organization_id=$1 and id=$2`,
      [tenantId, line.id, input.quantity],
    );
    await this.poEvent(client, tenantId, input.poId, "receipt_voided", {
      poLineId: line.id,
      quantity: input.quantity,
      receiptId: input.receiptId,
    });
    const before = await client.query<{ status: PoStatus }>(
      `select payload->>'fromStatus' as status from po_events
        where organization_id=$1 and po_id=$2 and event='received'
          and payload->>'fromStatus' not in ('partially_received', 'received')
        order by created_at desc limit 1`,
      [tenantId, input.poId],
    );
    await this.countArrivals(client, tenantId, input.poId, before.rows[0]?.status ?? "arrived");
  }

  private async poEvent(client: PoolClient, tenantId: string, poId: string, event: string, payload: object): Promise<void> {
    await client.query(
      `insert into po_events (organization_id, po_id, event, payload) values ($1,$2,$3,$4)`,
      [tenantId, poId, event, JSON.stringify(payload)],
    );
  }

  /** Sets the order's status from what its lines received; `none` when nothing did. */
  private async countArrivals(client: PoolClient, tenantId: string, poId: string, none: PoStatus): Promise<PurchaseOrderRecord> {
    const updated = await client.query<Record<string, unknown>>(
      `update purchase_orders set updated_at=now(), status = (
          select case when sum(received_qty) >= sum(quantity) then 'received'
                      when sum(received_qty) > 0 then 'partially_received' else $3 end
            from po_lines where organization_id=$1 and po_id=$2)
        where organization_id=$1 and id=$2 returning *`,
      [tenantId, poId, none],
    );
    if (!updated.rows[0]) throw new SourcingError("You can't change this purchase order.", 403);
    return this.toPurchaseOrder(updated.rows[0]);
  }

  private toSupplier(row: Record<string, unknown>): SupplierRecord {
    return {
      id: String(row.id),
      tenantId: String(row.organization_id),
      createdAt: new Date(row.created_at as string),
      name: String(row.name),
      contactName: (row.contact_name as string | null) ?? null,
      contactEmail: (row.contact_email as string | null) ?? null,
      contactPhone: (row.contact_phone as string | null) ?? null,
      leadTimeDays: Number(row.lead_time_days),
      actualLeadTimeDays: Number(row.actual_lead_time_days),
      moq: Number(row.moq),
      paymentTermsDays: Number(row.payment_terms_days),
      documentsChecklist: (row.documents_checklist ?? {}) as Record<
        string,
        boolean
      >,
      isBackup: Boolean(row.is_backup),
    };
  }

  private toPurchaseOrder(row: Record<string, unknown>): PurchaseOrderRecord {
    return {
      id: String(row.id),
      tenantId: String(row.organization_id),
      supplierId: String(row.supplier_id),
      number: String(row.number),
      status: row.status as PoStatus,
      currency: String(row.currency),
      totalMinor: Number(row.total_minor),
      expectedAt: row.expected_at ? new Date(row.expected_at as string) : null,
      createdBy: (row.created_by as string | null) ?? null,
      approvedBy: (row.approved_by as string | null) ?? null,
      sentAt: row.sent_at ? new Date(row.sent_at as string) : null,
      acknowledgedAt: row.acknowledged_at
        ? new Date(row.acknowledged_at as string)
        : null,
      createdAt: new Date(row.created_at as string),
    };
  }

  private toPoLine(row: Record<string, unknown>): PoLineRecord {
    return {
      id: String(row.id),
      tenantId: String(row.organization_id),
      poId: String(row.po_id),
      variantId: String(row.variant_id),
      quantity: Number(row.quantity),
      unitCostMinor: Number(row.unit_cost_minor),
      receivedQty: Number(row.received_qty),
      ...(row.sku !== undefined ? { sku: row.sku === null ? null : String(row.sku) } : {}),
    };
  }
}
