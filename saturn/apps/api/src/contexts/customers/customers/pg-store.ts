import { currentPhoneAccess } from "../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../infrastructure/supabase/with-org";
import type { Pool } from "pg";

import type {
  CustomerAddressRecord,
  CustomerListFilter,
  CustomerRecord,
  CustomerStore,
  CustomerSummary,
} from "./types";

interface CustomerRow {
  id: string;
  organization_id: string;
  phone: string;
  full_name: string | null;
  email: string | null;
  created_at: Date;
  updated_at: Date;
  orders_count?: number;
  total_spent_minor?: string | number | null;
  currency?: string | null;
  last_order_at?: Date | null;
}

interface AddressRow {
  id: string;
  organization_id: string;
  customer_id: string;
  line1: string;
  line2: string | null;
  city: string | null;
  governorate_code: string | null;
  raw_governorate: string | null;
  created_at: Date;
}

function toCustomer(row: CustomerRow): CustomerRecord {
  return {
    id: row.id,
    tenantId: row.organization_id,
    phone: row.phone,
    fullName: row.full_name,
    email: row.email,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.orders_count !== undefined
      ? {
          stats: {
            ordersCount: Number(row.orders_count),
            totalSpentMinor: Number(row.total_spent_minor ?? 0),
            currency: row.currency ?? null,
            lastOrderAt: row.last_order_at ?? null,
          },
        }
      : {}),
  };
}

function toAddress(row: AddressRow): CustomerAddressRecord {
  return {
    id: row.id,
    tenantId: row.organization_id,
    customerId: row.customer_id,
    line1: row.line1,
    line2: row.line2,
    city: row.city,
    governorateCode: row.governorate_code,
    rawGovernorate: row.raw_governorate,
    createdAt: row.created_at,
  };
}

/** Escapes LIKE wildcards so a search for "50%" matches literally. */
function likePattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

export class PgCustomerStore implements CustomerStore {
  constructor(private readonly pool: Pool) {}

  async create(record: CustomerRecord): Promise<void> {
    await withOrg(this.pool, record.tenantId, (client) =>
      client.query(
        `insert into customers
           (id, organization_id, phone, full_name, email, created_at, updated_at)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [
          record.id,
          record.tenantId,
          record.phone,
          record.fullName,
          record.email,
          record.createdAt,
          record.updatedAt,
        ],
      ),
    );
  }

  async getById(tenantId: string, id: string): Promise<CustomerRecord | null> {
    return withOrg(this.pool, tenantId, async (client) => {
      const result = await client.query<CustomerRow>(
        `select * from customers where organization_id = $1 and id = $2`,
        [tenantId, id],
      );
      const row = result.rows[0];
      return row ? toCustomer(row) : null;
    });
  }

  async update(
    tenantId: string,
    id: string,
    fields: Partial<Pick<CustomerRecord, "phone" | "fullName" | "email">>,
    updatedAt: Date,
  ): Promise<CustomerRecord | null> {
    return withOrg(this.pool, tenantId, async (client) => {
      const result = await client.query<CustomerRow>(
        `update customers set
           phone = coalesce($3, phone),
           full_name = case when $4 then $5 else full_name end,
           email = case when $6 then $7 else email end,
           updated_at = $8
         where organization_id = $1 and id = $2
         returning *`,
        [
          tenantId,
          id,
          fields.phone ?? null,
          "fullName" in fields,
          fields.fullName ?? null,
          "email" in fields,
          fields.email ?? null,
          updatedAt,
        ],
      );
      const row = result.rows[0];
      return row ? toCustomer(row) : null;
    });
  }

  async summary(tenantId: string): Promise<CustomerSummary> {
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{ total: number; with_orders: number; repeat: number; new_this_month: number }>(
        `select count(*)::int as total,
                count(*) filter (where n > 0)::int as with_orders,
                count(*) filter (where n > 1)::int as repeat,
                count(*) filter (where c.created_at >= date_trunc('month', now()))::int as new_this_month
           from customers c
           left join lateral (
             select count(*) as n from orders o
              where o.organization_id = c.organization_id and o.customer_id = c.id
                and o.status <> 'cancelled'
           ) s on true
          where c.organization_id = $1`,
        [tenantId],
      );
      const row = r.rows[0];
      return {
        total: row?.total ?? 0,
        withOrders: row?.with_orders ?? 0,
        repeat: row?.repeat ?? 0,
        newThisMonth: row?.new_this_month ?? 0,
      };
    });
  }

  async list(
    tenantId: string,
    filter: {
      q?: string;
      limit: number;
      cursor?: { createdAt: string; id: string } | null;
    } & CustomerListFilter,
  ): Promise<CustomerRecord[]> {
    return withOrg(this.pool, tenantId, async (client) => {
      const conditions = ["organization_id = $1"];
      const params: unknown[] = [tenantId];
      if (filter.q) {
        params.push(likePattern(filter.q));
        const p = params.length;
        // Phones are stored as +20…: "0101…" and "101…" find them too.
        const digits = filter.q.replace(/\D/g, "").replace(/^0+/, "");
        const others = (n: number) => `id in (select customer_id from customer_phones where organization_id = $1 and phone like $${n})`;
        // Whoever may not read a phone may not find it out by searching either.
        const mayRead = currentPhoneAccess() === "full";
        let phone = mayRead ? `phone ilike $${p} or ${others(p)}` : "false";
        if (mayRead && digits.length >= 3) {
          params.push(`%${digits}%`);
          phone = `(phone ilike $${p} or phone like $${params.length} or ${others(params.length)})`;
        }
        conditions.push(`(full_name ilike $${p} or email ilike $${p} or ${phone})`);
      }
      if (filter.cursor) {
        params.push(filter.cursor.createdAt, filter.cursor.id);
        conditions.push(
          `(created_at, id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`,
        );
      }
      if (filter.governorate) {
        params.push(filter.governorate);
        conditions.push(
          `exists (select 1 from addresses ga where ga.organization_id = customers.organization_id
                     and ga.customer_id = customers.id and ga.governorate_code = $${params.length})`,
        );
      }
      if (filter.hasCancelled) {
        conditions.push(
          `exists (select 1 from orders xo where xo.organization_id = customers.organization_id
                     and xo.customer_id = customers.id and xo.status = 'cancelled')`,
        );
      }
      if (filter.hasRefunded) {
        conditions.push(
          `exists (select 1 from orders ro
                     join shopify_order_imports ri on ri.organization_id = ro.organization_id and ri.order_id = ro.id
                    where ro.organization_id = customers.organization_id and ro.customer_id = customers.id
                      and (ri.refunded_minor > 0 or ri.financial_status in ('refunded', 'partially_refunded')))`,
        );
      }
      // Filters on the order totals apply after each customer's totals are known.
      const stats: string[] = [];
      if (filter.kind === "none") stats.push("s.orders_count = 0");
      if (filter.kind === "new") stats.push("s.orders_count = 1");
      if (filter.kind === "repeat") stats.push("s.orders_count >= 2");
      if (filter.minOrders !== undefined) {
        params.push(filter.minOrders);
        stats.push(`s.orders_count >= $${params.length}`);
      }
      if (filter.minSpentMinor !== undefined) {
        params.push(filter.minSpentMinor);
        stats.push(`s.total_spent_minor >= $${params.length}`);
      }
      if (filter.lastOrderSince) {
        params.push(filter.lastOrderSince);
        stats.push(`s.last_order_at >= $${params.length}::timestamptz`);
      }
      if (filter.lastOrderUntil) {
        params.push(filter.lastOrderUntil);
        stats.push(`s.last_order_at < $${params.length}::timestamptz`);
      }
      if (filter.firstOrderSince) {
        params.push(filter.firstOrderSince);
        stats.push(`s.first_order_at >= $${params.length}::timestamptz`);
      }
      if (filter.firstOrderUntil) {
        params.push(filter.firstOrderUntil);
        stats.push(`s.first_order_at < $${params.length}::timestamptz`);
      }
      if (filter.maxOrders !== undefined) {
        params.push(filter.maxOrders);
        stats.push(`s.orders_count <= $${params.length}`);
      }
      if (filter.maxSpentMinor !== undefined) {
        params.push(filter.maxSpentMinor);
        stats.push(`s.total_spent_minor <= $${params.length}`);
      }
      // Average order value over the orders that count (not cancelled);
      // a customer without such an order has no average and is left out.
      if (filter.minAvgMinor !== undefined) {
        params.push(filter.minAvgMinor);
        stats.push(`s.kept_count > 0 and s.total_spent_minor >= $${params.length}::bigint * s.kept_count`);
      }
      if (filter.maxAvgMinor !== undefined) {
        params.push(filter.maxAvgMinor);
        stats.push(`s.kept_count > 0 and s.total_spent_minor <= $${params.length}::bigint * s.kept_count`);
      }
      params.push(filter.limit);
      const totals = `left join lateral (
             select count(*)::int as orders_count,
                    coalesce(sum(o.total_minor) filter (where o.status <> 'cancelled'), 0) as total_spent_minor,
                    max(o.currency) as currency,
                    max(o.created_at) as last_order_at,
                    min(o.created_at) as first_order_at,
                    count(*) filter (where o.status <> 'cancelled')::int as kept_count
               from orders o
              where o.organization_id = c.organization_id and o.customer_id = c.id
           ) s on true`;
      // No total filter: the page of customers first, then each one's order
      // totals (an index lookup per customer on orders(customer_id)).
      // With one: customers newest first, kept while their totals match.
      const result = await client.query<CustomerRow>(
        stats.length === 0
          ? `select c.*, s.orders_count, s.total_spent_minor, s.currency, s.last_order_at
               from (select * from customers where ${conditions.join(" and ")}
                      order by created_at desc, id desc
                      limit $${params.length}) c
               ${totals}
              order by c.created_at desc, c.id desc`
          : `select c.*, s.orders_count, s.total_spent_minor, s.currency, s.last_order_at
               from (select * from customers where ${conditions.join(" and ")}) c
               ${totals}
              where ${stats.join(" and ")}
              order by c.created_at desc, c.id desc
              limit $${params.length}`,
        params,
      );
      return result.rows.map(toCustomer);
    });
  }

  async listAddresses(
    tenantId: string,
    customerId: string,
  ): Promise<CustomerAddressRecord[]> {
    return withOrg(this.pool, tenantId, async (client) => {
      const result = await client.query<AddressRow>(
        `select * from addresses
          where organization_id = $1 and customer_id = $2
          order by created_at desc, id desc`,
        [tenantId, customerId],
      );
      return result.rows.map(toAddress);
    });
  }
}
