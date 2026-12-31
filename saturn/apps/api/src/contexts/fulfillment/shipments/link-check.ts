import type { Pool } from "pg";

import { runAsServer } from "../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../infrastructure/supabase/with-org";
import {
  courierDelivered,
  courierReturned,
  custodyUnconfirmed,
  hasLinkedShipment,
  withCourier,
} from "../../sales/orders/custody-sql";

/** Orders whose status and shipment do not agree. A person decides; nothing is changed on the order. */
export const SHIPMENT_REVIEW_CODES = [
  /** Marked as sent (Shopify said "fulfilled"), but no courier shipment is linked. */
  "SHIPMENT_NOT_LINKED",
  /** A parcel exists for an order nobody confirmed yet. */
  "SHIPMENT_BEFORE_CONFIRMATION",
  /** The order says delivered and the courier says returned, or the other way round. */
  "DELIVERY_RESULT_CONFLICT",
  /** Linked, but the courier has reported nothing for 30 days. */
  "FINAL_RESULT_UNKNOWN",
  /** SATURN asked Bosta for a parcel and got no clear answer. Only a found parcel or a person's decision closes it. */
  "SHIPMENT_CREATE_UNCLEAR",
  /** Two parcels of one order are on their way: one may be a mistake, with its own cash to collect. */
  "SHIPMENT_DUPLICATE",
  /** The order was cancelled here, but its parcel wasn't: the courier may still deliver it and collect cash. */
  "SHIPMENT_OF_CANCELLED_ORDER",
  /** The courier lost or damaged the parcel: claim it, and tell the customer. */
  "SHIPMENT_LOST",
] as const;

/** An order this old is history: listed for review, without alarms to the team. */
const OLD = "interval '30 days'";

export interface LinkCheckResult {
  opened: number;
  closed: number;
}

/**
 * Opens one review item per order that needs it and closes those that no
 * longer do. Running it again changes nothing. An item a person resolved is
 * not opened again unless the evidence changed (Shopify's state or number,
 * the shipment's status). Closing an item never makes cash count again:
 * only a linked shipment does.
 */
export async function checkShipmentLinks(pool: Pool, tenantId: string): Promise<LinkCheckResult> {
  return runAsServer(() =>
    withOrg(pool, tenantId, async (client) => {
      const wanted = `
        select o.id as order_id, 'SHIPMENT_NOT_LINKED' as code,
               concat_ws(':', o.status, i.shopify_status, i.tracking_number) as evidence,
               jsonb_build_object('orderStatus', o.status, 'shopifyStatus', i.shopify_status,
                 'trackingNumber', i.tracking_number, 'trackingCompany', i.tracking_company) as facts,
               o.created_at < now() - ${OLD} as old
          from orders o
          left join lateral (
            select shopify_status, tracking_number, tracking_company from shopify_order_imports
             where organization_id = o.organization_id and order_id = o.id
             order by received_at desc limit 1) i on true
         where o.organization_id = $1 and ${custodyUnconfirmed("o")}
           -- A business that ships by hand has no courier record to wait for.
           and exists (select 1 from bosta_connections b where b.organization_id = $1 and b.active)
        union all
        select o.id, 'SHIPMENT_BEFORE_CONFIRMATION', o.status, jsonb_build_object('orderStatus', o.status), false
          from orders o
         where o.organization_id = $1 and o.status in ('pending', 'validated', 'on_hold') and ${hasLinkedShipment("o")}
        union all
        select o.id, 'DELIVERY_RESULT_CONFLICT', o.status, jsonb_build_object('orderStatus', o.status),
               o.created_at < now() - ${OLD}
          from orders o
         where o.organization_id = $1
           and ((o.status = 'delivered' and ${courierReturned("o")} and not ${courierDelivered("o")})
             or (o.status = 'returned_to_sender' and ${courierDelivered("o")} and not ${courierReturned("o")})
             -- Came back after one failed attempt as far as Shopify said, and
             -- delivered later; no parcel of the courier to decide it.
             or (o.status = 'returned_to_sender' and not ${hasLinkedShipment("o")}
                 and (select i.shopify_status from shopify_order_imports i where i.organization_id = $1 and i.order_id = o.id
                       order by i.received_at desc limit 1) = 'delivered')
             -- An old order the sync may not move: the courier has a result, the order doesn't.
             or (o.status in ('shipped', 'out_for_delivery') and o.created_at < now() - interval '60 days'
                 and (${courierDelivered("o")} or ${courierReturned("o")}) and not ${withCourier("o")})
             -- The same before it was sent: its newest parcel is already on its way or finished.
             or (o.status in ('confirmed', 'allocated', 'label_created') and o.created_at < now() - interval '60 days'
                 and (select s.status from shipments s where s.organization_id = $1 and s.order_id = o.id and s.status <> 'cancelled'
                       order by s.sequence desc, s.created_at desc limit 1) <> 'label_created'))
        union all
        select o.id, 'SHIPMENT_CREATE_UNCLEAR', q.id::text,
               jsonb_build_object('reference', o.order_number, 'requestedAt', q.created_at), false
          from shipment_requests q join orders o on o.organization_id = q.organization_id and o.id = q.order_id
         where q.organization_id = $1
           and (q.status = 'unknown' or (q.status = 'pending' and q.created_at < now() - interval '5 minutes'))
        union all
        select o.id, 'SHIPMENT_DUPLICATE', string_agg(s.tracking_number, ',' order by s.tracking_number),
               jsonb_build_object('trackingNumbers', jsonb_agg(s.tracking_number order by s.tracking_number)), false
          from shipments s join orders o on o.organization_id = s.organization_id and o.id = s.order_id
         where s.organization_id = $1 and nullif(btrim(s.tracking_number), '') is not null
           and s.status not in ('cancelled', 'delivered', 'returned_to_sender', 'lost_claim_required')
         group by o.id having count(*) > 1
        union all
        select o.id, 'SHIPMENT_OF_CANCELLED_ORDER', o.status, jsonb_build_object('orderStatus', o.status), false
          from orders o
         where o.organization_id = $1 and o.status = 'cancelled'
           and exists (select 1 from shipments s where s.organization_id = $1 and s.order_id = o.id
                        and nullif(btrim(s.tracking_number), '') is not null
                        and s.status not in ('cancelled', 'delivered', 'returned_to_sender', 'lost_claim_required'))
        union all
        select o.id, 'SHIPMENT_LOST', string_agg(s.tracking_number, ',' order by s.tracking_number),
               jsonb_build_object('orderStatus', o.status, 'trackingNumbers', jsonb_agg(s.tracking_number order by s.tracking_number)),
               max(s.updated_at) < now() - ${OLD}
          from shipments s join orders o on o.organization_id = s.organization_id and o.id = s.order_id
         where s.organization_id = $1 and s.status = 'lost_claim_required' and o.status not in ('cancelled', 'closed')
         group by o.id
        union all
        select o.id, 'FINAL_RESULT_UNKNOWN', o.status, jsonb_build_object('orderStatus', o.status), true
          from orders o
         where o.organization_id = $1 and ${withCourier("o")}
           and not exists (select 1 from shipments s join shipment_events e on e.shipment_id = s.id
                            where s.organization_id = $1 and s.order_id = o.id
                              and e.occurred_at > now() - ${OLD})`;
      const closed = await client.query(
        `with wanted as (${wanted})
         update exceptions x set status = 'resolved', resolution = 'auto: the order and its shipment agree now'
          where x.organization_id = $1 and x.status = 'open' and x.reason_code = any($2::text[])
            and not exists (select 1 from wanted w where w.order_id = x.order_id and w.code = x.reason_code)`,
        [tenantId, [...SHIPMENT_REVIEW_CODES]],
      );
      const opened = await client.query(
        `with wanted as (${wanted})
         insert into exceptions (organization_id, order_id, reason_code, status, metadata, due_at, overdue_notified_at)
         select $1, w.order_id, w.code, 'open', w.facts || jsonb_build_object('evidence', w.evidence, 'historical', w.old),
                now() + interval '7 days', case when w.old then now() end
           from wanted w
          where w.code = any($2::text[])
            and not exists (select 1 from exceptions x
                             where x.organization_id = $1 and x.order_id = w.order_id and x.reason_code = w.code
                               and (x.status = 'open'
                                 or (coalesce(x.resolution, '') not like 'auto:%' and x.metadata ->> 'evidence' = w.evidence)))
         on conflict do nothing`,
        [tenantId, [...SHIPMENT_REVIEW_CODES]],
      );
      return { opened: opened.rowCount ?? 0, closed: closed.rowCount ?? 0 };
    }),
  );
}

/**
 * A parcel that could belong to these orders, but not certainly: a person
 * chooses. Opened once per order and parcel, also after it was resolved.
 * With `untilRuledOut` it is asked again until someone says that the parcel
 * isn't this order's. Returns the orders for which nobody has said so.
 */
export async function openMatchConflict(
  pool: Pool,
  tenantId: string,
  orderIds: string[],
  parcel: { trackingNumber: string; reason: string },
  options: { untilRuledOut?: boolean } = {},
): Promise<string[]> {
  if (orderIds.length === 0) return [];
  return runAsServer(() =>
    withOrg(pool, tenantId, async (client) => {
      await client.query(
        `insert into exceptions (organization_id, order_id, reason_code, status, metadata, due_at)
         select $1, o.id, 'SHIPMENT_MATCH_CONFLICT', 'open',
                jsonb_build_object('evidence', $3::text, 'trackingNumber', $3::text, 'reason', $4::text), now() + interval '7 days'
           from orders o
          where o.organization_id = $1 and o.id = any($2::uuid[])
            and not exists (select 1 from exceptions x
                             where x.organization_id = $1 and x.order_id = o.id and x.reason_code = 'SHIPMENT_MATCH_CONFLICT'
                               and (x.status = 'open' or (x.metadata ->> 'evidence' = $3::text
                                                          and (not $5::boolean or x.outcome = 'not_this_order'))))
         on conflict do nothing`,
        [tenantId, orderIds, parcel.trackingNumber, parcel.reason, options.untilRuledOut ?? false],
      );
      const { rows } = await client.query<{ id: string }>(
        `select o.id from unnest($2::uuid[]) as o(id)
          where not exists (select 1 from exceptions x
                             where x.organization_id = $1 and x.order_id = o.id and x.reason_code = 'SHIPMENT_MATCH_CONFLICT'
                               and x.status = 'resolved' and x.outcome = 'not_this_order' and x.metadata ->> 'evidence' = $3)`,
        [tenantId, orderIds, parcel.trackingNumber],
      );
      return rows.map((r) => r.id);
    }),
  );
}

/** The parcel found its order: nothing left to choose between. */
export async function closeMatchConflicts(pool: Pool, tenantId: string, trackingNumber: string): Promise<void> {
  await runAsServer(() =>
    withOrg(pool, tenantId, (client) =>
      client.query(
        `update exceptions set status = 'resolved', resolution = 'auto: the parcel was linked'
          where organization_id = $1 and status = 'open' and reason_code = 'SHIPMENT_MATCH_CONFLICT'
            and metadata ->> 'evidence' = $2`,
        [tenantId, trackingNumber],
      ),
    ),
  );
}
