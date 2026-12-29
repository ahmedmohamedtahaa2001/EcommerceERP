import { withOrg } from "../../../infrastructure/supabase/with-org";
import type { Pool } from "pg";
import { codCovered } from "../../finance/payments/collection-sql";

/**
 * Delivery cycle and COD KPIs (MR-09, MR-10), computed from stored shipments,
 * shipment events, orders and COD payments for shipments created in a period.
 *
 * Approximations, because the system does not store them yet: "first attempt"
 * means no delivery exception before delivery; "attempts" counts
 * out-for-delivery events; the promised delivery date is not stored, so the
 * on-time rate is not computed here.
 */
export interface DeliveryKpis {
  period: { from: string; to: string };
  shipments: number;
  delivered: number;
  returnedToSender: number;
  withException: number;
  /** Hours from order creation to hand-over to the carrier (averages). */
  avgOrderToHandoverHours: number | null;
  /** Hours from hand-over to delivery (averages). */
  avgTransitHours: number | null;
  /** Hours from order creation to delivery (averages). */
  avgFullCycleHours: number | null;
  deliverySuccessRate: number | null;
  rtoRate: number | null;
  exceptionRate: number | null;
  firstAttemptDeliveryRate: number | null;
  avgAttemptsPerDelivered: number | null;
  cod: {
    expectedMinor: number;
    collectedMinor: number;
    /** expected − collected: positive means money still to collect. */
    gapMinor: number;
    collectionRate: number | null;
  };
}

export function ratio(numerator: number, denominator: number): number | null {
  if (denominator === 0) return null;
  return Math.round((numerator / denominator) * 1000) / 1000;
}

export function hoursBetween(from: Date, to: Date): number {
  return Math.round(((to.getTime() - from.getTime()) / 3_600_000) * 100) / 100;
}

export class DeliveryAnalyticsService {
  constructor(private readonly pool: Pool) {}

  async kpis(
    tenantId: string,
    period: { from: Date; to: Date },
  ): Promise<DeliveryKpis> {
    return withOrg(this.pool, tenantId, async (client) => {
      const rows = await client.query<{
        shipment_id: string;
        order_id: string;
        status: string;
        order_created_at: Date;
        handover_at: Date | null;
        delivered_at: Date | null;
        exceptions: string;
        attempts: string;
      }>(
        `select s.id as shipment_id, s.order_id, s.status,
                o.created_at as order_created_at,
                (select min(e.occurred_at) from shipment_events e
                  where e.organization_id=s.organization_id and e.shipment_id=s.id
                    and e.status in ('carrier_accepted','in_transit','arrived_hub','out_for_delivery'))
                  as handover_at,
                (select min(e.occurred_at) from shipment_events e
                  where e.organization_id=s.organization_id and e.shipment_id=s.id and e.status='delivered')
                  as delivered_at,
                (select count(*) from shipment_events e
                  where e.organization_id=s.organization_id and e.shipment_id=s.id
                    and e.status='delivery_exception')::text as exceptions,
                (select count(*) from shipment_events e
                  where e.organization_id=s.organization_id and e.shipment_id=s.id
                    and e.status='out_for_delivery')::text as attempts
           from shipments s
           join orders o on o.organization_id=s.organization_id and o.id=s.order_id
          where s.organization_id=$1 and s.created_at >= $2 and s.created_at < $3`,
        [tenantId, period.from, period.to],
      );

      const cod = await client.query<{ expected: string; collected: string }>(
        `select coalesce(sum(p.amount_minor),0)::text as expected,
                coalesce(sum(${codCovered("p")}),0)::text as collected
           from payments p
          where p.organization_id=$1 and p.method='cod'
            and p.order_id in (
              select s.order_id from shipments s
               where s.organization_id=$1 and s.created_at >= $2 and s.created_at < $3
                 and s.status='delivered')`,
        [tenantId, period.from, period.to],
      );

      const list = rows.rows;
      const delivered = list.filter((r) => r.delivered_at !== null);
      const returned = list.filter((r) => r.status === "returned_to_sender");
      const withException = list.filter((r) => Number(r.exceptions) > 0);
      const firstAttempt = delivered.filter((r) => Number(r.exceptions) === 0);
      const avg = (values: number[]) =>
        values.length === 0
          ? null
          : Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 100) / 100;

      const toHandover = list
        .filter((r) => r.handover_at)
        .map((r) => hoursBetween(r.order_created_at, r.handover_at!));
      const transit = list
        .filter((r) => r.handover_at && r.delivered_at)
        .map((r) => hoursBetween(r.handover_at!, r.delivered_at!));
      const fullCycle = delivered.map((r) =>
        hoursBetween(r.order_created_at, r.delivered_at!),
      );
      const attemptCounts = delivered.map((r) => Number(r.attempts));

      const expected = Number(cod.rows[0]?.expected ?? 0);
      const collected = Number(cod.rows[0]?.collected ?? 0);

      return {
        period: { from: period.from.toISOString(), to: period.to.toISOString() },
        shipments: list.length,
        delivered: delivered.length,
        returnedToSender: returned.length,
        withException: withException.length,
        avgOrderToHandoverHours: avg(toHandover),
        avgTransitHours: avg(transit),
        avgFullCycleHours: avg(fullCycle),
        deliverySuccessRate: ratio(delivered.length, list.length),
        rtoRate: ratio(returned.length, list.length),
        exceptionRate: ratio(withException.length, list.length),
        firstAttemptDeliveryRate: ratio(firstAttempt.length, delivered.length),
        avgAttemptsPerDelivered: avg(attemptCounts),
        cod: {
          expectedMinor: expected,
          collectedMinor: collected,
          gapMinor: expected - collected,
          collectionRate: ratio(collected, expected),
        },
      };
    });
  }
}
