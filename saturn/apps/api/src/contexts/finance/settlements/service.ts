import { withOrg } from "../../../infrastructure/supabase/with-org";
import { normalizeCurrency } from "@saturn/shared";
import { createHash } from "node:crypto";

import type { Pool } from "pg";

export type DeductionType =
  "delivery_fee" | "return_fee" | "cod_commission" | "storage" | "other";

export const DEDUCTION_TYPES: DeductionType[] = [
  "delivery_fee",
  "return_fee",
  "cod_commission",
  "storage",
  "other",
];

export interface SettlementLine {
  trackingNumber: string;
  amountMinor: number;
  /** As the statement says; null when it names none (the matched order's, else the business currency). */
  currency: string | null;
  deductionType?: DeductionType;
  deductionMinor?: number;
  /** Order number or store reference, when the statement has one. */
  orderRef?: string;
}

export interface SettlementParser {
  carrier: string;
  /** Returns the lines in a file, or null when this carrier is not the
   * file's format. */
  parse(content: string): SettlementLine[] | null;
}

/** CSV settlement format shared by the pilot couriers. */
/** Splits one CSV row, keeping quoted cells ("1,250.50") whole. */
function splitCsv(line: string): string[] {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === "," || ch === ";" || ch === "\t")) {
      cells.push(cell.trim());
      cell = "";
    } else cell += ch;
  }
  cells.push(cell.trim());
  return cells;
}

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]+/g, " ").trim();

/** Column names courier statements use (English and Arabic), normalised. */
const ALIASES = {
  tracking: ["tracking", "tracking number", "tracking no", "awb", "waybill", "رقم التتبع", "رقم الشحنة", "البوليصة"],
  orderRef: ["order", "order ref", "order reference", "business reference", "reference", "رقم الطلب", "المرجع"],
  cod: ["cod", "cod amount", "collected", "collected amount", "cash collected", "المبلغ المحصل", "التحصيل", "قيمة التحصيل"],
  shipping: ["shipping", "shipping fee", "shipping fees", "delivery fee", "delivery fees", "مصاريف الشحن", "رسوم الشحن"],
  codFee: ["cod fee", "cod fees", "cod commission", "collection fee", "عمولة التحصيل", "رسوم التحصيل"],
  returnFee: ["return fee", "return fees", "rto fee", "رسوم المرتجع"],
} as const;

/** Money in pounds ("1,250.50", "EGP 90") → piastres; null when not a number. */
function poundsToMinor(raw: string | undefined): number | null {
  const clean = (raw ?? "").replace(/(EGP|LE|ج\.?م|جنيه|\s)/gi, "").replace(/,(?=\d{3}\b)/g, "");
  if (clean === "" || clean === "-") return 0;
  return /^-?\d+(\.\d{1,2})?$/.test(clean) ? Math.round(Number(clean) * 100) : null;
}

/**
 * Parser for courier statements. Understands two shapes:
 *
 * - the courier's own export (Bosta-style): one row per parcel with columns
 *   such as Tracking Number, COD, Shipping Fees, COD Fees, Return Fees — in
 *   pounds, English or Arabic headers; each fee becomes its own line;
 * - SATURN's simple format: tracking, amount (piastres), currency,
 *   deduction_type, deduction_amount.
 *
 * Returns null when the file has no tracking column.
 */
export function csvSettlementParser(carrier: string): SettlementParser {
  return {
    carrier,
    parse(content: string): SettlementLine[] | null {
      const lines = content.replace(/^\uFEFF/, "").trim().split(/\r?\n/);
      if (lines.length === 0) return null;
      const header = splitCsv(lines[0]!).map(norm);
      const find = (names: readonly string[]) => header.findIndex((h) => names.includes(h));
      const out: SettlementLine[] = [];

      // SATURN's simple format (amounts already in piastres).
      const simpleAmount = header.findIndex((h) => h === "amount" || h === "net");
      const tracking = find(ALIASES.tracking);
      if (tracking === -1) return null;
      if (simpleAmount !== -1) {
        const currencyIndex = header.indexOf("currency");
        const deductionIndex = header.indexOf("deduction type");
        const deductionAmountIndex = header.indexOf("deduction amount");
        for (const line of lines.slice(1)) {
          const cols = splitCsv(line);
          const trackingNumber = cols[tracking] ?? "";
          if (!trackingNumber) continue;
          const amount = parseInt(cols[simpleAmount] || "0", 10);
          const deduction = deductionIndex === -1 ? "" : (cols[deductionIndex] ?? "");
          out.push({
            trackingNumber,
            amountMinor: Number.isFinite(amount) ? amount : 0,
            currency: normalizeCurrency(currencyIndex === -1 ? "" : cols[currencyIndex]),
            ...(DEDUCTION_TYPES.includes(deduction as DeductionType)
              ? { deductionType: deduction as DeductionType, deductionMinor: parseInt(cols[deductionAmountIndex] || "0", 10) || 0 }
              : {}),
          });
        }
        return out;
      }

      // The courier's own export (amounts in pounds).
      const cod = find(ALIASES.cod);
      if (cod === -1) return null;
      const orderRef = find(ALIASES.orderRef);
      const fees: Array<[number, DeductionType]> = [
        [find(ALIASES.shipping), "delivery_fee"],
        [find(ALIASES.codFee), "cod_commission"],
        [find(ALIASES.returnFee), "return_fee"],
      ];
      for (const line of lines.slice(1)) {
        const cols = splitCsv(line);
        const trackingNumber = cols[tracking] ?? "";
        if (!trackingNumber) continue;
        const ref = orderRef === -1 ? "" : (cols[orderRef] ?? "");
        // The courier export names no currency: the order's (or the business's) is used.
        const base = { trackingNumber, currency: null, ...(ref ? { orderRef: ref } : {}) };
        out.push({ ...base, amountMinor: poundsToMinor(cols[cod]) ?? 0 });
        for (const [index, type] of fees) {
          if (index === -1) continue;
          const fee = Math.abs(poundsToMinor(cols[index]) ?? 0);
          if (fee > 0) out.push({ ...base, amountMinor: 0, deductionType: type, deductionMinor: fee });
        }
      }
      return out;
    },
  };
}

export interface SettlementImportResult {
  fileId: string;
  imported: number;
  matched: number;
  unmatched: number;
  duplicate: boolean;
  totalDeductionMinor: number;
}

export class SettlementError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 422) {
    super(message);
    this.name = "SettlementError";
    this.statusCode = statusCode;
  }
}

export class SettlementService {
  constructor(
    private readonly deps: {
      pool: Pool;
      clock: { now(): Date };
      parsers: SettlementParser[];
    },
  ) {}

  /**
   * Imports a settlement file. The file hash makes the import idempotent:
   * importing the same file twice creates no duplicates.
   */
  async importFile(
    tenantId: string,
    input: { content: string; carrier: string },
  ): Promise<SettlementImportResult> {
    const parser = this.deps.parsers.find((p) => p.carrier === input.carrier);
    if (!parser) {
      throw new SettlementError(
        `No settlement parser for ${input.carrier}.`,
        400,
      );
    }
    const lines = parser.parse(input.content);
    if (lines === null) {
      throw new SettlementError(
        `The file does not look like a ${input.carrier} settlement file.`,
        400,
      );
    }

    const fileHash = createHash("sha256").update(input.content).digest("hex");
    const existing = await withOrg(
      this.deps.pool,
      tenantId,
      async (client) => {
        const r = await client.query<{ id: string }>(
          `select id from settlement_files where organization_id=$1 and file_hash=$2`,
          [tenantId, fileHash],
        );
        return r.rows[0];
      },
    );
    if (existing) {
      return {
        fileId: existing.id,
        imported: 0,
        matched: 0,
        unmatched: 0,
        duplicate: true,
        totalDeductionMinor: 0,
      };
    }

    const fileId = await withOrg(
      this.deps.pool,
      tenantId,
      async (client) => {
        const r = await client.query<{ id: string }>(
          `insert into settlement_files (organization_id, file_hash, carrier, line_count)
         values ($1,$2,$3,$4) returning id`,
          [tenantId, fileHash, input.carrier, lines.length],
        );
        const id = r.rows[0]!.id;
        for (const line of lines) {
          // Matched by SATURN shipment tracking, then the tracking Shopify
          // recorded on its fulfilment, then the order number / store reference.
          const order = await client.query<{ id: string }>(
            `select id from (
               select s.order_id as id, 1 as rank from shipments s
                where s.organization_id = $1 and s.tracking_number = $2
               union all
               select i.order_id, 2 from shopify_order_imports i
                where i.organization_id = $1 and i.tracking_number = $2 and i.order_id is not null
               union all
               select o.id, 3 from orders o
                where o.organization_id = $1 and $3::text <> ''
                  and (o.order_number in ($3, '#' || $3) or o.previous_order_number = $3
                       or o.external_order_id = $3
                       or o.id in (select order_id from shopify_order_imports
                                    where organization_id = $1 and shopify_order_name in ($3, '#' || $3)))
             ) m where id is not null order by rank limit 1`,
            [tenantId, line.trackingNumber, line.orderRef ?? ""],
          );
          await client.query(
            `insert into settlement_lines
             (organization_id, file_id, tracking_number, order_id, amount_minor, currency, deduction_type, deduction_minor)
           values ($1,$2,$3,$4,$5,
                   coalesce($6, (select o.currency from orders o where o.organization_id = $1 and o.id = $4),
                            (select default_currency from organizations where id = $1)),
                   $7,$8)`,
            [
              tenantId,
              id,
              line.trackingNumber,
              order.rows[0]?.id ?? null,
              line.amountMinor,
              line.currency,
              line.deductionType ?? null,
              line.deductionMinor ?? 0,
            ],
          );
          // The courier collected this order's cash: its COD payment is now
          // collected (this was never recorded before, so collected cash read 0).
          if (order.rows[0]) {
            await client.query(
              `update payments set status = 'collected', collected_at = now()
                where organization_id = $1 and order_id = $2 and method = 'cod'
                  and status <> 'collected'`,
              [tenantId, order.rows[0].id],
            );
          }
        }
        return id;
      },
    );

    const summary = await withOrg(
      this.deps.pool,
      tenantId,
      async (client) => {
        const r = await client.query<{
          matched: string;
          unmatched: string;
          deduction: string;
        }>(
          `select count(*) filter (where order_id is not null)::text as matched,
                count(*) filter (where order_id is null)::text as unmatched,
                coalesce(sum(deduction_minor),0)::text as deduction
           from settlement_lines where organization_id=$1 and file_id=$2`,
          [tenantId, fileId],
        );
        const row = r.rows[0]!;
        return {
          matched: Number(row.matched),
          unmatched: Number(row.unmatched),
          totalDeductionMinor: Number(row.deduction),
        };
      },
    );

    return {
      fileId,
      imported: lines.length,
      matched: summary.matched,
      unmatched: summary.unmatched,
      duplicate: false,
      totalDeductionMinor: summary.totalDeductionMinor,
    };
  }

  /** Daily reconciliation: expected COD vs collected vs remitted. */
  async reconcile(
    tenantId: string,
    date: Date,
  ): Promise<{
    date: string;
    expectedMinor: number;
    collectedMinor: number;
    remittedMinor: number;
    unmatched: number;
    varianceMinor: number;
  }> {
    const dayStart = new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
    );
    const dayEnd = new Date(dayStart.getTime() + 24 * 3600 * 1000);
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const expected = await client.query<{ total: string }>(
        `select coalesce(sum(p.amount_minor),0)::text as total
           from payments p join orders o on o.id=p.order_id
          where p.organization_id=$1 and p.method='cod'
            and o.created_at >= $2 and o.created_at < $3`,
        [tenantId, dayStart, dayEnd],
      );
      const collected = await client.query<{ total: string }>(
        `select coalesce(sum(amount_minor),0)::text as total
           from settlement_lines sl join settlement_files f on f.id=sl.file_id
          where sl.organization_id=$1 and sl.order_id is not null
            and f.imported_at >= $2 and f.imported_at < $3`,
        [tenantId, dayStart, dayEnd],
      );
      const unmatched = await client.query<{ total: string }>(
        `select count(*)::text as total
           from settlement_lines sl join settlement_files f on f.id=sl.file_id
          where sl.organization_id=$1 and sl.order_id is null
            and f.imported_at >= $2 and f.imported_at < $3`,
        [tenantId, dayStart, dayEnd],
      );
      const expectedMinor = Number(expected.rows[0]?.total ?? 0);
      const collectedMinor = Number(collected.rows[0]?.total ?? 0);
      return {
        date: dayStart.toISOString().slice(0, 10),
        expectedMinor,
        collectedMinor,
        remittedMinor: collectedMinor,
        unmatched: Number(unmatched.rows[0]?.total ?? 0),
        varianceMinor: collectedMinor - expectedMinor,
      };
    });
  }

  /**
   * COD reconciliation for orders delivered in a date range: what each COD
   * order should bring in, what the courier's statements actually paid, the
   * courier's fees, and the gap. Orders delivered but on no statement yet are
   * "unpaid" with how long they've waited; statement lines that matched no
   * order are listed too.
   */
  async report(
    tenantId: string,
    range: { from: string; to: string },
  ): Promise<CodReport> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query<{
        id: string; order_number: string; currency: string; expected: string; paid: string; fees: string;
        on_statement: boolean; delivered_at: Date; tracking: string | null; customer: string | null;
      }>(
        `with delivered as (
           select o.id, o.order_number, o.currency, cu.full_name as customer,
                  coalesce((select max(e.created_at) from order_events e
                             where e.organization_id = o.organization_id and e.order_id = o.id
                               and e.to_status = 'delivered'), o.updated_at) as delivered_at,
                  (select sum(p.amount_minor) from payments p
                    where p.organization_id = o.organization_id and p.order_id = o.id and p.method = 'cod') as expected
             from orders o left join customers cu on cu.id = o.customer_id
            where o.organization_id = $1 and o.status in ('delivered', 'closed')
              and exists (select 1 from payments p where p.organization_id = o.organization_id
                           and p.order_id = o.id and p.method = 'cod')
         )
         select d.id, d.order_number, d.currency, d.customer, d.delivered_at, d.expected,
                coalesce((select sum(sl.amount_minor) from settlement_lines sl
                           where sl.organization_id = $1 and sl.order_id = d.id), 0) as paid,
                coalesce((select sum(sl.deduction_minor) from settlement_lines sl
                           where sl.organization_id = $1 and sl.order_id = d.id), 0) as fees,
                exists(select 1 from settlement_lines sl where sl.organization_id = $1 and sl.order_id = d.id) as on_statement,
                (select s.tracking_number from shipments s where s.organization_id = $1 and s.order_id = d.id
                  order by s.created_at desc limit 1) as tracking
           from delivered d
          where d.delivered_at >= $2::date and d.delivered_at < ($3::date + 1)
          order by d.delivered_at`,
        [tenantId, range.from, range.to],
      );
      const now = this.deps.clock.now().getTime();
      const orders: CodOrderRow[] = r.rows.map((row) => {
        const expected = Number(row.expected ?? 0);
        const paid = Number(row.paid);
        const status: CodOrderRow["status"] = !row.on_statement
          ? "unpaid"
          : paid === expected ? "paid" : paid < expected ? "short" : "over";
        return {
          orderId: row.id,
          orderNumber: row.order_number,
          customerName: row.customer,
          trackingNumber: row.tracking,
          currency: row.currency,
          deliveredAt: row.delivered_at.toISOString(),
          daysWaiting: status === "unpaid" ? Math.floor((now - row.delivered_at.getTime()) / 86_400_000) : 0,
          expectedMinor: expected,
          paidMinor: paid,
          feesMinor: Number(row.fees),
          differenceMinor: paid - expected,
          status,
        };
      });
      const unmatched = await client.query<{ tracking_number: string; amount_minor: string; deduction_minor: string | null; imported_at: Date }>(
        `select sl.tracking_number, sl.amount_minor, sl.deduction_minor, f.imported_at
           from settlement_lines sl join settlement_files f on f.id = sl.file_id
          where sl.organization_id = $1 and sl.order_id is null
          order by f.imported_at desc limit 200`,
        [tenantId],
      );
      const sum = (pick: (o: CodOrderRow) => number) => orders.reduce((t, o) => t + pick(o), 0);
      return {
        summary: {
          orders: orders.length,
          expectedMinor: sum((o) => o.expectedMinor),
          paidMinor: sum((o) => o.paidMinor),
          feesMinor: sum((o) => o.feesMinor),
          netMinor: sum((o) => o.paidMinor - o.feesMinor),
          unpaidOrders: orders.filter((o) => o.status === "unpaid").length,
          unpaidMinor: sum((o) => (o.status === "unpaid" ? o.expectedMinor : 0)),
          shortOrders: orders.filter((o) => o.status === "short").length,
          shortMinor: sum((o) => (o.status === "short" ? o.expectedMinor - o.paidMinor : 0)),
        },
        orders,
        unmatched: unmatched.rows.map((u) => ({
          trackingNumber: u.tracking_number,
          amountMinor: Number(u.amount_minor),
          feeMinor: Number(u.deduction_minor ?? 0),
          importedAt: u.imported_at.toISOString(),
        })),
      };
    });
  }
}

export interface CodOrderRow {
  orderId: string;
  orderNumber: string;
  customerName: string | null;
  trackingNumber: string | null;
  currency: string;
  deliveredAt: string;
  daysWaiting: number;
  expectedMinor: number;
  paidMinor: number;
  feesMinor: number;
  differenceMinor: number;
  status: "paid" | "short" | "over" | "unpaid";
}

export interface CodReport {
  summary: {
    orders: number;
    expectedMinor: number;
    paidMinor: number;
    feesMinor: number;
    netMinor: number;
    unpaidOrders: number;
    unpaidMinor: number;
    shortOrders: number;
    shortMinor: number;
  };
  orders: CodOrderRow[];
  unmatched: Array<{ trackingNumber: string; amountMinor: number; feeMinor: number; importedAt: string }>;
}
