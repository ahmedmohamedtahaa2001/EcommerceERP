import type { Pool } from "pg";

import { withOrg } from "../supabase/with-org";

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

export class DashboardService {
  constructor(private readonly pool: Pool) {}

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
