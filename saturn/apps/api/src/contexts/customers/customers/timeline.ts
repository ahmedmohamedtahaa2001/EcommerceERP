import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";

import { actorAndTenant, requirePermission, requirePrincipal, type RequestAuthenticator } from "../../platform/auth/context";
import { withOrg } from "../../../infrastructure/supabase/with-org";

/** One thing that happened with a customer. */
export interface TimelineEvent {
  at: string;
  kind: "order_placed" | "order_status" | "ticket_opened" | "ticket_resolved" | "return_opened" | "refund";
  orderId: string | null;
  orderNumber: string | null;
  ticketId: string | null;
  /** Status, ticket subject, refund amount (minor) — depends on kind. */
  detail: string | null;
  amountMinor: number | null;
  currency: string | null;
}

/**
 * A customer's whole history in one list, newest first: orders placed and
 * every status they went through, tickets opened and resolved, returns and
 * refunds. One query (union), capped at 200 events.
 */
export class CustomerTimelineService {
  constructor(private readonly pool: Pool) {}

  async timeline(tenantId: string, customerId: string): Promise<TimelineEvent[]> {
    return withOrg(this.pool, tenantId, async (c) => {
      const r = await c.query<{
        at: Date; kind: TimelineEvent["kind"]; order_id: string | null; order_number: string | null;
        ticket_id: string | null; detail: string | null; amount_minor: string | null; currency: string | null;
      }>(
        `select * from (
           select o.created_at as at, 'order_placed' as kind, o.id as order_id, o.order_number,
                  null::uuid as ticket_id, o.channel as detail, o.total_minor as amount_minor, o.currency
             from orders o where o.organization_id = $1 and o.customer_id = $2
           union all
           select e.created_at, 'order_status', o.id, o.order_number, null, e.to_status, null, null
             from order_events e join orders o on o.id = e.order_id
            where e.organization_id = $1 and o.customer_id = $2 and e.event_type = 'status_changed'
           union all
           select t.created_at, 'ticket_opened', t.order_id, o.order_number, t.id, coalesce(t.subject, t.type), null, null
             from tickets t left join orders o on o.id = t.order_id
            where t.organization_id = $1 and t.customer_id = $2
           union all
           select t.resolved_at, 'ticket_resolved', t.order_id, o.order_number, t.id, coalesce(t.subject, t.type), null, null
             from tickets t left join orders o on o.id = t.order_id
            where t.organization_id = $1 and t.customer_id = $2 and t.resolved_at is not null
           union all
           select rt.created_at, 'return_opened', o.id, o.order_number, null, rt.reason_code, null, null
             from returns rt join orders o on o.id = rt.order_id
            where rt.organization_id = $1 and o.customer_id = $2
           union all
           select rf.created_at, 'refund', o.id, o.order_number, null, rf.status, rf.amount_minor, rf.currency
             from refunds rf join orders o on o.id = rf.order_id
            where rf.organization_id = $1 and o.customer_id = $2
         ) events
         order by at desc limit 200`,
        [tenantId, customerId],
      );
      return r.rows.map((row) => ({
        at: row.at.toISOString(),
        kind: row.kind,
        orderId: row.order_id,
        orderNumber: row.order_number,
        ticketId: row.ticket_id,
        detail: row.detail,
        amountMinor: row.amount_minor === null ? null : Number(row.amount_minor),
        currency: row.currency,
      }));
    });
  }
}

export function registerCustomerTimelineRoutes(
  app: FastifyInstance,
  options: { requestAuth: RequestAuthenticator; timeline: CustomerTimelineService },
): void {
  app.get(
    "/v1/customers/:id/timeline",
    { preHandler: requirePermission(options.requestAuth, "customers:read") },
    async (request, reply) => {
      const { tenantId } = actorAndTenant(requirePrincipal(request));
      const { id } = request.params as { id: string };
      if (!/^[0-9a-f-]{36}$/i.test(id)) {
        reply.status(404);
        return { error: "Customer not found." };
      }
      return { events: await options.timeline.timeline(tenantId, id) };
    },
  );
}
