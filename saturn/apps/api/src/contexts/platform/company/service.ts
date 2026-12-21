import type { Pool } from "pg";

import { storeCurrencyOf } from "./business-currency";
import { CurrencyFollowsStoreError } from "./errors";
import type { CompanyPatch } from "./validation";

export interface CompanyProfile {
  name: string;
  slug: string;
  timezone: string;
  defaultCurrency: string;
  countryCode: string;
  allowNegativeStock: boolean;
  /** The linked Shopify store's currency; when set, the business currency follows it. */
  storeCurrency: string | null;
}

interface ProfileRow {
  name: string;
  slug: string;
  timezone: string;
  default_currency: string;
  country_code: string;
  allow_negative_stock: boolean;
}

const COLUMNS: Record<keyof CompanyPatch, string> = {
  name: "name",
  timezone: "timezone",
  defaultCurrency: "default_currency",
  countryCode: "country_code",
  allowNegativeStock: "allow_negative_stock",
};

function toProfile(row: ProfileRow, storeCurrency: string | null): CompanyProfile {
  return {
    name: row.name,
    slug: row.slug,
    timezone: row.timezone,
    defaultCurrency: row.default_currency,
    countryCode: row.country_code,
    allowNegativeStock: row.allow_negative_stock,
    storeCurrency,
  };
}

/** The business profile lives on the tenant row, which has no organization_id of its own. */
export class CompanyService {
  constructor(private readonly pool: Pool) {}

  private storeCurrency(tenantId: string): Promise<string | null> {
    return storeCurrencyOf(this.pool, tenantId);
  }

  async get(tenantId: string): Promise<CompanyProfile | null> {
    const result = await this.pool.query<ProfileRow>(
      `select name, slug, timezone, default_currency, country_code, allow_negative_stock
         from organizations where id = $1`,
      [tenantId],
    );
    const row = result.rows[0];
    return row ? toProfile(row, await this.storeCurrency(tenantId)) : null;
  }

  async update(
    tenantId: string,
    patch: CompanyPatch,
  ): Promise<CompanyProfile | null> {
    const storeCurrency = await this.storeCurrency(tenantId);
    if (patch.defaultCurrency !== undefined && storeCurrency !== null && patch.defaultCurrency !== storeCurrency) {
      throw new CurrencyFollowsStoreError(storeCurrency);
    }
    const assignments: string[] = [];
    const values: unknown[] = [tenantId];
    for (const [field, value] of Object.entries(patch) as [
      keyof CompanyPatch,
      unknown,
    ][]) {
      values.push(value);
      assignments.push(`${COLUMNS[field]} = $${values.length}`);
    }
    const result = await this.pool.query<ProfileRow>(
      `update organizations set ${assignments.join(", ")} where id = $1
       returning name, slug, timezone, default_currency, country_code, allow_negative_stock`,
      values,
    );
    const row = result.rows[0];
    return row ? toProfile(row, storeCurrency) : null;
  }
}
