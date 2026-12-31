import type { Pool } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import { codOpen, codOutstanding, courierOwes, sentNotConfirmed } from "../../finance/payments/collection-sql";

/**
 * "Needs you now" and the setup checklist for the dashboard (Bosla
 * comparison, batch 1). Counts are computed in SQL — never by fetching whole
 * lists — and every queue is longest-waiting first.
 */

export interface WaitingOrder {
  orderId: string;
  orderNumber: string;
  status: string;
  totalMinor: number;
  /** When the order entered its current status. */
  since: Date;
  waitingHours: number;
}

export interface AttentionQueue {
  count: number;
  oldest: WaitingOrder[];
}

export interface Attention {
  toConfirm: AttentionQueue;
  toShip: AttentionQueue;
  onHold: AttentionQueue;
  problems: {
    count: number;
    overdue: number;
    oldest: { exceptionId: string; orderId: string; orderNumber: string; reasonCode: string; dueAt: Date }[];
  };
}

export const SETUP_ITEMS = [
  "store_connected",
  "courier_connected",
  "location_added",
  "product_active",
  "unit_costs",
  "team_invited",
  "first_order",
  "business_costs",
] as const;
export type SetupItem = (typeof SETUP_ITEMS)[number];

export interface SetupChecklist {
  items: { key: SetupItem; done: boolean; href: string }[];
  doneCount: number;
  total: number;
}

const HREF: Record<SetupItem, string> = {
  store_connected: "/integrations",
  courier_connected: "/integrations",
  location_added: "/inventory/locations",
  product_active: "/products",
  unit_costs: "/finance/costs",
  team_invited: "/users",
  first_order: "/orders/new",
  business_costs: "/finance/costs",
};

const QUEUES = {
  toConfirm: ["pending", "validated"],
  toShip: ["confirmed", "allocated"],
  onHold: ["on_hold"],
} as const;

/** Selling items about to run out: "stock" and "sold" of the last 30 days, for $1. Low is a week of sales, or two pieces. */
export const RUNNING_OUT = `with sold as (
           select ol.variant_id, sum(ol.quantity) as units from order_lines ol
             join orders o on o.id = ol.order_id
            where ol.organization_id = $1 and o.created_at > now() - interval '30 days' and o.status <> 'cancelled'
            group by ol.variant_id),
         stock as (
           select v.id, v.sku,
                  coalesce(sum(b.quantity) filter (where b.bucket = 'on_hand'), 0)
                  - coalesce(sum(b.quantity) filter (where b.bucket = 'reserved'), 0) as available
             from variants v left join stock_balances b on b.organization_id = v.organization_id and b.variant_id = v.id
            where v.organization_id = $1 group by v.id, v.sku)`;
export const IS_LOW = "s.available <= greatest(2, ceil(d.units / 4.0))";

export class DashboardService {
  constructor(private readonly pool: Pool) {}

  /**
   * The few things that need someone today, each with a count, the money at
   * stake where it applies, and the oldest examples: late orders, stock
   * about to run out, failed deliveries, unanswered tickets, COD the courier
   * hasn't paid, and a failed sync.
   */
  async today(tenantId: string, canSeeMoney = true): Promise<TodayDigest> {
    return withOrg(this.pool, tenantId, async (c) => {
      const one = async <T extends Record<string, unknown>>(sql: string): Promise<T> =>
        (await c.query<T>(sql, [tenantId])).rows[0]!;
      const late = await one<{ n: number; minor: string; examples: Array<{ id: string; number: string; days: number }> | null }>(
        `select count(*)::int as n, coalesce(sum(total_minor) filter (where currency = (select default_currency from organizations where id = $1)), 0) as minor,
                (select json_agg(x) from (select id, order_number as number,
                        floor(extract(epoch from now() - created_at) / 86400)::int as days
                   from orders where organization_id = $1
                    and status in ('pending', 'validated', 'on_hold', 'confirmed', 'allocated')
                    and created_at < now() - interval '3 days'
                  order by created_at limit 3) x) as examples
           from orders where organization_id = $1
            and status in ('pending', 'validated', 'on_hold', 'confirmed', 'allocated')
            and created_at < now() - interval '3 days'`,
      );
      const low = await one<{ n: number; examples: Array<{ sku: string; available: number }> | null }>(
        `${RUNNING_OUT}
         select count(*)::int as n,
                (select json_agg(x) from (select s2.sku, s2.available from stock s2 join sold d2 on d2.variant_id = s2.id
                                            where s2.available <= greatest(2, ceil(d2.units / 4.0))
                                            order by s2.available limit 3) x) as examples
           from stock s join sold d on d.variant_id = s.id
          where s.available <= greatest(2, ceil(d.units / 4.0))`,
      );
      const failed = await one<{ n: number }>(
        `select count(*)::int as n from orders where organization_id = $1
            and status = 'returned_to_sender' and updated_at > now() - interval '7 days'`,
      );
      const tickets = await one<{ n: number; breached: number }>(
        `select count(*)::int as n, count(*) filter (where sla_due_at < now())::int as breached
           from tickets where organization_id = $1
            and status not in ('resolved', 'closed') and first_response_at is null`,
      );
      const cod = await one<{ n: number; minor: string }>(
        `select count(*)::int as n,
                coalesce(sum(${codOutstanding("p")}) filter (where o.currency = (select default_currency from organizations where id = $1)), 0) as minor
           from orders o join payments p on p.organization_id = o.organization_id and p.order_id = o.id and p.method = 'cod'
          where o.organization_id = $1 and ${courierOwes("o", "p")}
            and o.updated_at < now() - interval '7 days'`,
      );
      const unconfirmed = await one<{ n: number; minor: string }>(
        `select count(*)::int as n,
                coalesce(sum(${codOutstanding("p")}) filter (where ${codOpen("p")} and o.currency = (select default_currency from organizations where id = $1)), 0) as minor
           from orders o left join payments p on p.organization_id = o.organization_id and p.order_id = o.id and p.method = 'cod'
          where o.organization_id = $1 and ${sentNotConfirmed("o")}`,
      );
      const sync = await one<{ status: string | null; at: Date | null }>(
        `select status, started_at as at from sync_runs where organization_id = $1
          order by started_at desc limit 1`,
      ).catch(() => ({ status: null, at: null }));
      return {
        lateOrders: { count: late.n, valueMinor: Number(late.minor), examples: late.examples ?? [] },
        lowStock: { count: low.n, examples: low.examples ?? [] },
        failedDeliveries: { count: failed.n },
        unansweredTickets: { count: tickets.n, overdue: tickets.breached },
        // Money totals are for people who may read finance.
        codUnpaid: canSeeMoney ? { count: cod.n, valueMinor: Number(cod.minor) } : null,
        shippedNotConfirmed: { count: unconfirmed.n, valueMinor: canSeeMoney ? Number(unconfirmed.minor) : null },
        syncProblem: sync?.status === "failed" || sync?.status === "partial",
      };
    });
  }

  async attention(tenantId: string, now: Date = new Date(), limit = 5): Promise<Attention> {
    return withOrg(this.pool, tenantId, async (c) => {
      const queue = async (statuses: readonly string[]): Promise<AttentionQueue> => {
        const { rows: [count] } = await c.query<{ n: number }>(
          "select count(*)::int as n from orders where organization_id = $1 and status = any($2)",
          [tenantId, statuses],
        );
        const { rows } = await c.query<{
          id: string; order_number: string; status: string; total_minor: number; since: Date;
        }>(
          `select o.id, o.order_number, o.status, o.total_minor,
                  coalesce((select max(e.created_at) from order_events e
                             where e.order_id = o.id and e.to_status = o.status), o.created_at) as since
             from orders o
            where o.organization_id = $1 and o.status = any($2)
            order by since asc
            limit $3`,
          [tenantId, statuses, limit],
        );
        return {
          count: count!.n,
          oldest: rows.map((r) => ({
            orderId: r.id,
            orderNumber: r.order_number,
            status: r.status,
            totalMinor: Number(r.total_minor),
            since: r.since,
            waitingHours: Math.max(0, Math.floor((now.getTime() - new Date(r.since).getTime()) / 3_600_000)),
          })),
        };
      };

      const [toConfirm, toShip, onHold] = [
        await queue(QUEUES.toConfirm),
        await queue(QUEUES.toShip),
        await queue(QUEUES.onHold),
      ];
      const { rows: [p] } = await c.query<{ n: number; overdue: number }>(
        `select count(*)::int as n, count(*) filter (where due_at < $2)::int as overdue
           from exceptions where organization_id = $1 and status = 'open'`,
        [tenantId, now],
      );
      const { rows: problems } = await c.query<{
        id: string; order_id: string; order_number: string; reason_code: string; due_at: Date;
      }>(
        `select x.id, x.order_id, o.order_number, x.reason_code, x.due_at
           from exceptions x join orders o on o.id = x.order_id
          where x.organization_id = $1 and x.status = 'open'
          order by x.due_at asc
          limit $2`,
        [tenantId, limit],
      );
      return {
        toConfirm,
        toShip,
        onHold,
        problems: {
          count: p!.n,
          overdue: p!.overdue,
          oldest: problems.map((r) => ({
            exceptionId: r.id,
            orderId: r.order_id,
            orderNumber: r.order_number,
            reasonCode: r.reason_code,
            dueAt: r.due_at,
          })),
        },
      };
    });
  }

  /** What's left to set up, from the data itself (nothing to tick by hand). */
  async checklist(tenantId: string): Promise<SetupChecklist> {
    return withOrg(this.pool, tenantId, async (c) => {
      const { rows: [r] } = await c.query<Record<SetupItem, boolean>>(
        `select
           exists (select 1 from shopify_connections where organization_id = $1 and active) as store_connected,
           exists (select 1 from bosta_connections where organization_id = $1 and active) as courier_connected,
           exists (select 1 from locations where organization_id = $1) as location_added,
           exists (select 1 from products where organization_id = $1 and status = 'active') as product_active,
           exists (select 1 from variant_costs where organization_id = $1) as unit_costs,
           (select count(*) from memberships where organization_id = $1 and active) > 1 as team_invited,
           exists (select 1 from orders where organization_id = $1) as first_order,
           exists (select 1 from business_costs where organization_id = $1) as business_costs`,
        [tenantId],
      );
      const items = SETUP_ITEMS.map((key) => ({ key, done: Boolean(r![key]), href: HREF[key] }));
      return { items, doneCount: items.filter((i) => i.done).length, total: items.length };
    });
  }
}

export interface TodayDigest {
  lateOrders: { count: number; valueMinor: number; examples: Array<{ id: string; number: string; days: number }> };
  lowStock: { count: number; examples: Array<{ sku: string; available: number }> };
  failedDeliveries: { count: number };
  unansweredTickets: { count: number; overdue: number };
  /** Null for people who may not read finance. */
  codUnpaid: { count: number; valueMinor: number } | null;
  /** Marked as sent, but no courier confirms having the parcel. */
  shippedNotConfirmed: { count: number; valueMinor: number | null };
  syncProblem: boolean;
}
