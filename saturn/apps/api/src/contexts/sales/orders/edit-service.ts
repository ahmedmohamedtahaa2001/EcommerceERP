import type { Pool } from "pg";

import { ADDRESS_EDITABLE, ITEMS_EDITABLE, resolveGovernorate } from "@saturn/domain";
import { emitDomainEvent } from "@saturn/events";
import { DomainError } from "@saturn/shared";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import { OrderError, OrderNotFoundError, OrderValidationError } from "./errors";

export class OrderNotEditableError extends DomainError {
  readonly statusCode = 409;
}

/** The edit replaces what somebody else saved since this person opened the order. */
export class OrderChangedMeanwhileError extends DomainError {
  readonly statusCode = 409;
  constructor() {
    super("order-changed-meanwhile", "Somebody changed this order while you were editing it. Look at it again, then make your change.");
  }
}

export interface AddressEdit {
  line1: string;
  line2?: string | null;
  city?: string | null;
  governorate: string;
  /** What the person saw; left out, nothing is compared (API clients). */
  seen?: { line1: string; line2: string | null; city: string | null; governorate: string | null };
}

export interface LinesEdit {
  lines: Array<{ sku: string; quantity: number }>;
  /** What the person saw; left out, nothing is compared (API clients). */
  seen?: Array<{ sku: string; quantity: number }>;
}

/** The same items in the same numbers, whatever their order or how they are split. Pure. */
export function sameLines(a: ReadonlyArray<{ sku: string; quantity: number }>, b: ReadonlyArray<{ sku: string; quantity: number }>): boolean {
  const sum = (lines: typeof a) => {
    const m = new Map<string, number>();
    for (const l of lines) m.set(l.sku.trim(), (m.get(l.sku.trim()) ?? 0) + l.quantity);
    return m;
  };
  const x = sum(a), y = sum(b);
  return x.size === y.size && [...x].every(([sku, n]) => y.get(sku) === n);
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
  const seen = b.seen as Record<string, unknown> | undefined;
  if (seen !== undefined && (typeof seen !== "object" || seen === null)) throw new OrderValidationError("seen must be the address you saw.");
  return {
    line1, line2: text(b.line2), city: text(b.city), governorate,
    ...(seen ? { seen: { line1: text(seen.line1) ?? "", line2: text(seen.line2), city: text(seen.city), governorate: text(seen.governorate) } } : {}),
  };
}

/** Reads and checks an items edit from a request body. Pure, for tests. */
export function parseLinesEdit(body: unknown): LinesEdit {
  const b = (typeof body === "object" && body !== null ? body : {}) as { lines?: unknown; seen?: unknown };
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
  const seen = b.seen as Array<{ sku?: unknown; quantity?: unknown } | null> | undefined;
  if (seen !== undefined && (!Array.isArray(seen) || seen.some((l) => typeof l?.sku !== "string" || typeof l.quantity !== "number"))) {
    throw new OrderValidationError("seen must list the items you saw.");
  }
  return { lines: [...merged].map(([sku, quantity]) => ({ sku, quantity })), ...(seen ? { seen: seen as NonNullable<LinesEdit["seen"]> } : {}) };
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
        ? (await client.query<{ line1: string; line2: string | null; city: string | null; raw_governorate: string | null; governorate_code: string | null }>(
            `select line1, line2, city, raw_governorate, governorate_code from addresses where id = $1 for update`, [row.address_id])).rows[0] ?? null
        : null;
      const { seen, ...after } = edit;
      const plain = (v: string | null | undefined) => v?.trim() || null;
      if (seen && (!before || plain(before.line1) !== plain(seen.line1) || plain(before.line2) !== plain(seen.line2) || plain(before.city) !== plain(seen.city)
        || plain(before.raw_governorate ?? before.governorate_code) !== plain(seen.governorate))) throw new OrderChangedMeanwhileError();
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
      await emitDomainEvent(client, { tenantId, type: "order.edited", producer: "sales", aggregateType: "order", aggregateId: orderId, orderId, payload: { what: "address" } });
      return { before, after: { ...after, governorateCode } };
    });
  }

  async editLines(tenantId: string, orderId: string, edit: LinesEdit, actor: { type: "user" | "api_key"; id: string } | null = null) {
    return withOrg(this.pool, tenantId, async (client) => {
      const order = await client.query<{ status: string; currency: string }>(
        `select status, currency from orders where organization_id = $1 and id = $2 for update`,
        [tenantId, orderId],
      );
      const row = order.rows[0];
      if (!row) throw new OrderNotFoundError();
      if (!(ITEMS_EDITABLE as readonly string[]).includes(row.status)) {
        throw new OrderNotEditableError(
          "order-not-editable",
          "Items can only change while the order is pending or on hold.",
        );
      }
      const before = await client.query<{ variant_id: string; sku: string; quantity: number; unit_price_minor: number }>(
        `select variant_id, sku, quantity, unit_price_minor from order_lines where organization_id = $1 and order_id = $2`,
        [tenantId, orderId],
      );
      if (edit.seen && !sameLines(before.rows, edit.seen)) throw new OrderChangedMeanwhileError();
      const variants = await client.query<{ id: string; sku: string; price_minor: number | null; currency: string }>(
        `select id, sku, price_minor, currency from variants where organization_id = $1 and sku = any($2::text[])`,
        [tenantId, edit.lines.map((l) => l.sku)],
      );
      const bySku = new Map<string, { id: string; price_minor: number | null; currency: string }>(variants.rows.map((v) => [v.sku, v]));
      // An item already on the order stays the product it is, also when its SKU was renamed since.
      for (const l of before.rows) bySku.set(l.sku, { id: l.variant_id, price_minor: l.unit_price_minor, currency: row.currency });
      const unknown = edit.lines.filter((l) => !bySku.has(l.sku)).map((l) => l.sku);
      if (unknown.length > 0) throw new OrderValidationError(`Unknown SKU: ${unknown.join(", ")}.`);
      // A kept item keeps the price it was sold at; a new one takes today's
      // price, which must exist and be in the order's currency (never
      // relabelled, never 0 for a missing price).
      const soldAt = new Map<string, typeof before.rows>();
      for (const l of before.rows) soldAt.set(l.sku, [...(soldAt.get(l.sku) ?? []), l]);
      for (const line of edit.lines) {
        const sold = soldAt.get(line.sku);
        // Sold on two lines at two prices: fewer or more of it has no one right price.
        if (sold && new Set(sold.map((l) => l.unit_price_minor)).size > 1 && sold.reduce((n, l) => n + l.quantity, 0) !== line.quantity) {
          throw new OrderError("item-at-two-prices", `${line.sku} is on this order at two prices, so its number can't change here. Change it in the store.`, 422);
        }
        if (sold) continue;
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
      // What it held was for the old items; the next check holds the new ones.
      await client.query(`select app_release_order_reservations($1, $2, $3, $4)`, [tenantId, orderId, actor?.type ?? null, actor?.id ?? null]);
      await client.query(`delete from order_lines where organization_id = $1 and order_id = $2`, [tenantId, orderId]);
      let subtotal = 0;
      for (const line of edit.lines) {
        const variant = bySku.get(line.sku)!;
        const sold = soldAt.get(line.sku);
        const parts = sold && new Set(sold.map((l) => l.unit_price_minor)).size > 1
          ? sold.map((l) => ({ quantity: l.quantity, price: l.unit_price_minor }))
          : [{ quantity: line.quantity, price: sold?.[0]?.unit_price_minor ?? variant.price_minor! }];
        for (const { quantity, price } of parts) {
          subtotal += price * quantity;
          await client.query(
            `insert into order_lines (organization_id, order_id, variant_id, sku, quantity, unit_price_minor, currency)
             values ($1, $2, $3, $4, $5, $6, $7)`,
            [tenantId, orderId, variant.id, line.sku, quantity, price, row.currency],
          );
        }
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
      await emitDomainEvent(client, { tenantId, type: "order.edited", producer: "sales", aggregateType: "order", aggregateId: orderId, orderId, payload: { what: "items" } });
      return { before: before.rows.map(({ sku, quantity, unit_price_minor }) => ({ sku, quantity, unit_price_minor })), after: edit.lines };
    });
  }
}
