import type { PoolClient } from "pg";

import { PRODUCT_NAME_SQL, VARIANT_TITLE_SQL } from "../engineering/pg-store";
import type { Demand, PlanningRow } from "./types";

type Row = Record<string, unknown>;

const DEMAND_SELECT = `
  select d.*, v.sku, ${VARIANT_TITLE_SQL} as variant_title, p.id as product_id, ${PRODUCT_NAME_SQL} as product_name,
         o.order_number,
         coalesce((select sum(a.quantity) from mfg_allocations a
                     join mfg_order_lines l on l.id = a.mo_line_id
                     join mfg_orders m on m.id = l.mo_id
                    where a.demand_id = d.id and m.status not in ('cancelled', 'completed')), 0) as allocated_qty,
         coalesce((select sum(a.fulfilled_qty) from mfg_allocations a where a.demand_id = d.id), 0) as fulfilled_qty
    from mfg_demands d
    join variants v on v.id = d.variant_id and v.organization_id = d.organization_id
    join products p on p.id = v.product_id and p.organization_id = v.organization_id
    left join orders o on o.id = d.order_id and o.organization_id = d.organization_id`;

const toDemand = (r: Row): Demand => ({
  id: r.id as string,
  number: r.number as string,
  source: r.source as Demand["source"],
  orderId: (r.order_id as string | null) ?? null,
  orderNumber: (r.order_number as string | null) ?? null,
  orderLineId: (r.order_line_id as string | null) ?? null,
  variantId: r.variant_id as string,
  sku: r.sku as string,
  variantTitle: r.variant_title as string,
  productId: r.product_id as string,
  productName: r.product_name as string,
  quantity: Number(r.quantity),
  allocatedQty: Number(r.allocated_qty),
  fulfilledQty: Number(r.fulfilled_qty),
  dueDate: r.due_date == null ? null : toDateText(r.due_date),
  priority: r.priority as Demand["priority"],
  status: r.status as Demand["status"],
  notes: (r.notes as string | null) ?? null,
  createdAt: new Date(r.created_at as string).toISOString(),
});

/** A `date` column as YYYY-MM-DD, whatever the driver returns. */
export function toDateText(v: unknown): string {
  if (v instanceof Date) {
    const y = v.getFullYear();
    const m = String(v.getMonth() + 1).padStart(2, "0");
    const d = String(v.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  return String(v).slice(0, 10);
}

export async function listDemands(
  c: PoolClient,
  org: string,
  filter: { status?: string; variantId?: string; productId?: string },
): Promise<Demand[]> {
  const params: unknown[] = [org];
  const where = ["d.organization_id = $1"];
  if (filter.status) {
    params.push(filter.status);
    where.push(`d.status = $${params.length}`);
  }
  if (filter.variantId) {
    params.push(filter.variantId);
    where.push(`d.variant_id = $${params.length}`);
  }
  if (filter.productId) {
    params.push(filter.productId);
    where.push(`v.product_id = $${params.length}`);
  }
  const r = await c.query(
    `${DEMAND_SELECT} where ${where.join(" and ")}
      order by d.due_date asc nulls last, d.created_at asc limit 500`,
    params,
  );
  return r.rows.map(toDemand);
}

export async function getDemand(c: PoolClient, org: string, id: string): Promise<Demand | null> {
  const r = await c.query(`${DEMAND_SELECT} where d.organization_id = $1 and d.id = $2`, [org, id]);
  return r.rows[0] ? toDemand(r.rows[0]) : null;
}

export async function lockDemand(c: PoolClient, org: string, id: string): Promise<{ status: string; quantity: number; variantId: string } | null> {
  const r = await c.query(`select status, quantity, variant_id from mfg_demands where organization_id = $1 and id = $2 for update`, [org, id]);
  return r.rows[0] ? { status: r.rows[0].status, quantity: Number(r.rows[0].quantity), variantId: r.rows[0].variant_id } : null;
}

export async function variantExists(c: PoolClient, org: string, variantId: string): Promise<boolean> {
  const r = await c.query(`select 1 from variants where organization_id = $1 and id = $2`, [org, variantId]);
  return r.rows.length > 0;
}

export async function insertDemand(
  c: PoolClient,
  org: string,
  d: {
    number: string;
    source: string;
    orderId: string | null;
    orderLineId: string | null;
    variantId: string;
    quantity: number;
    dueDate: string | null;
    priority: string;
    notes: string | null;
    createdBy: string;
  },
): Promise<string> {
  const r = await c.query(
    `insert into mfg_demands (organization_id, number, source, order_id, order_line_id, variant_id, quantity,
                              due_date, priority, notes, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8::date,$9,$10,$11) returning id`,
    [org, d.number, d.source, d.orderId, d.orderLineId, d.variantId, d.quantity, d.dueDate, d.priority, d.notes, d.createdBy],
  );
  return r.rows[0].id as string;
}

export async function orderLines(
  c: PoolClient,
  org: string,
  orderId: string,
): Promise<{ id: string; variantId: string; quantity: number }[]> {
  const r = await c.query(
    `select l.id, l.variant_id, l.quantity from order_lines l
      where l.organization_id = $1 and l.order_id = $2 order by l.id`,
    [org, orderId],
  );
  return r.rows.map((row: Row) => ({ id: row.id as string, variantId: row.variant_id as string, quantity: Number(row.quantity) }));
}

/** "1234", "#1234" → both spellings, so either finds the order (and the index is used). */
function numberForms(text: string): string[] {
  const bare = text.trim().replace(/^#+/, "");
  return [...new Set([text.trim(), bare, `#${bare}`])];
}

/** The order's id, from its id or its number (with or without "#", or its previous number). */
export async function findOrder(
  c: PoolClient,
  org: string,
  ref: { orderId?: string | undefined; orderNumber?: string | undefined },
): Promise<{ id: string; orderNumber: string } | null> {
  const r = ref.orderId
    ? await c.query(`select id, order_number from orders where organization_id = $1 and id = $2`, [org, ref.orderId])
    : await c.query(
        `select id, order_number from orders
          where organization_id = $1
            and (order_number = any($3::text[]) or previous_order_number = any($3::text[]))
          order by (order_number = $2) desc, created_at desc
          limit 1`,
        [org, ref.orderNumber ?? "", numberForms(ref.orderNumber ?? "")],
      );
  return r.rows[0] ? { id: r.rows[0].id as string, orderNumber: r.rows[0].order_number as string } : null;
}

/** Quantity of the demand planned on manufacturing orders still running (not cancelled or completed). */
export async function allocatedQty(c: PoolClient, org: string, demandId: string): Promise<number> {
  const r = await c.query(
    `select coalesce(sum(a.quantity), 0) as q from mfg_allocations a
       join mfg_order_lines l on l.id = a.mo_line_id
       join mfg_orders m on m.id = l.mo_id
      where a.organization_id = $1 and a.demand_id = $2 and m.status not in ('cancelled', 'completed')`,
    [org, demandId],
  );
  return Number(r.rows[0].q);
}

export async function setDemandStatus(c: PoolClient, org: string, id: string, status: string): Promise<void> {
  await c.query(`update mfg_demands set status = $3, updated_at = now() where organization_id = $1 and id = $2`, [org, id, status]);
}

/** Open demand per variant with what is planned and what is in stock. */
export async function planningRows(c: PoolClient, org: string): Promise<Omit<PlanningRow, "toMake">[]> {
  const r = await c.query(
    `with open_demand as (
       select d.variant_id, sum(d.quantity) as qty, min(d.due_date) as earliest_due, count(*) as demand_count
         from mfg_demands d where d.organization_id = $1 and d.status = 'open'
        group by d.variant_id
     ), planned as (
       select d.variant_id, sum(a.quantity - a.fulfilled_qty) as qty
         from mfg_allocations a
         join mfg_demands d on d.id = a.demand_id
         join mfg_order_lines l on l.id = a.mo_line_id
         join mfg_orders m on m.id = l.mo_id
        where a.organization_id = $1 and d.status = 'open' and m.status not in ('cancelled', 'completed')
        group by d.variant_id
     ), fulfilled as (
       select d.variant_id, sum(a.fulfilled_qty) as qty
         from mfg_allocations a join mfg_demands d on d.id = a.demand_id
        where a.organization_id = $1 and d.status = 'open'
        group by d.variant_id
     ), stock as (
       select b.variant_id,
              sum(case when b.bucket = 'on_hand' then b.quantity else 0 end)
            - sum(case when b.bucket = 'reserved' then b.quantity else 0 end) as qty
         from stock_balances b
        where b.organization_id = $1 and b.variant_id in (select variant_id from open_demand)
        group by b.variant_id
     )
     select od.variant_id, v.sku, ${VARIANT_TITLE_SQL} as variant_title, p.id as product_id, ${PRODUCT_NAME_SQL} as product_name,
            od.qty - coalesce(f.qty, 0) as open_demand, coalesce(pl.qty, 0) as allocated, coalesce(s.qty, 0) as available_stock,
            od.earliest_due, od.demand_count,
            exists (select 1 from mfg_boms b where b.organization_id = $1 and b.product_id = p.id and b.status = 'active')
              and exists (select 1 from mfg_routings r where r.organization_id = $1 and r.product_id = p.id and r.status = 'active') as ready
       from open_demand od
       join variants v on v.id = od.variant_id
       join products p on p.id = v.product_id
       left join planned pl on pl.variant_id = od.variant_id
       left join fulfilled f on f.variant_id = od.variant_id
       left join stock s on s.variant_id = od.variant_id
      order by od.earliest_due asc nulls last, product_name, v.sku`,
    [org],
  );
  return r.rows.map((row: Row) => ({
    variantId: row.variant_id as string,
    sku: row.sku as string,
    variantTitle: row.variant_title as string,
    productId: row.product_id as string,
    productName: row.product_name as string,
    openDemand: Number(row.open_demand),
    allocated: Number(row.allocated),
    availableStock: Number(row.available_stock),
    earliestDue: row.earliest_due == null ? null : toDateText(row.earliest_due),
    demandCount: Number(row.demand_count),
    ready: row.ready === true,
  }));
}
