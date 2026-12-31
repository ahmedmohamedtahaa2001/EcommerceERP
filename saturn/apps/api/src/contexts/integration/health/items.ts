import type { Pool } from "pg";

import type { HealthItem, HealthItemsResponse, HealthProvider } from "@saturn/contracts";

import { withOrg } from "../../../infrastructure/supabase/with-org";

/** An order that failed so often is not tried again by itself (`FAILED_IMPORT_MAX_ATTEMPTS`). */
const IMPORT_TRIES = 10;
const MOST = 200;

/**
 * Every single record that is not in step, wherever its story is kept: orders
 * that did not enter, order states and edits Shopify did not take, customers,
 * costs, stock lines and products a sync could not bring over, webhooks that
 * gave up, parcels nobody knows the fate of. One shape, so a person sees what
 * failed, why, and what happens next. Read-only; row security decides what
 * the caller sees, and `callerMaySeeWebhooks` what an API key does.
 * `withoutOwnLists` leaves out edits and webhooks, for a screen that lists them apart.
 */
export async function listHealthItems(
  pool: Pool, tenantId: string, filter: { provider?: HealthProvider | undefined; limit?: number | undefined; withoutOwnLists?: boolean | undefined }, callerMaySeeWebhooks: boolean,
): Promise<HealthItemsResponse> {
  const limit = Math.min(Math.max(Math.floor(filter.limit ?? 100), 1), MOST);
  return withOrg(pool, tenantId, async (c) => {
    const r = await c.query<Omit<HealthItem, "firstFailedAt" | "lastAttemptAt" | "lastSuccessAt" | "nextAttemptAt"> & {
      firstFailedAt: Date | null; lastAttemptAt: Date | null; lastSuccessAt: Date | null; nextAttemptAt: Date | null; total: string;
    }>(
      `with items as (
         select 'record' as source, null::uuid as id, provider, entity, operation, external_id as "externalId", internal_id as "internalId",
                (select v.sku from variants v where v.organization_id = $1 and v.id = internal_id) as label,
                case kind when 'unclear' then 'unclear' else 'failed' end as state, kind = 'temporary' as "mayPass", attempts,
                first_failed_at as "firstFailedAt", last_attempt_at as "lastAttemptAt", null::timestamptz as "lastSuccessAt", null::timestamptz as "nextAttemptAt",
                error, null::text as code, 'next-sync' as next
           from sync_item_problems where organization_id = $1 and closed_at is null
         union all
         select 'import', id, 'shopify', 'order', 'import', shopify_order_id, order_id, shopify_order_name,
                'failed', false, attempts, received_at, updated_at, null,
                case when attempts < $2 then updated_at + interval '1 hour' end,
                coalesce(error_detail, error_code), error_code, case when attempts < $2 then 'next-sync' else 'person' end
           from shopify_order_imports where organization_id = $1 and status = 'failed'
         union all
         -- Until Shopify's own state has caught up, whoever changed it.
         select 'order-status', i.id, 'shopify', 'order', 'push', i.shopify_order_id, i.order_id, i.shopify_order_name,
                'failed', false, null, null, null, i.pushed_at, null, i.push_error, null, 'person'
           from shopify_order_imports i join orders o on o.id = i.order_id and o.organization_id = $1
          where i.organization_id = $1 and i.push_error is not null
            and case when o.status = 'cancelled' then i.shopify_status is distinct from 'cancelled'
                     else coalesce(i.shopify_status, 'open') = 'open' end
         union all
         select 'edit', id, 'shopify', kind, 'push', null, entity_id, null,
                case when kind = 'stock' and detail ? 'sent_at' then 'unclear' else 'failed' end, false, attempts,
                created_at, last_attempt_at, null, null, last_error, null, 'person'
           from shopify_pending_writes where organization_id = $1 and status = 'failed' and done_at is null
         union all
         select 'webhook', id, provider, topic, 'receive', external_resource_id, null, null,
                'failed', false, attempts, received_at, claimed_at, null, null, last_error, null, 'person'
           from integration_inbox where organization_id = $1 and status = 'dead' and $3
         union all
         select 'parcel', q.id, 'bosta', 'parcel', 'push', q.unique_reference, q.order_id, o.order_number,
                'unclear', false, null, q.created_at, q.created_at, null, null, null, null, 'person'
           from shipment_requests q left join orders o on o.id = q.order_id and o.organization_id = $1
          where q.organization_id = $1 and (q.status = 'unknown' or (q.status = 'pending' and q.created_at < now() - interval '10 minutes'))
       )
       select *, count(*) over () as total from items where ($4::text is null or provider = $4)
          and (not $6 or source not in ('edit', 'webhook'))
        order by state = 'unclear' desc, coalesce("lastAttemptAt", "firstFailedAt") desc nulls last limit $5`,
      [tenantId, IMPORT_TRIES, callerMaySeeWebhooks, filter.provider ?? null, limit, filter.withoutOwnLists ?? false]);
    const at = (d: Date | null) => d?.toISOString() ?? null;
    return {
      total: Number(r.rows[0]?.total ?? 0),
      webhooksHidden: !callerMaySeeWebhooks,
      items: r.rows.map(({ total: _total, ...x }) => ({
        ...x, firstFailedAt: at(x.firstFailedAt), lastAttemptAt: at(x.lastAttemptAt), lastSuccessAt: at(x.lastSuccessAt), nextAttemptAt: at(x.nextAttemptAt),
      })),
    };
  });
}
