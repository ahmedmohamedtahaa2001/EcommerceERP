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
