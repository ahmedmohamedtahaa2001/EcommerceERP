import { withOrg } from "../../../infrastructure/supabase/with-org";
import { randomUUID } from "node:crypto";
import { VALIDATION_REASON_CODES } from "./validation-service";

import type { PricedOrderRequest } from "./pricing";
import type { Pool, PoolClient } from "pg";

import { allocateOrderNumber } from "./order-number";
import { eventSourceOf } from "./types";
import type {
  OrderEventContext,
  AddressRecord,
  CustomerRecord,
  OrderLineRecord,
  OrderListItem,
  OrderRecord,
  OrderStore,
  OrderSummary,
  OrderWindowFilter,
  OrderWithDetails,
  PaymentRecord,
} from "./types";

interface OrderRow {
  id: string;
  organization_id: string;
  order_number: string;
  customer_id: string;
  address_id: string | null;
  status: string;
  currency: string;
  channel: string;
  external_order_id: string | null;
  source_order_name?: string | null;
  idempotency_key: string | null;
  idempotency_body_hash: string | null;
  created_at: Date;
  updated_at: Date;
  subtotal_minor?: number;
  discount_minor?: number;
  shipping_fee_minor?: number;
  tax_minor?: number;
  total_minor?: number;
}

interface OrderListRow extends OrderRow {
  customer_name: string | null;
  customer_phone: string | null;
  governorate: string | null;
  total_minor: number;
  items_count: number;
  payment_method: string | null;
}

interface OrderLineRow {
  id: string;
  organization_id: string;
  order_id: string;
  variant_id: string;
  sku: string;
  quantity: number;
  unit_price_minor: number;
  currency: string;
}

interface PaymentRow {
  id: string;
  organization_id: string;
  order_id: string;
  method: string;
  amount_minor: number;
  collected_minor: number;
  collected_at: Date | null;
  currency: string;
  status: string;
  created_at: Date;
  updated_at: Date;
}

interface CustomerRow {
  id: string;
  organization_id: string;
  phone: string;
  full_name: string | null;
  created_at: Date;
  updated_at: Date;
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

function toOrderListItem(row: OrderListRow): OrderListItem {
  return {
    ...toOrder(row),
    customerName: row.customer_name,
    customerPhone: row.customer_phone ?? "",
    governorate: row.governorate,
    totalMinor: row.total_minor,
    itemsCount: row.items_count,
    paymentMethod: row.payment_method,
  };
}

function toOrder(row: OrderRow): OrderRecord {
  return {
    id: row.id,
    tenantId: row.organization_id,
    orderNumber: row.order_number,
    customerId: row.customer_id,
    addressId: row.address_id,
    status: row.status,
    currency: row.currency,
    channel: row.channel,
    externalOrderId: row.external_order_id,
    sourceOrderName: row.source_order_name ?? null,
    idempotencyKey: row.idempotency_key,
    idempotencyBodyHash: row.idempotency_body_hash,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.total_minor === undefined
      ? {}
      : {
          amounts: {
            subtotalMinor: Number(row.subtotal_minor ?? 0),
            discountMinor: Number(row.discount_minor ?? 0),
            shippingMinor: Number(row.shipping_fee_minor ?? 0),
            taxMinor: Number(row.tax_minor ?? 0),
            totalMinor: Number(row.total_minor),
          },
        }),
  };
}

function toLine(row: OrderLineRow): OrderLineRecord {
  return {
    id: row.id,
    tenantId: row.organization_id,
    orderId: row.order_id,
    variantId: row.variant_id,
    sku: row.sku,
    quantity: row.quantity,
    unitPriceMinor: row.unit_price_minor,
    currency: row.currency,
  };
}

function toPayment(row: PaymentRow): PaymentRecord {
  return {
    id: row.id,
    tenantId: row.organization_id,
    orderId: row.order_id,
    method: row.method,
    amountMinor: row.amount_minor,
    collectedMinor: row.collected_minor,
    currency: row.currency,
    status: row.status,
    collectedAt: row.collected_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toCustomer(row: CustomerRow): CustomerRecord {
  return {
    id: row.id,
    tenantId: row.organization_id,
    phone: row.phone,
    fullName: row.full_name,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** An order's customer for someone who may not see customers. */
function hiddenCustomer(order: OrderRow): CustomerRecord {
  return {
    id: order.customer_id,
    tenantId: order.organization_id,
    phone: "",
    fullName: null,
    createdAt: order.created_at,
    updatedAt: order.updated_at,
  };
}

function toAddress(row: AddressRow): AddressRecord {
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

/** The Shopify order number ("#1234") of an imported order (orders `o`). */
const SOURCE_ORDER_NAME = `(select i.shopify_order_name from shopify_order_imports i
   where i.organization_id = o.organization_id and i.order_id = o.id
   limit 1) as source_order_name`;

async function loadDetails(
  client: PoolClient,
  tenantId: string,
  orderId: string,
): Promise<OrderWithDetails | null> {
  const orderResult = await client.query<OrderRow>(
    `select o.*, ${SOURCE_ORDER_NAME} from orders o where o.organization_id = $1 and o.id = $2`,
    [tenantId, orderId],
  );
  const orderRow = orderResult.rows[0];
  if (!orderRow) {
    return null;
  }
  const linesResult = await client.query<OrderLineRow>(
    `select * from order_lines where organization_id = $1 and order_id = $2 order by id asc`,
    [tenantId, orderId],
  );
  const paymentResult = await client.query<PaymentRow>(
    `select * from payments where organization_id = $1 and order_id = $2 limit 1`,
    [tenantId, orderId],
  );
  const paymentRow = paymentResult.rows[0];
  if (!paymentRow) {
    throw new Error(`order ${orderId} has no payment row`);
  }
  const customerResult = await client.query<CustomerRow>(
    `select * from customers where organization_id = $1 and id = $2`,
    [tenantId, orderRow.customer_id],
  );
  const customerRow = customerResult.rows[0];
  let address: AddressRecord | null = null;
  if (orderRow.address_id) {
    const addressResult = await client.query<AddressRow>(
      `select * from addresses where organization_id = $1 and id = $2`,
      [tenantId, orderRow.address_id],
    );
    const addressRow = addressResult.rows[0];
    address = addressRow ? toAddress(addressRow) : null;
  }
  return {
    order: toOrder(orderRow),
    lines: linesResult.rows.map(toLine),
    payment: toPayment(paymentRow),
    // Warehouse and factory roles may open orders but not customers: the
    // database hides the row, so the order comes back without a name or phone.
    customer: customerRow ? toCustomer(customerRow) : hiddenCustomer(orderRow),
    address,
  };
}

/** Adds the window filter's conditions (orders `o`, customers `c`). */
function windowConditions(filter: OrderWindowFilter, conditions: string[], params: unknown[]): void {
  if (filter.since) {
    params.push(filter.since);
    conditions.push(`o.created_at >= $${params.length}::timestamptz`);
  }
  if (filter.statuses && filter.statuses.length > 0) {
    params.push(filter.statuses);
    conditions.push(`o.status = any($${params.length}::text[])`);
  }
  if (filter.channel) {
    params.push(filter.channel);
    conditions.push(`o.channel = $${params.length}`);
  }
  if (filter.until) {
    params.push(filter.until);
    conditions.push(`o.created_at < $${params.length}::timestamptz`);
  }
  if (filter.governorate) {
    params.push(filter.governorate);
    conditions.push(
      `exists (select 1 from addresses ga where ga.id = o.address_id and ga.governorate_code = $${params.length})`,
    );
  }
  if (filter.paymentMethod) {
    params.push(filter.paymentMethod);
    conditions.push(
      `exists (select 1 from payments pm where pm.order_id = o.id and pm.method = $${params.length})`,
    );
  }
  if (filter.minTotalMinor !== undefined) {
    params.push(filter.minTotalMinor);
    conditions.push(`o.total_minor >= $${params.length}`);
  }
  if (filter.maxTotalMinor !== undefined) {
    params.push(filter.maxTotalMinor);
    conditions.push(`o.total_minor <= $${params.length}`);
  }
  const product = filter.product?.trim();
  if (product) {
    params.push(`%${product.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    const like = `$${params.length}`;
    conditions.push(
      `exists (select 1 from order_lines ol
                left join variants pv on pv.id = ol.variant_id
                left join products pp on pp.id = pv.product_id
               where ol.organization_id = o.organization_id and ol.order_id = o.id
                 and (ol.sku ilike ${like} or pp.name_en ilike ${like} or pp.name_ar ilike ${like}))`,
    );
  }
  if (filter.financialStatuses && filter.financialStatuses.length > 0) {
    params.push(filter.financialStatuses);
    conditions.push(
      `exists (select 1 from shopify_order_imports fi
                where fi.organization_id = o.organization_id and fi.order_id = o.id
                  and fi.financial_status = any($${params.length}::text[]))`,
    );
  }
  if (filter.courier) {
    const bosta = `(exists (select 1 from shipments cs where cs.organization_id = o.organization_id
                               and cs.order_id = o.id and cs.carrier = 'bosta')
                    or exists (select 1 from shopify_order_imports ci where ci.organization_id = o.organization_id
                                 and ci.order_id = o.id and ci.tracking_company ilike 'bosta%'))`;
    const other = `(exists (select 1 from shipments cs where cs.organization_id = o.organization_id
                               and cs.order_id = o.id and cs.carrier <> 'bosta')
                    or exists (select 1 from shopify_order_imports ci where ci.organization_id = o.organization_id
                                 and ci.order_id = o.id and ci.tracking_company is not null
                                 and ci.tracking_company not ilike 'bosta%'))`;
    conditions.push(
      filter.courier === "bosta" ? bosta : filter.courier === "other" ? other : `not ${bosta} and not ${other}`,
    );
  }
  if (filter.hasNote !== undefined) {
    conditions.push(
      `${filter.hasNote ? "" : "not "}exists (select 1 from order_events ne
                where ne.organization_id = o.organization_id and ne.order_id = o.id
                  and ne.event_type = 'note' and ne.actor_type = 'user')`,
    );
  }
  const search = filter.search?.trim();
  if (search) {
    params.push(`%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    const like = `$${params.length}`;
    const digits = search.replace(/\D/g, "");
    let phone = "false";
    if (digits.length >= 3) {
      // Phones are stored as +20…; "0101…" and "101…" both find them.
      params.push(`%${digits.replace(/^0+/, "")}%`);
      phone = `c.phone like $${params.length}`;
    }
    conditions.push(
      `(o.order_number ilike ${like} or o.previous_order_number ilike ${like} or c.full_name ilike ${like} or ${phone}
        or c.email ilike ${like}
        or exists (select 1 from shopify_order_imports i
                    where i.organization_id = o.organization_id and i.order_id = o.id
                      and i.shopify_order_name ilike ${like}))`,
    );
  }
}

export class PgOrderStore implements OrderStore {
  constructor(private readonly pool: Pool) {}

  async getByIdempotencyKey(
    tenantId: string,
    idempotencyKey: string,
  ): Promise<OrderWithDetails | null> {
    return withOrg(this.pool, tenantId, async (client) => {
      const result = await client.query<{ id: string }>(
        `select id from orders where organization_id = $1 and idempotency_key = $2`,
        [tenantId, idempotencyKey],
      );
      const row = result.rows[0];
      return row ? loadDetails(client, tenantId, row.id) : null;
    });
  }

  async getById(
    tenantId: string,
    id: string,
  ): Promise<OrderWithDetails | null> {
    return withOrg(this.pool, tenantId, (client) =>
      loadDetails(client, tenantId, id),
    );
  }

  async list(
    tenantId: string,
    filter: {
      status?: string;
      phone?: string | null;
      orderNumber?: string;
      externalOrderId?: string;
      limit: number;
      cursor: { createdAt: string; id: string } | null;
    } & OrderWindowFilter,
  ): Promise<OrderListItem[]> {
    return withOrg(this.pool, tenantId, async (client) => {
      const conditions = ["o.organization_id = $1"];
      const params: unknown[] = [tenantId];
      if (filter.status) {
        params.push(filter.status);
        conditions.push(`o.status = $${params.length}`);
      }
      if (filter.orderNumber) {
        // "1002", "#1002" and the order's old OP- number all find it.
        const ref = filter.orderNumber.trim();
        params.push([ref, ref.startsWith("#") ? ref.slice(1) : `#${ref}`]);
        conditions.push(
          `(o.order_number = any($${params.length}::text[]) or o.previous_order_number = any($${params.length}::text[]))`,
        );
      }
      if (filter.externalOrderId) {
        params.push(filter.externalOrderId);
        conditions.push(`o.external_order_id = $${params.length}`);
      }
      if (filter.phone) {
        params.push(filter.phone);
        conditions.push(`c.phone = $${params.length}`);
      } else if (filter.phone === null) {
        // An unparsable phone must match nothing, not everything.
        conditions.push("false");
      }
      windowConditions(filter, conditions, params);
      if (filter.cursor) {
        params.push(filter.cursor.createdAt, filter.cursor.id);
        conditions.push(
          `(o.created_at, o.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`,
        );
      }
      params.push(filter.limit);
      const limitParam = params.length;

      const result = await client.query<OrderListRow>(
        `select o.*, ${SOURCE_ORDER_NAME},
                c.full_name as customer_name,
                c.phone as customer_phone,
                a.raw_governorate as governorate,
                (select count(*)::int from order_lines l where l.organization_id = o.organization_id and l.order_id = o.id) as items_count,
                p.method as payment_method
            from orders o
           left join customers c on c.id = o.customer_id
           left join addresses a on a.id = o.address_id
           left join payments p on p.order_id = o.id
          where ${conditions.join(" and ")}
          order by o.created_at desc, o.id desc
          limit $${limitParam}`,
        params,
      );
      return result.rows.map(toOrderListItem);
    });
  }
  async summary(tenantId: string, filter: OrderWindowFilter): Promise<OrderSummary> {
    return withOrg(this.pool, tenantId, async (client) => {
      const conditions = ["o.organization_id = $1"];
      const params: unknown[] = [tenantId];
      windowConditions(filter, conditions, params);
      const r = await client.query<{
        status: string;
        count: number;
        total_minor: string;
        cod_count: number;
        cod_minor: string;
        stale_count: number;
        currency: string;
      }>(
        `select o.status,
                count(*)::int as count,
                coalesce(sum(o.total_minor), 0)::bigint as total_minor,
                count(*) filter (where p.method = 'cod')::int as cod_count,
                coalesce(sum(o.total_minor) filter (where p.method = 'cod'), 0)::bigint as cod_minor,
                count(*) filter (where o.created_at < now() - interval '3 days')::int as stale_count,
                mode() within group (order by o.currency) as currency
           from orders o
           left join customers c on c.id = o.customer_id
           left join lateral (select method from payments where order_id = o.id limit 1) p on true
          where ${conditions.join(" and ")}
          group by o.status`,
        params,
      );
      const top = [...r.rows].sort((x, y) => y.count - x.count)[0];
      return {
        currency: top?.currency ?? "EGP",
        statuses: r.rows.map((row) => ({
          status: row.status,
          count: row.count,
          totalMinor: Number(row.total_minor),
          codCount: row.cod_count,
          codMinor: Number(row.cod_minor),
          staleCount: row.stale_count,
        })),
      };
    });
  }


  async createOrder(
    tenantId: string,
    request: PricedOrderRequest,
    idempotencyKey: string,
    idempotencyBodyHash: string,
    resolvedVariants: ReadonlyMap<string, { variantId: string }>,
    governorateCode: string | null,
  ): Promise<OrderWithDetails> {
    return withOrg(this.pool, tenantId, async (client) => {
      // An email belongs to one customer per business (unique index), so a
      // second phone number sharing it keeps the order but not the email.
      let email = request.customer.email ?? null;
      if (email) {
        const taken = await client.query(
          `select 1 from customers
            where organization_id = $1 and lower(email) = lower($2) and phone <> $3`,
          [tenantId, email, request.customer.phone],
        );
        if ((taken.rowCount ?? 0) > 0) email = null;
      }

      // Upsert the customer by (tenant, phone) — their identity key.
      const customerResult = await client.query<{ id: string }>(
        `insert into customers (id, organization_id, phone, full_name, email)
         values ($1, $2, $3, $4, $5)
         on conflict (organization_id, phone) do update
           set full_name = coalesce(excluded.full_name, customers.full_name),
               email = coalesce(customers.email, excluded.email),
               updated_at = now()
         returning id`,
        [
          randomUUID(),
          tenantId,
          request.customer.phone,
          request.customer.fullName ?? null,
          email,
        ],
      );
      const customerId = customerResult.rows[0]!.id;

      const addressResult = await client.query<{ id: string }>(
        `insert into addresses
           (id, organization_id, customer_id, line1, line2, city, governorate_code, raw_governorate)
         values ($1, $2, $3, $4, $5, $6, $7, $8)
         returning id`,
        [
          randomUUID(),
          tenantId,
          customerId,
          request.address.line1,
          request.address.line2 ?? null,
          request.address.city ?? null,
          governorateCode,
          request.address.governorate,
        ],
      );
      const addressId = addressResult.rows[0]!.id;

      // The channel's own number (Shopify "#1001") when it is free in this
      // business; otherwise SATURN's next OP- number.
      const channelNumber = request.channelOrderNumber ?? null;
      const numberTaken =
        channelNumber !== null &&
        (
          await client.query(
            `select 1 from orders where organization_id = $1 and order_number = $2`,
            [tenantId, channelNumber],
          )
        ).rows.length > 0;
      const orderNumber =
        channelNumber !== null && !numberTaken ? channelNumber : await allocateOrderNumber(client, tenantId);
      const orderId = randomUUID();
      const totalMinor = request.lines.reduce(
        (sum, line) => sum + line.unitPriceMinor * line.quantity,
        0,
      );

      await client.query(
        `insert into orders
           (id, organization_id, order_number, customer_id, address_id, status, currency,
            channel, external_order_id, idempotency_key, idempotency_body_hash,
            subtotal_minor, total_minor, created_at,
            discount_minor, shipping_fee_minor, tax_minor)
         values ($1, $2, $3, $4, $5, 'pending', $6, $7, $8, $9, $10,
                 coalesce($13::int, $11::int), coalesce($14::int, $11::int),
                 -- When the channel says when the customer ordered, keep that date
                 -- (never in the future); otherwise now.
                 least(coalesce($12::timestamptz, now()), now()),
                 coalesce($15::int, 0), coalesce($16::int, 0), coalesce($17::int, 0))`,
        [
          orderId,
          tenantId,
          orderNumber,
          customerId,
          addressId,
          request.lines[0]!.currency,
          request.channel ?? "manual",
          request.externalOrderId ?? null,
          idempotencyKey,
          idempotencyBodyHash,
          totalMinor,
          request.placedAt ?? null,
          request.amounts?.subtotalMinor ?? null,
          request.amounts?.totalMinor ?? null,
          request.amounts?.discountMinor ?? null,
          request.amounts?.shippingMinor ?? null,
          request.amounts?.taxMinor ?? null,
        ],
      );

      for (const line of request.lines) {
        const variant = resolvedVariants.get(line.sku);
        if (!variant) {
          throw new Error(`no resolved variant for sku ${line.sku}`);
        }
        await client.query(
          // unit_cost_minor: the product's cost right now, kept with the line
          // so later cost changes don't rewrite this order's profit.
          `insert into order_lines
             (id, organization_id, order_id, variant_id, sku, quantity, unit_price_minor, currency,
              unit_cost_minor)
           values ($1, $2, $3, $4, $5, $6, $7, $8, current_unit_cost($2, $4))`,
          [
            randomUUID(),
            tenantId,
            orderId,
            variant.variantId,
            line.sku,
            line.quantity,
            line.unitPriceMinor,
            line.currency,
          ],
        );
      }

      await client.query(
        `insert into payments (id, organization_id, order_id, method, amount_minor, currency, status)
         values ($1, $2, $3, $4, $5, $6, 'pending')`,
        [
          randomUUID(),
          tenantId,
          orderId,
          request.payment.method,
          // What the customer pays: after the discount, with shipping and tax.
          request.amounts?.totalMinor ?? totalMinor,
          request.lines[0]!.currency,
        ],
      );

      await client.query(
        // "Placed" carries the order's own date (Shopify's placing time for
        // an imported order), not the moment SATURN saved it.
        `insert into order_events (organization_id, order_id, event_type, from_status, to_status, created_at, source)
         select $1, $2, 'status_changed', null, 'pending', o.created_at,
                -- An imported order was placed in Shopify; others in SATURN.
                case when o.channel = 'shopify' then 'shopify' else 'system' end
           from orders o where o.organization_id = $1 and o.id = $2`,
        [tenantId, orderId],
      );

      const details = await loadDetails(client, tenantId, orderId);
      if (!details) {
        throw new Error("order was just created but could not be re-read");
      }
      return details;
    });
  }

  async updateStatus(
    tenantId: string,
    orderId: string,
    status: string,
    actor?: { type: "user" | "api_key"; id: string } | null,
    note?: string,
    event?: OrderEventContext,
  ): Promise<boolean> {
    const at = event?.at ?? null;
    return withOrg(this.pool, tenantId, async (client) => {
      // Locked: two syncs (or a webhook and a poll) seeing the same change
      // at once write one event, not two.
      const current = await client.query<{ status: string }>(
        `select status from orders where organization_id = $1 and id = $2 for update`,
        [tenantId, orderId],
      );
      const fromStatus = current.rows[0]?.status ?? null;
      // Already there (a retried webhook, a repeated sync): nothing happened.
      if (fromStatus === status) return false;
      // Someone else moved the order since the caller read it: that newer
      // state stays, and the caller decides again from it.
      if (event?.expectedFrom !== undefined && fromStatus !== event.expectedFrom) return false;
      const cancelReason = status !== "cancelled" ? null
        : event?.cancelReason ?? (eventSourceOf(actor, event) === "shopify" ? "cancelled_in_shopify" : null);

      await client.query(
        `update orders set status = $3, updated_at = now(), cancel_reason = $4 where organization_id = $1 and id = $2`,
        [tenantId, orderId, status, cancelReason],
      );
      // An order that moved past the hold (confirmed by hand, shipped,
      // cancelled…) no longer has an open validation problem: close it so it
      // doesn't linger in the queue and on the dashboard.
      // ("validated" is left to the validation service, which closes them
      // itself with its own resolution note.)
      if (status !== "pending" && status !== "on_hold" && status !== "validated") {
        await client.query(
          `update exceptions set status = 'resolved', resolution = $4
            where organization_id = $1 and order_id = $2 and status = 'open'
              and reason_code = any($3::text[])`,
          [tenantId, orderId, [...VALIDATION_REASON_CODES], `auto: order moved to ${status}`],
        );
      }
      await client.query(
        `insert into order_events
           (organization_id, order_id, event_type, from_status, to_status, note, actor_type, actor_id,
            source, metadata, created_at)
         values ($1, $2, 'status_changed', $3, $4, $5, $6, $7, $9, $10::jsonb,
                 -- A past time (from Shopify or the courier) stays between the order's placing and now.
                 case when $8::timestamptz is null then now()
                      else least(now(), greatest($8::timestamptz,
                             coalesce((select created_at from orders where organization_id = $1 and id = $2), $8::timestamptz)))
                 end)`,
        [
          tenantId,
          orderId,
          fromStatus,
          status,
          note ?? null,
          actor?.type ?? null,
          actor?.id ?? null,
          at,
          eventSourceOf(actor, event),
          JSON.stringify({ ...(event?.implied ? { implied: true } : {}), ...(cancelReason ? { cancelReason } : {}) }),
        ],
      );
      return true;
    });
  }

  async findRecentOrdersForCustomer(
    tenantId: string,
    customerId: string,
    excludeOrderId: string,
    createdAfter: Date,
  ): Promise<{ id: string; orderNumber: string; skus: string[] }[]> {
    return withOrg(this.pool, tenantId, async (client) => {
      const result = await client.query<{
        id: string;
        order_number: string;
        skus: string[];
      }>(
        `select o.id, o.order_number,
                array_agg(ol.sku order by ol.sku) as skus
           from orders o
           join order_lines ol on ol.order_id = o.id and ol.organization_id = o.organization_id
          where o.organization_id = $1
            and o.customer_id = $2
            and o.id != $3
            and o.status != 'cancelled'
            and o.created_at >= $4
          group by o.id, o.order_number`,
        [tenantId, customerId, excludeOrderId, createdAfter],
      );
      return result.rows.map((row) => ({
        id: row.id,
        orderNumber: row.order_number,
        skus: row.skus,
      }));
    });
  }

  async findByExternalOrderId(
    tenantId: string,
    channel: string,
    externalOrderId: string,
    excludeOrderId: string,
  ): Promise<{ id: string; orderNumber: string } | null> {
    return withOrg(this.pool, tenantId, async (client) => {
      const result = await client.query<{ id: string; order_number: string }>(
        `select id, order_number from orders
          where organization_id = $1 and channel = $2 and external_order_id = $3 and id != $4
          limit 1`,
        [tenantId, channel, externalOrderId, excludeOrderId],
      );
      const row = result.rows[0];
      return row ? { id: row.id, orderNumber: row.order_number } : null;
    });
  }
}
