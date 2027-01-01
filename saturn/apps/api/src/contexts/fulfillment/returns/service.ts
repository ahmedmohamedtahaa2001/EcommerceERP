import { canStartReturn } from "@saturn/domain";
import { withOrg } from "../../../infrastructure/supabase/with-org";
import { randomUUID } from "node:crypto";

import type { Pool } from "pg";

import { saturnRefunds, shopifyRefunds, shopifyOriginalTotal } from "../../finance/finance/money-sql";
import { codCovered } from "../../finance/payments/collection-sql";
import { writeAudit } from "../../platform/audit/pg";
import { StockService } from "../../inventory/stock/service";
import type { MovementActor } from "../../inventory/stock/types";

export type ReturnStatus =
  | "requested"
  | "approved"
  | "label_issued"
  | "in_transit_back"
  | "received"
  | "inspected"
  | "dispositioned"
  | "closed";
/** Kept for returns decided before 2026-12-29; new ones have `return_inspections`. */
export type Disposition =
  "restock" | "refurbish" | "outlet" | "liquidate" | "discard";

/** What a person can find when a returned unit is opened. Only sellable adds stock. */
export const INSPECTION_OUTCOMES = ["sellable", "damaged", "needs_repair", "rejected"] as const;
export const DAMAGE_CAUSES = ["courier", "warehouse", "customer", "supplier", "unknown"] as const;
export type DamageCause = (typeof DAMAGE_CAUSES)[number];
const needsCause = (outcome: string) => outcome === "damaged" || outcome === "rejected";
export interface InspectionResult {
  orderLineId: string;
  outcome: (typeof INSPECTION_OUTCOMES)[number];
  quantity: number;
  /** Where the sellable units go. */
  locationId?: string | null;
  /** Who caused it: required for damaged and rejected units, never guessed. */
  cause?: DamageCause | null;
  note?: string | null;
}

/** Why a refund was not asked for by itself. Each of them is for a person. */
export type RefundRefusal = "no_return" | "refused_parcel" | "exchange" | "not_inspected" | "inspection_needs_person" | "amount_needs_person" | "refunded_before" | "money_not_in";

export class ReturnsError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 422, readonly code?: string) {
    super(message);
    this.name = "ReturnsError";
    this.statusCode = statusCode;
  }
}

/** Standard return reasons (MR-04). Free text is not accepted. */
export const RETURN_REASONS = [
  "too_small",
  "too_large",
  "color_mismatch",
  "quality",
  "changed_mind",
  "damaged",
  "late_delivery",
] as const;
export type ReturnReason = (typeof RETURN_REASONS)[number];

/** Tenant return policy (MR-02), stored under `returns.policy`. */
export interface ReturnPolicy {
  /** Days after the order date during which a return can be requested. */
  windowDays: number;
  /** SKUs sold as final sale; their lines cannot be returned. */
  finalSaleSkus: string[];
}

export const DEFAULT_RETURN_POLICY: ReturnPolicy = {
  windowDays: 14,
  finalSaleSkus: [],
};
export const RETURN_POLICY_KEY = "returns.policy";

/** Fills missing or invalid policy fields with the defaults. */
export function resolveReturnPolicy(stored: Partial<ReturnPolicy>): ReturnPolicy {
  return {
    windowDays:
      typeof stored.windowDays === "number" &&
      Number.isFinite(stored.windowDays) &&
      stored.windowDays >= 0
        ? stored.windowDays
        : DEFAULT_RETURN_POLICY.windowDays,
    finalSaleSkus: Array.isArray(stored.finalSaleSkus)
      ? stored.finalSaleSkus.map(String)
      : DEFAULT_RETURN_POLICY.finalSaleSkus,
  };
}

/** True when the reason is one of the standard codes (MR-04). */
export function isStandardReturnReason(reason: string): reason is ReturnReason {
  return (RETURN_REASONS as readonly string[]).includes(reason);
}

/**
 * Returns, dispositions and refunds (roadmap Sprint 7).
 *
 * Eligibility is checked before a return is created; the refund sits behind
 * a four-eyes approval gate and is only released once the return has been
 * received.
 */
export class ReturnsService {
  constructor(
    private readonly deps: {
      pool: Pool;
      stock: StockService;
      clock: { now(): Date };
      /** Refunds above this amount need a second approver. */
      refundApprovalThresholdMinor?: number;
      /** Refunds can only be released after the return is received. */
      requireReturnReceipt?: boolean;
      /** Source of the tenant return policy; defaults apply when absent. */
      settings?: { get<T>(tenantId: string, key: string, fallback: T): Promise<T> };
    },
  ) {}

  /** Reads the tenant's return policy, filling any missing field with its default. */
  async policyFor(tenantId: string): Promise<ReturnPolicy> {
    const stored = this.deps.settings
      ? await this.deps.settings.get<Partial<ReturnPolicy>>(
          tenantId,
          RETURN_POLICY_KEY,
          {},
        )
      : {};
    return resolveReturnPolicy(stored);
  }

  async createReturn(
    tenantId: string,
    input: {
      orderId: string;
      reasonCode: string;
      lines: { orderLineId: string; quantity: number }[];
      /** The replacement the customer wants instead of a refund (MR-03). */
      exchange?: { variantId: string; quantity: number } | null;
    },
  ): Promise<{ id: string; status: ReturnStatus; amountMinor: number }> {
    if (input.exchange !== undefined && input.exchange !== null) {
      if (
        !input.exchange.variantId ||
        !Number.isInteger(input.exchange.quantity) ||
        input.exchange.quantity <= 0
      ) {
        throw new ReturnsError("An exchange needs a variant and a quantity above 0.");
      }
    }
    if (input.lines.length === 0) {
      throw new ReturnsError("A return needs at least one line.");
    }
    if (!isStandardReturnReason(input.reasonCode)) {
      throw new ReturnsError(
        `Unknown return reason "${input.reasonCode}".`,
      );
    }
    const policy = await this.policyFor(tenantId);

    const order = await withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query<{ created_at: Date; status: string }>(
        `select created_at, status from orders where organization_id=$1 and id=$2`,
        [tenantId, input.orderId],
      );
      return r.rows[0];
    });
    if (!order) throw new ReturnsError("Order not found.", 404);
    if (!canStartReturn(order.status)) {
      throw new ReturnsError(
        `A return can only start once the order has shipped (it is "${order.status}").`,
      );
    }

    const windowDays = policy.windowDays;
    const ageMs =
      this.deps.clock.now().getTime() - new Date(order.created_at).getTime();
    if (ageMs > windowDays * 24 * 3600 * 1000) {
      throw new ReturnsError(
        `The return window of ${windowDays} days has passed for this order.`,
      );
    }

    const lines = await withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query<{
        id: string;
        order_line_id: string;
        quantity: number;
        amount_minor: number;
        currency: string;
        sku: string;
      }>(
        `select ol.id, ol.id as order_line_id, ol.quantity, ol.unit_price_minor as amount_minor, ol.currency, ol.sku
           from order_lines ol
          where ol.organization_id=$1 and ol.id = any($2::uuid[]) and ol.order_id=$3`,
        [tenantId, input.lines.map((l) => l.orderLineId), input.orderId],
      );
      return r.rows;
    });

    const byId = new Map(lines.map((l) => [l.id, l]));
    for (const requested of input.lines) {
      const line = byId.get(requested.orderLineId);
      if (!line) {
        throw new ReturnsError(
          `Order line ${requested.orderLineId} is not part of this order.`,
        );
      }
      if (policy.finalSaleSkus.includes(line.sku)) {
        throw new ReturnsError(
          `${line.sku} is sold as final sale and cannot be returned.`,
        );
      }
      if (requested.quantity > line.quantity) {
        throw new ReturnsError(
          `Cannot return ${requested.quantity} unit(s) of a line with ${line.quantity}.`,
        );
      }
    }

    const returnId = randomUUID();
    const amountMinor = input.lines.reduce((sum, requested) => {
      const line = byId.get(requested.orderLineId)!;
      return sum + line.amount_minor * requested.quantity;
    }, 0);

    await withOrg(this.deps.pool, tenantId, async (client) => {
      // One return at a time per order, so two people can't return the same unit.
      await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`return:${input.orderId}`]);
      const earlier = await client.query<{ order_line_id: string; quantity: number }>(
        `select rl.order_line_id, sum(rl.quantity)::int as quantity
           from return_lines rl
           join returns r on r.organization_id = rl.organization_id and r.id = rl.return_id
          where rl.organization_id=$1 and r.order_id=$2
          group by rl.order_line_id`,
        [tenantId, input.orderId],
      );
      const returned = new Map(earlier.rows.map((r) => [r.order_line_id, r.quantity]));
      for (const requested of input.lines) {
        const line = byId.get(requested.orderLineId)!;
        const before = returned.get(line.id) ?? 0;
        const left = line.quantity - before;
        if (requested.quantity > left) {
          throw new ReturnsError(
            left <= 0
              ? `${line.sku} was already returned in full.`
              : `Only ${left} unit(s) of ${line.sku} are left to return.`,
          );
        }
        returned.set(line.id, before + requested.quantity);
      }
      await client.query(
        `insert into returns
           (id, organization_id, order_id, status, reason_code,
            exchange_variant_id, exchange_quantity)
         values ($1,$2,$3,'requested',$4,$5,$6)`,
        [
          returnId,
          tenantId,
          input.orderId,
          input.reasonCode,
          input.exchange?.variantId ?? null,
          input.exchange?.quantity ?? 0,
        ],
      );
      for (const requested of input.lines) {
        const line = byId.get(requested.orderLineId)!;
        await client.query(
          `insert into return_lines
             (organization_id, return_id, order_line_id, quantity, amount_minor, currency)
           values ($1,$2,$3,$4,$5,$6)`,
          [
            tenantId,
            returnId,
            requested.orderLineId,
            requested.quantity,
            line.amount_minor * requested.quantity,
            line.currency,
          ],
        );
      }
    });

    return { id: returnId, status: "requested", amountMinor };
  }

  async getReturn(
    tenantId: string,
    returnId: string,
  ): Promise<{
    id: string;
    orderId: string;
    status: ReturnStatus;
    reasonCode: string;
    disposition: Disposition | null;
    amountMinor: number;
    /** Shopify shows a refund. It may have put the units back in stock already. */
    refundedInShopify: boolean;
    lines: { orderLineId: string; quantity: number; amountMinor: number; sku: string | null; nameAr: string | null; nameEn: string | null }[];
    inspections: { orderLineId: string; outcome: string; quantity: number; afterRepair: boolean; note: string | null; cause: string | null; createdAt: Date }[];
  }> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query<Record<string, unknown>>(
        `select r.*, exists (select 1 from shopify_order_imports i
                              where i.organization_id = r.organization_id and i.order_id = r.order_id and i.refunded_minor > 0) as refunded
           from returns r where r.organization_id=$1 and r.id=$2`,
        [tenantId, returnId],
      );
      const row = r.rows[0];
      if (!row) throw new ReturnsError("Return not found.", 404);
      const lines = await client.query<{
        order_line_id: string;
        quantity: number;
        amount_minor: number;
        sku: string | null;
        name_ar: string | null;
        name_en: string | null;
      }>(
        `select rl.order_line_id, rl.quantity, rl.amount_minor, ol.sku,
                coalesce(nullif(p.name_ar, ''), p.name_en) as name_ar, coalesce(nullif(p.name_en, ''), p.name_ar) as name_en
           from return_lines rl
           left join order_lines ol on ol.organization_id = rl.organization_id and ol.id = rl.order_line_id
           left join variants v on v.id = ol.variant_id
           left join products p on p.id = v.product_id
          where rl.organization_id=$1 and rl.return_id=$2 order by ol.sku`,
        [tenantId, returnId],
      );
      return {
        id: String(row.id),
        orderId: String(row.order_id),
        status: row.status as ReturnStatus,
        reasonCode: String(row.reason_code),
        disposition: (row.disposition as Disposition | null) ?? null,
        amountMinor: lines.rows.reduce((sum, l) => sum + l.amount_minor, 0),
        refundedInShopify: row.refunded === true,
        lines: lines.rows.map((l) => ({
          orderLineId: l.order_line_id,
          quantity: l.quantity,
          amountMinor: l.amount_minor,
          sku: l.sku,
          nameAr: l.name_ar,
          nameEn: l.name_en,
        })),
        inspections: (await client.query<{ order_line_id: string; outcome: string; quantity: number; after_repair: boolean; note: string | null; cause: string | null; created_at: Date }>(
          `select order_line_id, outcome, quantity, after_repair, note, cause, created_at from return_inspections
            where organization_id=$1 and return_id=$2 order by created_at`, [tenantId, returnId])).rows.map((i) => ({
          orderLineId: i.order_line_id, outcome: i.outcome, quantity: i.quantity, afterRepair: i.after_repair, note: i.note, cause: i.cause, createdAt: i.created_at,
        })),
      };
    });
  }

  /**
   * Returns grouped by reason and by SKU (MR-04). The SKU already encodes
   * size and colour for a fashion variant, so SKU is the finest grain needed.
   */
  async returnSummary(tenantId: string): Promise<{
    byReason: { reasonCode: string; returns: number }[];
    bySku: { sku: string; units: number; returns: number }[];
    /** Damaged and rejected units by who caused it; null: decided before causes were recorded. */
    byCause: { cause: string | null; units: number }[];
  }> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const byReason = await client.query<{ reason_code: string; returns: string }>(
        `select reason_code, count(*)::text as returns
           from returns where organization_id=$1
          group by reason_code order by count(*) desc, reason_code`,
        [tenantId],
      );
      const bySku = await client.query<{ sku: string; units: string; returns: string }>(
        `select ol.sku,
                sum(rl.quantity)::text as units,
                count(distinct rl.return_id)::text as returns
           from return_lines rl
           join order_lines ol
             on ol.organization_id = rl.organization_id and ol.id = rl.order_line_id
          where rl.organization_id=$1
          group by ol.sku order by sum(rl.quantity) desc, ol.sku`,
        [tenantId],
      );
      const byCause = await client.query<{ cause: string | null; units: number }>(
        `select cause, sum(quantity)::int as units from return_inspections
          where organization_id=$1 and outcome in ('damaged', 'rejected') group by cause order by 2 desc, 1`,
        [tenantId],
      );
      return {
        byCause: byCause.rows,
        byReason: byReason.rows.map((r) => ({
          reasonCode: r.reason_code,
          returns: Number(r.returns),
        })),
        bySku: bySku.rows.map((r) => ({
          sku: r.sku,
          units: Number(r.units),
          returns: Number(r.returns),
        })),
      };
    });
  }

  /** Lists returns newest first, with keyset pagination on (created_at, id). */
  async listReturns(
    tenantId: string,
    filter: {
      status?: string;
      limit: number;
      cursor?: { createdAt: string; id: string } | null;
    },
  ): Promise<
    {
      id: string;
      orderId: string;
      status: ReturnStatus;
      reasonCode: string;
      orderNumber: string | null;
      disposition: Disposition | null;
      createdAt: Date;
    }[]
  > {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const conditions = ["organization_id = $1"];
      const params: unknown[] = [tenantId];
      if (filter.status) {
        params.push(filter.status);
        conditions.push(`status = $${params.length}`);
      }
      if (filter.cursor) {
        params.push(filter.cursor.createdAt, filter.cursor.id);
        conditions.push(
          `(created_at, id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`,
        );
      }
      params.push(filter.limit);
      const r = await client.query<{
        id: string;
        order_id: string;
        status: string;
        reason_code: string;
        disposition: string | null;
        created_at: Date;
        order_number: string | null;
      }>(
        `select id, order_id, status, reason_code, disposition, created_at,
                (select o.order_number from orders o
                  where o.organization_id = returns.organization_id and o.id = returns.order_id) as order_number
           from returns where ${conditions.join(" and ")}
          order by created_at desc, id desc
          limit $${params.length}`,
        params,
      );
      return r.rows.map((row) => ({
        id: row.id,
        orderId: row.order_id,
        orderNumber: row.order_number,
        status: row.status as ReturnStatus,
        reasonCode: row.reason_code,
        disposition: (row.disposition as Disposition | null) ?? null,
        createdAt: row.created_at,
      }));
    });
  }

  /** Lists refunds (the approval queue) newest first, same keyset paging. */
  async listRefunds(
    tenantId: string,
    filter: {
      status?: string;
      limit: number;
      cursor?: { createdAt: string; id: string } | null;
    },
  ): Promise<
    {
      id: string;
      orderId: string;
      orderNumber: string | null;
      returnId: string | null;
      amountMinor: number;
      status: string;
      /** An automation asked for it. */
      byAutomation: boolean;
      requestedBy: string | null;
      approvedBy: string | null;
      createdAt: Date;
    }[]
  > {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const conditions = ["organization_id = $1"];
      const params: unknown[] = [tenantId];
      if (filter.status) {
        params.push(filter.status);
        conditions.push(`status = $${params.length}`);
      }
      if (filter.cursor) {
        params.push(filter.cursor.createdAt, filter.cursor.id);
        conditions.push(
          `(created_at, id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`,
        );
      }
      params.push(filter.limit);
      const r = await client.query<{
        id: string;
        order_id: string;
        order_number: string | null;
        by_automation: boolean;
        return_id: string | null;
        amount_minor: number;
        status: string;
        requested_by: string | null;
        approved_by: string | null;
        created_at: Date;
      }>(
        `select id, order_id, (select o.order_number from orders o where o.organization_id = refunds.organization_id and o.id = refunds.order_id) as order_number,
                return_id, amount_minor, status, request_key is not null as by_automation,
                requested_by, approved_by, created_at
           from refunds where ${conditions.join(" and ")}
          order by created_at desc, id desc
          limit $${params.length}`,
        params,
      );
      return r.rows.map((row) => ({
        id: row.id,
        orderId: row.order_id,
        orderNumber: row.order_number,
        byAutomation: row.by_automation,
        returnId: row.return_id,
        amountMinor: row.amount_minor,
        status: row.status,
        requestedBy: row.requested_by,
        approvedBy: row.approved_by,
        createdAt: row.created_at,
      }));
    });
  }

  /** Moves the return along its lifecycle. */
  /**
   * Moves the return along its lifecycle. Issuing the label reserves the
   * exchange replacement (MR-03): the stock is moved into the `reserved`
   * bucket at `locationId`. If the replacement is out of stock there, an
   * exception is raised and the return still moves on, so the customer's
   * return is not held up by a stock gap.
   */
  async transition(
    tenantId: string,
    returnId: string,
    status: ReturnStatus,
    options: { locationId?: string | null; actor?: MovementActor | null } = {},
  ): Promise<{ id: string; status: ReturnStatus }> {
    const allowed: Record<ReturnStatus, ReturnStatus[]> = {
      requested: ["approved"],
      approved: ["label_issued"],
      label_issued: ["in_transit_back"],
      in_transit_back: ["received"],
      received: ["inspected"],
      // Only an inspection with quantities finishes it (`inspect`).
      inspected: [],
      dispositioned: ["closed"],
      closed: [],
    };
    await withOrg(this.deps.pool, tenantId, async (client) => {
      const current = await client.query<{
        status: string;
        exchange_variant_id: string | null;
        exchange_quantity: number;
      }>(
        `select status, exchange_variant_id, exchange_quantity
           from returns where organization_id=$1 and id=$2 for update`,
        [tenantId, returnId],
      );
      const row = current.rows[0];
      if (!row) throw new ReturnsError("Return not found.", 404);
      const from = row.status as ReturnStatus;
      if (!allowed[from].includes(status)) {
        throw new ReturnsError(
          `Cannot move a return from ${from} to ${status}.`,
        );
      }
      // Checked before the status changes, so a missing location cannot
      // leave an exchange-first return half-moved (MR-03).
      if (
        status === "label_issued" &&
        row.exchange_variant_id !== null &&
        row.exchange_quantity > 0 &&
        !options.locationId
      ) {
        throw new ReturnsError(
          "A location is required to reserve the exchange replacement.",
        );
      }
      await client.query(
        `update returns set status=$3, updated_at=now() where organization_id=$1 and id=$2`,
        [tenantId, returnId, status],
      );
    });
    if (status === "label_issued") {
      await this.reserveExchange(tenantId, returnId, options);
    }
    return { id: returnId, status };
  }

  /**
   * Reserves the replacement for an exchange-first return (MR-03). Stock is
   * moved into the `reserved` bucket at the chosen location. Out of stock
   * there raises an `EXCHANGE_OUT_OF_STOCK` exception and reserves nothing,
   * so the same replacement is never counted twice.
   */
  private async reserveExchange(
    tenantId: string,
    returnId: string,
    options: { locationId?: string | null; actor?: MovementActor | null },
  ): Promise<void> {
    const ret = await withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query<{
        order_id: string;
        exchange_variant_id: string | null;
        exchange_quantity: number;
      }>(
        `select order_id, exchange_variant_id, exchange_quantity
           from returns where organization_id=$1 and id=$2`,
        [tenantId, returnId],
      );
      return r.rows[0];
    });
    if (!ret || !ret.exchange_variant_id || ret.exchange_quantity <= 0) return;
    if (!options.locationId) {
      throw new ReturnsError(
        "A location is required to reserve the exchange replacement.",
      );
    }

    const available = await withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query<{ available: string }>(
        `select coalesce(sum(case when bucket='on_hand' then quantity
                               when bucket in ('reserved','quarantined','damaged') then -quantity
                               else 0 end),0)::text as available
           from stock_balances
          where organization_id=$1 and variant_id=$2 and location_id=$3`,
        [tenantId, ret.exchange_variant_id, options.locationId],
      );
      return Number(r.rows[0]?.available ?? 0);
    });

    if (available < ret.exchange_quantity) {
      await withOrg(this.deps.pool, tenantId, async (client) => {
        await client.query(
          `insert into exceptions
             (id, organization_id, order_id, reason_code, status, metadata, due_at)
           values ($1,$2,$3,'EXCHANGE_OUT_OF_STOCK','open',$4, now() + interval '1 day')`,
          [
            randomUUID(),
            tenantId,
            ret.order_id,
            JSON.stringify({
              returnId,
              replacementVariantId: ret.exchange_variant_id,
              requested: ret.exchange_quantity,
              available,
            }),
          ],
        );
      });
      return;
    }

    await this.deps.stock.recordMovement(
      {
        variantId: ret.exchange_variant_id,
        locationId: options.locationId,
        bucket: "reserved",
        delta: ret.exchange_quantity,
        reason: "RETURN_EXCHANGE_RESERVE",
        reference: returnId,
      },
      tenantId,
      options.actor ?? null,
    );
    await withOrg(this.deps.pool, tenantId, async (client) => {
      await client.query(
        `update returns set exchange_location_id=$3, updated_at=now()
          where organization_id=$1 and id=$2`,
        [tenantId, returnId, options.locationId],
      );
    });
  }

  /**
   * Records what was found when the parcel was opened, unit by unit, and puts
   * only the sellable units back on the shelf. Everything happens in one
   * transaction under a lock on the return, so sending it twice changes
   * nothing the second time. The other outcomes are recorded and add no
   * stock: those units left on-hand when the parcel was shipped.
   *
   * Units marked "needs repair" keep the return open; they are decided later
   * by calling this again.
   */
  async inspect(
    tenantId: string,
    returnId: string,
    results: InspectionResult[],
    actor: MovementActor | null,
  ): Promise<{ id: string; status: ReturnStatus; restocked: number; awaitingRepair: number }> {
    if (results.length === 0) throw new ReturnsError("Decide what happens to each unit.");
    for (const r of results) {
      if (!(INSPECTION_OUTCOMES as readonly string[]).includes(r.outcome)) {
        throw new ReturnsError(`outcome must be one of: ${INSPECTION_OUTCOMES.join(", ")}.`);
      }
      if (!Number.isInteger(r.quantity) || r.quantity <= 0) throw new ReturnsError("Each quantity must be a whole number above 0.");
      if (r.outcome === "sellable" && !r.locationId) throw new ReturnsError("Choose a location for the sellable units.");
      if (needsCause(r.outcome) && !(DAMAGE_CAUSES as readonly string[]).includes(r.cause ?? "")) {
        throw new ReturnsError(`Say who caused the damage (cause): ${DAMAGE_CAUSES.join(", ")}.`, 422, "inspect-cause");
      }
    }
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const ret = (await client.query<{ status: ReturnStatus }>(
        `select status from returns where organization_id=$1 and id=$2 for update`,
        [tenantId, returnId],
      )).rows[0];
      if (!ret) throw new ReturnsError("Return not found.", 404);
      if (ret.status !== "received" && ret.status !== "inspected") {
        throw new ReturnsError(
          ret.status === "dispositioned" || ret.status === "closed"
            ? "This return was already inspected."
            : "Receive the parcel before inspecting it.",
          409,
        );
      }
      const lines = (await client.query<{
        order_line_id: string; quantity: number; variant_id: string | null; sku: string | null; decided: number; repair: number;
      }>(
        `select rl.order_line_id, sum(rl.quantity)::int as quantity, ol.variant_id, ol.sku,
                coalesce((select sum(i.quantity) from return_inspections i
                           where i.organization_id = $1 and i.return_id = $2 and i.order_line_id = rl.order_line_id
                             and not i.after_repair), 0)::int as decided,
                coalesce((select sum(case when i.after_repair then -i.quantity when i.outcome = 'needs_repair' then i.quantity else 0 end)
                            from return_inspections i
                           where i.organization_id = $1 and i.return_id = $2 and i.order_line_id = rl.order_line_id), 0)::int as repair
           from return_lines rl
           left join order_lines ol on ol.organization_id = rl.organization_id and ol.id = rl.order_line_id
          where rl.organization_id = $1 and rl.return_id = $2
          group by rl.order_line_id, ol.variant_id, ol.sku`,
        [tenantId, returnId],
      )).rows;
      const afterRepair = lines.some((l) => l.decided > 0);
      const byLine = new Map(lines.map((l) => [l.order_line_id, l]));
      const given = new Map<string, number>();
      for (const r of results) {
        if (!byLine.has(r.orderLineId)) throw new ReturnsError("One of the lines is not part of this return.");
        if (afterRepair && r.outcome === "needs_repair") throw new ReturnsError("These units already went for repair: decide what they are now.");
        given.set(r.orderLineId, (given.get(r.orderLineId) ?? 0) + r.quantity);
      }
      for (const line of lines) {
        const open = afterRepair ? line.repair : line.quantity;
        const got = given.get(line.order_line_id) ?? 0;
        if (got !== open) throw new ReturnsError(`${line.sku ?? "A line"}: ${open} unit(s) to decide, ${got} given.`);
      }

      let restocked = 0;
      let awaitingRepair = 0;
      // Product by product, as everybody takes stock, so that it never waits for an order being checked that waits for it.
      const product = (r: (typeof results)[number]) => `${byLine.get(r.orderLineId)!.variant_id ?? ""} ${r.locationId ?? ""}`;
      for (const r of [...results].sort((a, b) => (product(a) < product(b) ? -1 : product(a) > product(b) ? 1 : 0))) {
        await client.query(
          `insert into return_inspections
             (organization_id, return_id, order_line_id, outcome, quantity, after_repair, location_id, note, inspected_by, cause)
           values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [tenantId, returnId, r.orderLineId, r.outcome, r.quantity, afterRepair,
            r.outcome === "sellable" ? r.locationId : null, r.note?.trim().slice(0, 500) || null,
            actor?.type === "user" ? actor.id : null, needsCause(r.outcome) ? r.cause : null],
        );
        if (r.outcome === "needs_repair") awaitingRepair += r.quantity;
        if (r.outcome !== "sellable") continue;
        const variantId = byLine.get(r.orderLineId)!.variant_id;
        if (!variantId) throw new ReturnsError("This order line has no product in stock to add to.");
        await this.deps.stock.recordInTransaction(
          client,
          { variantId, locationId: r.locationId!, bucket: "on_hand", delta: r.quantity, reason: "RETURN_RESTOCK", reference: returnId },
          tenantId,
          actor,
        );
        restocked += r.quantity;
      }
      const status: ReturnStatus = awaitingRepair > 0 ? "inspected" : "dispositioned";
      await client.query(
        `update returns set status=$3, updated_at=now() where organization_id=$1 and id=$2`,
        [tenantId, returnId, status],
      );
      return { id: returnId, status, restocked, awaitingRepair };
    });
  }

  /**
   * A refused parcel is back in the warehouse: opens its return, already
   * received, with every unit that isn't on another return of the order. No
   * refund: the customer never paid for it. One per order. An order someone
   * already closed counts too, if its delivery was refused before.
   */
  async receiveRefused(tenantId: string, orderId: string): Promise<{ id: string; status: ReturnStatus }> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`return:${orderId}`]);
      const order = (await client.query<{ refused: boolean }>(
        `select o.status = 'returned_to_sender' or (o.status = 'closed' and exists (
                  select 1 from order_events e where e.organization_id = $1 and e.order_id = o.id and e.to_status = 'returned_to_sender')) as refused
           from orders o where o.organization_id=$1 and o.id=$2`, [tenantId, orderId])).rows[0];
      if (!order) throw new ReturnsError("Order not found.", 404);
      if (!order.refused) {
        throw new ReturnsError("Only an order whose delivery was refused can be received this way.");
      }
      const earlier = await client.query(`select 1 from returns where organization_id=$1 and order_id=$2 and kind='refused' limit 1`, [tenantId, orderId]);
      if (earlier.rows.length > 0) throw new ReturnsError("This parcel was already received.", 409);
      const id = randomUUID();
      await client.query(
        `insert into returns (id, organization_id, order_id, status, reason_code, kind) values ($1,$2,$3,'received','refused','refused')`,
        [id, tenantId, orderId],
      );
      const lines = await client.query(
        `insert into return_lines (organization_id, return_id, order_line_id, quantity, amount_minor, currency)
         select organization_id, $2, id, open, 0, currency from (
           select l.*, l.quantity - coalesce((select sum(rl.quantity) from return_lines rl
                                               where rl.organization_id = $1 and rl.order_line_id = l.id), 0)::int as open
             from order_lines l where l.organization_id=$1 and l.order_id=$3) l
          where open > 0`,
        [tenantId, id, orderId],
      );
      if (!lines.rowCount) throw new ReturnsError("Every item of this order is already on a return.", 409);
      return { id, status: "received" as ReturnStatus };
    });
  }

  /** Requests a refund. Above the threshold it needs a second approver. */
  async requestRefund(
    tenantId: string,
    input: { orderId: string; returnId?: string | null; amountMinor: number },
    /** The signed-in person; null for an API key, whose request always waits for a person. */
    requestedBy: string | null,
  ): Promise<{
    id: string;
    status: string;
    amountMinor: number;
    needsApproval: boolean;
  }> {
    if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
      throw new ReturnsError("The refund amount must be more than zero.");
    }
    const threshold = this.deps.refundApprovalThresholdMinor ?? 0;
    const needsApproval = requestedBy === null || input.amountMinor > threshold;
    const id = randomUUID();
    await withOrg(this.deps.pool, tenantId, async (client) => {
      // One after the other with whoever else asks for this order: a person or an automation.
      await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`return:${input.orderId}`]);
      if (input.returnId) {
        const ret = (await client.query<{ waits: boolean }>(
          `select exists (select 1 from refunds f where f.organization_id = $1 and f.return_id = r.id and f.status = 'pending_approval') as waits
             from returns r where r.organization_id = $1 and r.id = $2 and r.order_id = $3`, [tenantId, input.returnId, input.orderId])).rows[0];
        if (!ret) throw new ReturnsError("Return not found on this order.", 404);
        if (ret.waits) throw new ReturnsError("A refund of this return is already waiting for approval.", 409);
      }
      // After an approved one a person may ask for the rest, but never for more than the order was worth.
      const worth = (await client.query<{ total: string | null; asked: string }>(
        `select greatest(o.total_minor, ${shopifyOriginalTotal("o")})::text as total, ${saturnRefunds("o")}::text as asked from orders o where o.organization_id = $1 and o.id = $2`, [tenantId, input.orderId])).rows[0];
      if (!worth) throw new ReturnsError("Order not found.", 404);
      if (worth.total != null && Number(worth.asked) + input.amountMinor > Number(worth.total)) throw new ReturnsError("All refunds of this order together would be more than its total.", 409);
      await client.query(
        // A refund is in its order's currency (never the column default).
        `insert into refunds
           (id, organization_id, order_id, return_id, amount_minor, status, requested_by, currency)
         values ($1,$2,$3,$4,$5,$6,$7,
                 coalesce((select o.currency from orders o where o.organization_id = $2 and o.id = $3),
                          (select default_currency from organizations where id = $2)))`,
        [
          id,
          tenantId,
          input.orderId,
          input.returnId ?? null,
          input.amountMinor,
          needsApproval ? "pending_approval" : "approved",
          requestedBy,
        ],
      );
      if (!needsApproval) {
        await client.query(
          `update refunds set approved_at=now() where organization_id=$1 and id=$2`,
          [tenantId, id],
        );
      }
    });
    return {
      id,
      status: needsApproval ? "pending_approval" : "approved",
      amountMinor: input.amountMinor,
      needsApproval,
    };
  }

  /**
   * Asks for the refund of a return that is back and inspected, for who may
   * not or does not judge: an automation. The amount is ours to find, and only
   * where there is nothing to judge: every unit came back sellable, the order
   * is its items and the delivery and nothing else (no discount or tax to share
   * out), and the whole order is proven to be paid: after a part payment the
   * customer may have paid for exactly what they kept.
   * In every other case it says why, and a person decides on the returns page.
   * It always waits for a person's approval, and no money moves.
   */
  async proposeRefund(tenantId: string, input: { orderId: string; returnId?: string | null; key: string }): Promise<{ ok: true; id: string; already: boolean } | { ok: false; reason: RefundRefusal }> {
    return withOrg(this.deps.pool, tenantId, async (c) => {
      const no = (reason: RefundRefusal) => ({ ok: false as const, reason });
      await c.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`return:${input.orderId}`]);
      const before = (await c.query<{ id: string }>("select id from refunds where organization_id = $1 and request_key = $2", [tenantId, input.key])).rows[0];
      if (before) return { ok: true, id: before.id, already: true };
      const order = (await c.query<{ currency: string; discount: number; total: number | null; plain: boolean; saturn: string; shopify: string }>(
        `select o.currency, coalesce(o.discount_minor, 0) as discount, o.total_minor as total,
                o.total_minor - coalesce(o.shipping_fee_minor, 0) = (select sum(l.quantity::bigint * l.unit_price_minor) from order_lines l where l.organization_id = o.organization_id and l.order_id = o.id) as plain, ${saturnRefunds("o")} as saturn, ${shopifyRefunds("o")} as shopify
           from orders o where o.organization_id = $1 and o.id = $2`, [tenantId, input.orderId])).rows[0];
      if (!order) return no("no_return");
      const ret = (await c.query<{ id: string; status: ReturnStatus; kind: string; exchange: boolean }>(
        `select id, status, kind, exchange_variant_id is not null as exchange from returns
          where organization_id = $1 and order_id = $2 and ($3::uuid is null or id = $3) order by (kind = 'customer') desc, created_at desc limit 1`, [tenantId, input.orderId, input.returnId ?? null])).rows[0];
      if (!ret) return no("no_return");
      // The customer never paid for a parcel they refused.
      if (ret.kind === "refused") return no("refused_parcel");
      if (ret.exchange) return no("exchange");
      if (ret.status !== "dispositioned" && ret.status !== "closed") return no("not_inspected");
      const asked = (await c.query<{ id: string }>("select id from refunds where organization_id = $1 and return_id = $2 and status not in ('rejected', 'cancelled') limit 1", [tenantId, ret.id])).rows[0];
      if (asked) return { ok: true, id: asked.id, already: true };
      const found = (await c.query<{ units: number; sellable: number; amount: string; mixed: boolean }>(
        `select coalesce(sum(rl.quantity), 0)::int as units, coalesce(sum(rl.amount_minor), 0)::text as amount, coalesce(bool_or(rl.currency <> $3), false) as mixed,
                coalesce((select sum(i.quantity) from return_inspections i where i.organization_id = $1 and i.return_id = $2 and i.outcome = 'sellable' and not i.after_repair), 0)::int as sellable
           from return_lines rl where rl.organization_id = $1 and rl.return_id = $2`, [tenantId, ret.id, order.currency])).rows[0]!;
      if (found.units === 0 || found.sellable !== found.units) return no("inspection_needs_person");
      if (order.discount > 0 || found.mixed || order.total === null || !order.plain) return no("amount_needs_person");
      if (Number(order.saturn) > 0 || Number(order.shopify) > 0) return no("refunded_before");
      // What the payments themselves say is in. An order that was delivered proves nothing about the money.
      const received = Number((await c.query<{ n: string }>(
        `select coalesce(sum(case when p.currency <> $3 then 0 when p.method = 'cod' then ${codCovered("p")} + coalesce(p.prepaid_minor, 0) when p.status = 'collected' then p.amount_minor else 0 end), 0)::text as n
           from payments p where p.organization_id = $1 and p.order_id = $2`, [tenantId, input.orderId, order.currency])).rows[0]!.n);
      const amountMinor = Number(found.amount);
      if (amountMinor <= 0) return no("amount_needs_person");
      if (received < order.total || received < amountMinor) return no("money_not_in");
      const id = (await c.query<{ id: string }>(
        `insert into refunds (organization_id, order_id, return_id, amount_minor, currency, status, requested_by, request_key) values ($1, $2, $3, $4, $5, 'pending_approval', null, $6) returning id`,
        [tenantId, input.orderId, ret.id, amountMinor, order.currency, input.key])).rows[0]!.id;
      await writeAudit(c, { tenantId, actorType: "system", actorId: null, action: "refund.requested", objectType: "refund", objectId: id,
        after: { orderId: input.orderId, returnId: ret.id, amountMinor, status: "pending_approval", by: "automation" } });
      return { ok: true, id, already: false };
    });
  }

  /**
   * Approves a refund. The approver must not be the requester (four-eyes),
   * and a refund that requires a return receipt cannot be released before
   * the return has been received.
   */
  async approveRefund(
    tenantId: string,
    refundId: string,
    approverId: string,
  ): Promise<{ id: string; status: string }> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query<{
        requested_by: string | null;
        status: string;
        return_id: string | null;
        inspected: boolean;
      }>(
        // Locked: approved and refused at once must not both succeed.
        `select requested_by, status, return_id,
                request_key is not null and exists (select 1 from return_inspections i where i.organization_id = refunds.organization_id and i.return_id = refunds.return_id and i.inspected_by = $3) as inspected
           from refunds where organization_id=$1 and id=$2 for update`,
        [tenantId, refundId, approverId],
      );
      const row = r.rows[0];
      if (!row) throw new ReturnsError("Refund not found.", 404);
      if (row.status !== "pending_approval") {
        throw new ReturnsError("This refund is not waiting for approval.");
      }
      if (row.requested_by && row.requested_by === approverId) {
        throw new ReturnsError(
          "A refund must be approved by someone other than the requester.",
        );
      }
      // An automation asked because of what the inspection said: who inspected would approve their own word.
      if (row.inspected) throw new ReturnsError("This refund must be approved by someone other than the person who inspected the return.");
      if (this.deps.requireReturnReceipt !== false && row.return_id) {
        const ret = await client.query<{ status: string }>(
          `select status from returns where organization_id=$1 and id=$2`,
          [tenantId, row.return_id],
        );
        const status = ret.rows[0]?.status;
        const received = ["received", "inspected", "dispositioned", "closed"];
        if (!status || !received.includes(status)) {
          throw new ReturnsError(
            "The refund cannot be released before the return is received.",
          );
        }
      }
      await client.query(
        `update refunds set status='approved', approved_by=$3, approved_at=now()
          where organization_id=$1 and id=$2`,
        [tenantId, refundId, approverId],
      );
      return { id: refundId, status: "approved" };
    });
  }

  /** Says no to a refund that waits. Another one may be asked for after it. */
  async rejectRefund(tenantId: string, refundId: string): Promise<{ id: string; status: string }> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const row = (await client.query<{ status: string }>("select status from refunds where organization_id = $1 and id = $2 for update", [tenantId, refundId])).rows[0];
      if (!row) throw new ReturnsError("Refund not found.", 404);
      if (row.status !== "pending_approval") throw new ReturnsError("This refund is not waiting for approval.");
      await client.query("update refunds set status = 'rejected' where organization_id = $1 and id = $2", [tenantId, refundId]);
      return { id: refundId, status: "rejected" };
    });
  }
}
