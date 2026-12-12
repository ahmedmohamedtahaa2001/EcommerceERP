import { withOrg } from "../../../infrastructure/supabase/with-org";
import { randomUUID } from "node:crypto";

import type { Pool } from "pg";

/** Minutes to a first response on a delivery exception (MR-11). */
export const DELIVERY_EXCEPTION_SLA_MINUTES = 120;
/** Failed attempts before a delivery exception is escalated, by default. */
export const DEFAULT_ESCALATE_AFTER_ATTEMPTS = 2;
export const ESCALATE_AFTER_KEY = "delivery.escalateAfterAttempts";

/**
 * Decides how to route a delivery exception from its attempt count: a
 * normal task for the first failed attempts, an escalation after the limit.
 */
export function planDeliveryException(input: {
  attempts: number;
  escalateAfter: number;
}): {
  reasonCode: "DELIVERY_EXCEPTION" | "DELIVERY_ESCALATION";
  slaMinutes: number;
  escalate: boolean;
} {
  const escalate = input.attempts >= input.escalateAfter;
  return {
    reasonCode: escalate ? "DELIVERY_ESCALATION" : "DELIVERY_EXCEPTION",
    slaMinutes: DELIVERY_EXCEPTION_SLA_MINUTES,
    escalate,
  };
}

/**
 * Opens an exception task for a delivery exception reported by the carrier.
 * Called after the event is stored; the attempt count is read from the
 * shipment's stored out-for-delivery events.
 */
export async function routeDeliveryException(
  pool: Pool,
  tenantId: string,
  input: {
    shipmentId: string;
    orderId: string;
    carrierStatus: string;
    escalateAfter: number;
    now: Date;
  },
): Promise<{ exceptionId: string; reasonCode: string; escalate: boolean }> {
  const attempts = await withOrg(pool, tenantId, async (client) => {
    const r = await client.query<{ n: string }>(
      `select count(*)::text as n from shipment_events
        where organization_id=$1 and shipment_id=$2 and status='out_for_delivery'`,
      [tenantId, input.shipmentId],
    );
    return Number(r.rows[0]?.n ?? 0);
  });
  const plan = planDeliveryException({ attempts, escalateAfter: input.escalateAfter });
  const exceptionId = randomUUID();
  const dueAt = new Date(input.now.getTime() + plan.slaMinutes * 60_000);
  await withOrg(pool, tenantId, async (client) => {
    await client.query(
      `insert into exceptions
         (id, organization_id, order_id, reason_code, status, metadata, due_at)
       values ($1,$2,$3,$4,'open',$5,$6)`,
      [
        exceptionId,
        tenantId,
        input.orderId,
        plan.reasonCode,
        JSON.stringify({
          shipmentId: input.shipmentId,
          carrierStatus: input.carrierStatus,
          attempts,
          escalate: plan.escalate,
        }),
        dueAt,
      ],
    );
  });
  return { exceptionId, reasonCode: plan.reasonCode, escalate: plan.escalate };
}
