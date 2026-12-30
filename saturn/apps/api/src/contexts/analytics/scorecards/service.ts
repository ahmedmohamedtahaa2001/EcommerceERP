import { splitByWeight } from "./landed-cost";
import { withOrg } from "../../../infrastructure/supabase/with-org";
import type { Pool } from "pg";

export class ScorecardError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 422) {
    super(message);
    this.name = "ScorecardError";
    this.statusCode = statusCode;
  }
}

export interface SupplierScorecard {
  supplierId: string;
  periodStart: Date;
  periodEnd: Date;
  ackTimeHours: number;
  otifRate: number;
  fillRate: number;
  damageRate: number;
  costVarianceMinor: number;
  claimCount: number;
}

export interface CarrierScorecard {
  carrier: string;
  governorateCode: string;
  service: string;
  periodStart: Date;
  periodEnd: Date;
  onTimeRate: number;
  firstAttemptRate: number;
  exceptionRate: number;
  costPerShipmentMinor: number;
  claims: number;
}

/**
 * Supplier and carrier scorecards, and landed cost
 * (roadmap Sprint 10).
 */
export class ScorecardService {
  constructor(
    private readonly deps: {
      pool: Pool;
      clock: { now(): Date };
    },
  ) {}

  /** Computes the supplier scorecard from purchase orders and receipts in
   * the window. */
  async supplierScorecard(
    tenantId: string,
    supplierId: string,
    period: { start: Date; end: Date },
  ): Promise<SupplierScorecard> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const known = await client.query("select 1 from suppliers where organization_id = $1 and id = $2", [tenantId, supplierId]);
      if (known.rows.length === 0) throw new ScorecardError("Supplier not found.", 404);
      const pos = await client.query<{
        total: string;
        on_time: string;
        fulfilled: string;
        ordered: string;
        ack_hours: string;
      }>(
        `select count(*)::text as total,
                count(*) filter (where po.acknowledged_at is not null
                   and po.acknowledged_at <= po.created_at + interval '48 hours')::text as on_time,
                count(*) filter (where po.status in ('received','closed'))::text as fulfilled,
                count(*)::text as ordered,
                coalesce(avg(extract(epoch from (po.acknowledged_at - po.sent_at))/3600),0)::text as ack_hours
           from purchase_orders po
          where po.organization_id=$1 and po.supplier_id=$2
            and po.created_at >= $3 and po.created_at < $4`,
        [tenantId, supplierId, period.start, period.end],
      );
      const po = pos.rows[0]!;

      const lines = await client.query<{
        ordered: string;
        received: string;
        cost: string;
        value: string;
      }>(
        `select coalesce(sum(pl.quantity),0)::text as ordered,
                coalesce(sum(pl.received_qty),0)::text as received,
                coalesce(sum(pl.quantity * pl.unit_cost_minor),0)::text as cost,
                coalesce(sum(pl.received_qty * pl.unit_cost_minor),0)::text as value
           from po_lines pl join purchase_orders po on po.id=pl.po_id and po.organization_id=pl.organization_id
          where pl.organization_id=$1 and po.supplier_id=$2
            and po.created_at >= $3 and po.created_at < $4`,
        [tenantId, supplierId, period.start, period.end],
      );
      const l = lines.rows[0]!;

      const damage = await client.query<{ damaged: string; total: string }>(
        `select coalesce(sum(rl.damaged_qty),0)::text as damaged,
                coalesce(sum(rl.received_qty),0)::text as total
           from receipt_lines rl join receipts r on r.id=rl.receipt_id and r.organization_id=rl.organization_id
           join purchase_orders po on po.id=r.po_id and po.organization_id=r.organization_id
          where rl.organization_id=$1 and po.supplier_id=$2
            and r.created_at >= $3 and r.created_at < $4`,
        [tenantId, supplierId, period.start, period.end],
      );
      const d = damage.rows[0]!;

      const ordered = Number(l.ordered);
      const received = Number(l.received);
      const fillRate =
        ordered === 0 ? 100 : Math.round((received / ordered) * 100);
      const damageTotal = Number(d.total);
      const damageRate =
        damageTotal === 0
          ? 0
          : Math.round((Number(d.damaged) / damageTotal) * 100);
      const otifRate =
        Number(po.ordered) === 0
          ? 100
          : Math.round((Number(po.on_time) / Number(po.ordered)) * 100);

      const scorecard: SupplierScorecard = {
        supplierId,
        periodStart: period.start,
        periodEnd: period.end,
        ackTimeHours: Math.round(Number(po.ack_hours)),
        otifRate,
        fillRate,
        damageRate,
        costVarianceMinor: Number(l.cost) - Number(l.value),
        // Claims are made against couriers; none can be made against a supplier yet.
        claimCount: 0,
      };

      await client.query(
        `insert into supplier_scorecards
           (organization_id, supplier_id, period_start, period_end, ack_time_hours,
            otif_rate, fill_rate, damage_rate, cost_variance_minor, claim_count)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          tenantId,
          supplierId,
          period.start,
          period.end,
          scorecard.ackTimeHours,
          scorecard.otifRate,
          scorecard.fillRate,
          scorecard.damageRate,
          scorecard.costVarianceMinor,
          scorecard.claimCount,
        ],
      );
      return scorecard;
    });
  }

  /**
   * Landed cost: PO cost + freight + duties + surcharges allocated to the
   * received units. The allocated costs sum exactly to the total. Saving
   * again replaces the order's earlier allocation.
   */
  async allocateLandedCost(
    tenantId: string,
    input: {
      poId: string;
      freightMinor: number;
      dutiesMinor: number;
      surchargesMinor: number;
      /** `value` or `weight`. */
      basis?: "value" | "weight";
      weights?: Record<string, number>;
    },
  ): Promise<
    { lineId: string; variantId: string; allocatedCostMinor: number }[]
  > {
    const overhead =
      input.freightMinor + input.dutiesMinor + input.surchargesMinor;
    if (![input.freightMinor, input.dutiesMinor, input.surchargesMinor].every((n) => Number.isSafeInteger(n) && n >= 0)) {
      throw new ScorecardError("Freight, duties and surcharges must be whole amounts, zero or more.", 400);
    }
    return withOrg(this.deps.pool, tenantId, async (client) => {
      // One at a time per purchase order, so two saves cannot both be kept.
      await client.query("select 1 from purchase_orders where organization_id = $1 and id = $2 for update", [tenantId, input.poId]);
      const lines = await client.query<{
        id: string;
        variant_id: string;
        quantity: number;
        received_qty: number;
        unit_cost_minor: number;
      }>(
        `select id, variant_id, quantity, received_qty, unit_cost_minor
           from po_lines where organization_id=$1 and po_id=$2 order by id`,
        [tenantId, input.poId],
      );
      if (lines.rows.length === 0) {
        throw new ScorecardError("Purchase order has no lines.", 404);
      }

      const basis = input.basis ?? "value";
      const weights = lines.rows.map((line) => {
        if (basis === "weight") {
          return input.weights?.[line.id] ?? line.received_qty;
        }
        return line.received_qty * line.unit_cost_minor;
      });
      if (lines.rows.every((line) => line.received_qty <= 0)) {
        throw new ScorecardError("Nothing of this purchase order has been received yet, so there is nothing to put the cost on.", 409);
      }
      // Goods that cost nothing (samples, say) still take a share, by quantity.
      const shares = splitByWeight(overhead, weights.some((w) => w > 0) ? weights : lines.rows.map((line) => line.received_qty));
      const allocations = lines.rows.map((line, i) => ({
        lineId: line.id,
        variantId: line.variant_id,
        allocatedCostMinor: shares[i]!,
      }));

      // The latest figures replace the earlier ones; the audit log keeps both.
      await client.query("delete from landed_costs where organization_id = $1 and po_id = $2", [tenantId, input.poId]);
      for (const allocation of allocations) {
        await client.query(
          `insert into landed_costs
             (organization_id, po_id, po_line_id, variant_id, allocation_basis, allocated_cost_minor)
           values ($1,$2,$3,$4,$5,$6)`,
          [
            tenantId,
            input.poId,
            allocation.lineId,
            allocation.variantId,
            basis,
            allocation.allocatedCostMinor,
          ],
        );
      }
      return allocations;
    });
  }

  /** Carrier scorecard for a carrier/governorate/service in a window. */
  async carrierScorecard(
    tenantId: string,
    input: {
      carrier: string;
      governorateCode: string;
      service?: string;
      period: { start: Date; end: Date };
    },
  ): Promise<CarrierScorecard> {
    const scorecard = await withOrg(
      this.deps.pool,
      tenantId,
      async (client) => {
        const rows = await client.query<{
          total: string;
          on_time: string;
          first_attempt: string;
          exceptions: string;
          cost: string;
        }>(
          `select count(*)::text as total,
                count(*) filter (where sh.status='delivered')::text as on_time,
                count(*) filter (where sh.status='delivered')::text as first_attempt,
                count(*) filter (where sh.status in ('delivery_exception','returned_to_sender'))::text as exceptions,
                -- What the courier charged (not the customer's cash), once per order
                -- and only from this courier's own statements.
                (select coalesce(sum(sl.deduction_minor),0) from settlement_lines sl
                   join settlement_files f on f.organization_id=sl.organization_id and f.id=sl.file_id
                  where sl.organization_id=$1 and f.carrier=$2 and sl.order_id in (
                    select s2.order_id from shipments s2
                     where s2.organization_id=$1 and s2.carrier=$2
                       and s2.created_at >= $3 and s2.created_at < $4))::text as cost
           from shipments sh
          where sh.organization_id=$1 and sh.carrier=$2
            and sh.created_at >= $3 and sh.created_at < $4`,
          [tenantId, input.carrier, input.period.start, input.period.end],
        );
        const row = rows.rows[0]!;
        const total = Number(row.total);
        const onTimeRate =
          total === 0 ? 100 : Math.round((Number(row.on_time) / total) * 100);
        const scorecard: CarrierScorecard = {
          carrier: input.carrier,
          governorateCode: input.governorateCode,
          service: input.service ?? "standard",
          periodStart: input.period.start,
          periodEnd: input.period.end,
          onTimeRate,
          firstAttemptRate:
            total === 0
              ? 100
              : Math.round((Number(row.first_attempt) / total) * 100),
          exceptionRate:
            total === 0
              ? 0
              : Math.round((Number(row.exceptions) / total) * 100),
          costPerShipmentMinor:
            total === 0 ? 0 : Math.round(Number(row.cost) / total),
          claims: Number((await client.query<{ n: string }>(
            "select count(*)::text as n from claims where organization_id=$1 and carrier=$2 and order_id is not null and created_at >= $3 and created_at < $4",
            [tenantId, input.carrier, input.period.start, input.period.end],
          )).rows[0]!.n),
        };
        await client.query(
          `insert into carrier_scorecards
           (organization_id, carrier, governorate_code, service, period_start, period_end,
            on_time_rate, first_attempt_rate, exception_rate, cost_per_shipment_minor, claims)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            tenantId,
            scorecard.carrier,
            scorecard.governorateCode,
            scorecard.service,
            scorecard.periodStart,
            scorecard.periodEnd,
            scorecard.onTimeRate,
            scorecard.firstAttemptRate,
            scorecard.exceptionRate,
            scorecard.costPerShipmentMinor,
            scorecard.claims,
          ],
        );
        return scorecard;
      },
    );

    return scorecard;
  }

  /** Compares a carrier invoice against the quoted rate per shipment and
   * flags the lines that do not match. */
  async reconcileCarrierInvoice(
    tenantId: string,
    input: {
      carrier: string;
      lines: {
        trackingNumber: string;
        quotedMinor: number;
        invoicedMinor: number;
      }[];
    },
  ): Promise<{
    flagged: { trackingNumber: string; differenceMinor: number }[];
    totalDifferenceMinor: number;
  }> {
    const flagged: { trackingNumber: string; differenceMinor: number }[] = [];
    let totalDifferenceMinor = 0;
    for (const line of input.lines) {
      const difference = line.invoicedMinor - line.quotedMinor;
      if (difference !== 0) {
        flagged.push({
          trackingNumber: line.trackingNumber,
          differenceMinor: difference,
        });
        totalDifferenceMinor += difference;
      }
    }
    return { flagged, totalDifferenceMinor };
  }
}
