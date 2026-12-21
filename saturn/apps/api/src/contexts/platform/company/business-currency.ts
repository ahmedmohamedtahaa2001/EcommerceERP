import { DomainError, normalizeBusinessCurrency } from "@saturn/shared";
import type { Pool } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";

/**
 * The business currency: the one currency a business sells, buys and reports
 * in. It is `organizations.default_currency`; when a Shopify store is linked,
 * saving the link sets it to the store's currency. New prices, costs, purchase
 * orders and quotes are created in it. Nothing is ever converted.
 */
export interface Queryable {
  query<R extends Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: R[] }>;
}

export class BusinessCurrencyMissingError extends Error {
  constructor() {
    super("The business has no currency set.");
    this.name = "BusinessCurrencyMissingError";
  }
}

/** Reads the business currency on an open connection (inside `withOrg`). */
export async function businessCurrencyOf(client: Queryable, tenantId: string): Promise<string> {
  const r = await client.query<{ default_currency: string | null }>(
    `select default_currency from organizations where id = $1`,
    [tenantId],
  );
  const currency = r.rows[0]?.default_currency;
  if (!currency) throw new BusinessCurrencyMissingError();
  return currency;
}

/**
 * The linked Shopify store's own currency, as Shopify last reported it; null
 * when no store is linked or its currency was never read.
 */
export async function storeCurrencyOf(client: Queryable, tenantId: string): Promise<string | null> {
  const r = await client.query<{ currency: string | null }>(`select app_store_currency($1) as currency`, [tenantId]);
  return r.rows[0]?.currency ?? null;
}

/** The business currency changed to the store's; records still in other currencies, by kind. */
export interface CurrencyChange {
  from: string;
  to: string;
  otherCurrencyRecords: { variants: number; orders: number; purchaseOrders: number };
}

/**
 * Makes the business currency the linked store's, when the store sells in a
 * currency SATURN can hold (two decimals). Only saving the store link calls
 * this: a later currency change in Shopify is flagged, never followed by
 * itself. Existing records are never touched. Returns the change, if any.
 */
export async function followStoreCurrency(
  client: Queryable,
  tenantId: string,
  storeCurrency: string,
): Promise<CurrencyChange | null> {
  if (normalizeBusinessCurrency(storeCurrency) !== storeCurrency) return null;
  const r = await client.query<{ default_currency: string }>(
    `select default_currency from organizations where id = $1 for update`,
    [tenantId],
  );
  const before = r.rows[0]?.default_currency;
  if (before === undefined || before === storeCurrency) return null;
  await client.query(`update organizations set default_currency = $2 where id = $1`, [tenantId, storeCurrency]);
  // Records kept in another currency are left as they are; the count tells
  // the person what to review (prices to re-enter, totals shown apart).
  const other = await client.query<{ variants: string; orders: string; purchase_orders: string }>(
    `select (select count(*) from variants where organization_id = $1 and currency <> $2) as variants,
            (select count(*) from orders where organization_id = $1 and currency <> $2) as orders,
            (select count(*) from purchase_orders where organization_id = $1 and currency <> $2) as purchase_orders`,
    [tenantId, storeCurrency],
  );
  const row = other.rows[0];
  return {
    from: before,
    to: storeCurrency,
    otherCurrencyRecords: {
      variants: Number(row?.variants ?? 0),
      orders: Number(row?.orders ?? 0),
      purchaseOrders: Number(row?.purchase_orders ?? 0),
    },
  };
}

/** Reads the business currency for a tenant (its own transaction, RLS applied). */
export type BusinessCurrencyReader = (tenantId: string) => Promise<string>;

export function businessCurrencyReader(pool: Pool): BusinessCurrencyReader {
  return (tenantId) => withOrg(pool, tenantId, (client) => businessCurrencyOf(client, tenantId));
}

/** A new amount must be in the business currency; another one is refused, never converted. */
export class NotBusinessCurrencyError extends DomainError {
  readonly statusCode = 422;
  constructor(given: string, business: string, what = "Amounts") {
    super(
      "currency-not-business",
      `${what} are in the business currency, ${business}; ${given} was given. SATURN never converts between currencies.`,
    );
  }
}
