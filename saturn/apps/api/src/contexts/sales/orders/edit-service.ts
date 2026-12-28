import type { Pool } from "pg";

import { resolveGovernorate } from "@saturn/domain";
import { DomainError } from "@saturn/shared";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import { OrderError, OrderNotFoundError, OrderValidationError } from "./errors";

/** Order states whose items may still change: nothing is reserved or packed yet. */
export const ITEMS_EDITABLE = ["pending", "on_hold"] as const;
/** Order states whose delivery address may still change: the parcel has not left. */
export const ADDRESS_EDITABLE = ["pending", "validated", "on_hold", "confirmed", "allocated"] as const;

export class OrderNotEditableError extends DomainError {
  readonly statusCode = 409;
}

export interface AddressEdit {
  line1: string;
  line2?: string | null;
  city?: string | null;
  governorate: string;
}

export interface LinesEdit {
  lines: Array<{ sku: string; quantity: number }>;
}

/** Reads and checks an address edit from a request body. Pure, for tests. */
export function parseAddressEdit(body: unknown): AddressEdit {
  const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
  const line1 = text(b.line1);
  const governorate = text(b.governorate);
  if (!line1) throw new OrderValidationError("line1 (street address) is required.");
  if (!governorate) throw new OrderValidationError("governorate is required.");
  for (const [k, v] of Object.entries({ line1, line2: text(b.line2), city: text(b.city), governorate })) {
    if (v !== null && v.length > 300) throw new OrderValidationError(`${k} must be at most 300 characters.`);
  }
  return { line1, line2: text(b.line2), city: text(b.city), governorate };
}

/** Reads and checks an items edit from a request body. Pure, for tests. */
export function parseLinesEdit(body: unknown): LinesEdit {
  const b = (typeof body === "object" && body !== null ? body : {}) as { lines?: unknown };
  if (!Array.isArray(b.lines) || b.lines.length === 0) {
    throw new OrderValidationError("lines must list at least one item.");
  }
  if (b.lines.length > 100) throw new OrderValidationError("An order holds at most 100 lines.");
  const merged = new Map<string, number>();
  for (const raw of b.lines as unknown[]) {
    const l = (typeof raw === "object" && raw !== null ? raw : {}) as { sku?: unknown; quantity?: unknown };
    const sku = typeof l.sku === "string" ? l.sku.trim() : "";
    const quantity = l.quantity;
    if (sku === "") throw new OrderValidationError("Every line needs a SKU.");
    if (typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < 1 || quantity > 10_000) {
      throw new OrderValidationError(`Quantity of ${sku} must be a whole number from 1 to 10000.`);
    }
    merged.set(sku, (merged.get(sku) ?? 0) + quantity);
  }
  return { lines: [...merged].map(([sku, quantity]) => ({ sku, quantity })) };
}

/**
 * A person's edits of an order's delivery address and items. On an order
 * imported from Shopify, database triggers queue the edit and the sync sends
 * it to Shopify (migration 20261212000200), so both sides stay the same.
 */
export class OrderEditService {
  constructor(private readonly pool: Pool) {}

  async editAddress(tenantId: string, orderId: string, edit: AddressEdit) {
    return withOrg(this.pool, tenantId, async (client) => {
      const order = await client.query<{ status: string; address_id: string | null; customer_id: string }>(
        `select status, address_id, customer_id from orders where organization_id = $1 and id = $2 for update`,
        [tenantId, orderId],
      );
      const row = order.rows[0];
      if (!row) throw new OrderNotFoundError();
      if (!(ADDRESS_EDITABLE as readonly string[]).includes(row.status)) {
        throw new OrderNotEditableError(
          "order-not-editable",
          `The address can't change once the order is ${row.status.replace(/_/g, " ")}.`,
        );
      }
      const before = row.address_id
        ? (await client.query(`select line1, line2, city, raw_governorate from addresses where id = $1`, [row.address_id])).rows[0] ?? null
        : null;
      const governorateCode = resolveGovernorate(edit.governorate);
      if (row.address_id) {
        await client.query(
          `update addresses set line1 = $3, line2 = $4, city = $5, governorate_code = $6, raw_governorate = $7
            where organization_id = $1 and id = $2`,
          [tenantId, row.address_id, edit.line1, edit.line2 ?? null, edit.city ?? null, governorateCode, edit.governorate],
        );
      } else {
        const created = await client.query<{ id: string }>(
          `insert into addresses (organization_id, customer_id, line1, line2, city, governorate_code, raw_governorate)
           values ($1, $2, $3, $4, $5, $6, $7) returning id`,
          [tenantId, row.customer_id, edit.line1, edit.line2 ?? null, edit.city ?? null, governorateCode, edit.governorate],
        );
        await client.query(`update orders set address_id = $3, updated_at = now() where organization_id = $1 and id = $2`, [
          tenantId,
          orderId,
          created.rows[0]!.id,
        ]);
      }
      await client.query(`update orders set updated_at = now() where organization_id = $1 and id = $2`, [tenantId, orderId]);
      return { before, after: { ...edit, governorateCode } };
    });
  }

  async editLines(tenantId: string, orderId: string, edit: LinesEdit) {
    return withOrg(this.pool, tenantId, async (client) => {
      const order = await client.query<{ status: string; currency: string; held: boolean }>(
        `select o.status, o.currency,
                exists (select 1 from stock_reservations r
                         where r.organization_id = o.organization_id and r.order_id = o.id and r.status = 'active') as held
           from orders o where o.organization_id = $1 and o.id = $2 for update`,
        [tenantId, orderId],
      );
      const row = order.rows[0];
      if (!row) throw new OrderNotFoundError();
      if (!(ITEMS_EDITABLE as readonly string[]).includes(row.status) || row.held) {
        throw new OrderNotEditableError(
          "order-not-editable",
          "Items can only change while the order is pending or on hold and holds no stock.",
        );
      }
      const before = await client.query<{ sku: string; quantity: number; unit_price_minor: number }>(
        `select sku, quantity, unit_price_minor from order_lines where organization_id = $1 and order_id = $2`,
        [tenantId, orderId],
      );
      const variants = await client.query<{ id: string; sku: string; price_minor: number | null; currency: string }>(
        `select id, sku, price_minor, currency from variants where organization_id = $1 and sku = any($2::text[])`,
        [tenantId, edit.lines.map((l) => l.sku)],
      );
      const bySku = new Map(variants.rows.map((v) => [v.sku, v]));
      const unknown = edit.lines.filter((l) => !bySku.has(l.sku)).map((l) => l.sku);
      if (unknown.length > 0) throw new OrderValidationError(`Unknown SKU: ${unknown.join(", ")}.`);
      // A kept item keeps the price it was sold at; a new one takes today's
      // price, which must exist and be in the order's currency (never
      // relabelled, never 0 for a missing price).
      const soldAt = new Map(before.rows.map((l) => [l.sku, l.unit_price_minor]));
      for (const line of edit.lines) {
        if (soldAt.has(line.sku)) continue;
        const variant = bySku.get(line.sku)!;
        if (variant.price_minor === null) {
          throw new OrderError("variant-unpriced", `${line.sku} has no price in the catalog; set one first.`, 422);
        }
        if (variant.currency !== row.currency) {
          throw new OrderError(
            "mixed-currency",
            `This order is in ${row.currency}; ${line.sku} is priced in ${variant.currency}. An order is in one currency, and SATURN never converts.`,
            422,
          );
        }
      }
      await client.query(`delete from order_lines where organization_id = $1 and order_id = $2`, [tenantId, orderId]);
      let subtotal = 0;
      for (const line of edit.lines) {
        const variant = bySku.get(line.sku)!;
        const price = soldAt.get(line.sku) ?? variant.price_minor!;
        subtotal += price * line.quantity;
        await client.query(
          `insert into order_lines (organization_id, order_id, variant_id, sku, quantity, unit_price_minor, currency)
           values ($1, $2, $3, $4, $5, $6, $7)`,
          [tenantId, orderId, variant.id, line.sku, line.quantity, price, row.currency],
        );
      }
      // The saved subtotal is after the discount, as Shopify's is: total =
      // subtotal + shipping + tax. A discount never exceeds the items.
      await client.query(
        `update orders
            set subtotal_minor = $3::int - least(coalesce(discount_minor, 0), $3::int),
                discount_minor = least(coalesce(discount_minor, 0), $3::int),
                total_minor = $3::int - least(coalesce(discount_minor, 0), $3::int)
                              + coalesce(shipping_fee_minor, 0) + coalesce(tax_minor, 0),
                updated_at = now()
          where organization_id = $1 and id = $2`,
        [tenantId, orderId, subtotal],
      );
      return { before: before.rows, after: edit.lines };
    });
  }
}
