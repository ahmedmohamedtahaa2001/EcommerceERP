import type { Pool } from "pg";

import { currentUserId, runAsServer } from "../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../infrastructure/supabase/with-org";

/** Which parts of the other contexts' work this person may read. */
export interface RelatedRights {
  refunds: boolean;
  customers: boolean;
}

/**
 * What other parts of SATURN know about one order, for reading only. Returns,
 * refunds, calls and tickets are decided in their own modules. A part this
 * person may not see is null, which is not the same as an empty list.
 */
export interface OrderRelated {
  problems: Array<{ id: string; reasonCode: string; since: string; dueAt: string | null; waitingFor: string | null; ownerName: string | null }>;
  returns: Array<{ id: string; status: string; reasonCode: string; kind: string; createdAt: string; units: number; sellable: number; notSellable: number }>;
  refunds: Array<{ id: string; status: string; amountMinor: number; currency: string; createdAt: string }> | null;
  call: { status: string; attempts: number; lastResult: string | null; assignedName: string | null; nextAt: string | null; messages: number; lastMessageAt: string | null; messageStatus: string | null } | null;
  tickets: Array<{ id: string; subject: string | null; type: string; status: string; priority: string; createdAt: string }> | null;
  otherOrders: { total: number; latest: Array<{ id: string; orderNumber: string; status: string; totalMinor: number; currency: string; createdAt: string }> } | null;
}

const iso = (at: Date | null): string | null => at?.toISOString() ?? null;

export class PgOrderRelatedStore {
  constructor(private readonly pool: Pool) {}

  async read(tenantId: string, orderId: string, rights: RelatedRights): Promise<OrderRelated> {
    return withOrg(this.pool, tenantId, async (c) => {
      const many = async <T extends object>(sql: string) => (await c.query<T>(sql, [tenantId, orderId])).rows;
      const problems = await many<{ id: string; reason_code: string; created_at: Date; due_at: Date | null; waiting_for: string | null; owner: string | null }>(
        `select id, reason_code, created_at, due_at, waiting_for, app_member_name(organization_id, owner_id) as owner
           from exceptions where organization_id = $1 and order_id = $2 and status = 'open' order by created_at limit 50`);
      const returns = await many<{ id: string; status: string; reason_code: string; kind: string; created_at: Date; units: number; sellable: number; not_sellable: number }>(
        `select r.id, r.status, r.reason_code, r.kind, r.created_at,
                coalesce((select sum(l.quantity) from return_lines l where l.organization_id = $1 and l.return_id = r.id), 0)::int as units,
                coalesce((select sum(i.quantity) from return_inspections i where i.organization_id = $1 and i.return_id = r.id and i.outcome = 'sellable'), 0)::int as sellable,
                coalesce((select sum(i.quantity) from return_inspections i where i.organization_id = $1 and i.return_id = r.id and i.outcome in ('damaged', 'rejected')), 0)::int as not_sellable
           from returns r where r.organization_id = $1 and r.order_id = $2 order by r.created_at desc limit 20`);
      const refunds = rights.refunds ? await many<{ id: string; status: string; amount_minor: number; currency: string; created_at: Date }>(
        `select id, status, amount_minor, currency, created_at from refunds where organization_id = $1 and order_id = $2 order by created_at desc limit 20`) : null;
      const call = (await many<{ status: string; attempts: number; last_result: string | null; assigned: string | null; next_attempt_at: Date | null; sends: number; last_sent_at: Date | null; message_status: string | null }>(
        `select t.status, t.attempts, t.last_result, app_member_name(t.organization_id, t.assigned_to) as assigned, t.next_attempt_at, t.sends, t.last_sent_at, d.status as message_status
           from cod_tasks t left join message_deliveries d on d.organization_id = t.organization_id and d.provider_message_id = t.last_message_id and d.channel = t.last_channel
          where t.organization_id = $1 and t.order_id = $2 order by t.created_at desc limit 1`))[0];
      const tickets = rights.customers ? await many<{ id: string; subject: string | null; type: string; status: string; priority: string; created_at: Date }>(
        `select id, subject, type, status, priority, created_at from tickets where organization_id = $1 and order_id = $2 order by created_at desc limit 20`) : null;
      const others = rights.customers ? await many<{ id: string; order_number: string; status: string; total_minor: number; currency: string; created_at: Date; total: number }>(
        `select o.id, o.order_number, o.status, o.total_minor, o.currency, o.created_at, count(*) over ()::int as total
           from orders o where o.organization_id = $1 and o.id <> $2 and o.customer_id = (select customer_id from orders where organization_id = $1 and id = $2)
          order by o.created_at desc limit 5`) : null;
      return {
        problems: problems.map((p) => ({ id: p.id, reasonCode: p.reason_code, since: p.created_at.toISOString(), dueAt: iso(p.due_at), waitingFor: p.waiting_for, ownerName: p.owner })),
        returns: returns.map((r) => ({ id: r.id, status: r.status, reasonCode: r.reason_code, kind: r.kind, createdAt: r.created_at.toISOString(), units: r.units, sellable: r.sellable, notSellable: r.not_sellable })),
        refunds: refunds?.map((r) => ({ id: r.id, status: r.status, amountMinor: r.amount_minor, currency: r.currency, createdAt: r.created_at.toISOString() })) ?? null,
        call: call ? {
          status: call.status, attempts: call.attempts, lastResult: call.last_result, assignedName: call.assigned, nextAt: iso(call.next_attempt_at),
          messages: call.sends, lastMessageAt: iso(call.last_sent_at), messageStatus: call.message_status,
        } : null,
        tickets: tickets?.map((t) => ({ id: t.id, subject: t.subject, type: t.type, status: t.status, priority: t.priority, createdAt: t.created_at.toISOString() })) ?? null,
        otherOrders: others ? {
          total: others[0]?.total ?? 0,
          latest: others.map((o) => ({ id: o.id, orderNumber: o.order_number, status: o.status, totalMinor: o.total_minor, currency: o.currency, createdAt: o.created_at.toISOString() })),
        } : null,
      };
    });
  }

  /**
   * The warehouses this person can check an order against: where they may hold
   * stock. By name, also without the right to open the warehouse screens.
   */
  async checkLocations(tenantId: string): Promise<Array<{ id: string; name: string; code: string | null }>> {
    const mine = await withOrg(this.pool, tenantId, async (c) =>
      (await c.query<{ everywhere: boolean; ids: string[] }>("select $1 = any (app_all_location_orgs()) as everywhere, app_my_locations() as ids", [tenantId])).rows[0]!);
    const everywhere = mine.everywhere || currentUserId() === null;
    return runAsServer(() => withOrg(this.pool, tenantId, async (c) =>
      (await c.query<{ id: string; name: string; code: string | null }>("select id, name, code from locations where organization_id = $1 and ($2 or id = any($3::uuid[])) order by created_at, id limit 200", [tenantId, everywhere, mine.ids])).rows));
  }
}
