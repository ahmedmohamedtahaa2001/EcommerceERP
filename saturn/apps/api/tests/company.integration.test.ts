import { OperixPool } from "../src/infrastructure/supabase/pool";
import { Client} from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PgTenantPolicyReader } from "../src/contexts/catalog/availability/pg-tenant-policy";
import { CompanyService } from "../src/contexts/platform/company/service";

const databaseUrl =
  process.env.DATABASE_URL ??
  "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";

const tenantId = "00000000-0000-4000-8000-00000000f201";

const pool = new OperixPool({ connectionString: databaseUrl });
const client = new Client({ connectionString: databaseUrl });
const company = new CompanyService(pool);

describe.skipIf(!runDbTests)("Business profile against Postgres", () => {
  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [tenantId]);
    await client.query(
      "insert into organizations (id, slug, name) values ($1, 'company-test', 'Old Name')",
      [tenantId],
    );
  });

  afterAll(async () => {
    await client.query("delete from shopify_connections where organization_id = $1", [tenantId]);
    await client.query("delete from organizations where id = $1", [tenantId]);
    await client.end();
    await pool.end();
  });

  it("starts with Egyptian defaults", async () => {
    const profile = await company.get(tenantId);
    expect(profile).toMatchObject({
      name: "Old Name",
      timezone: "Africa/Cairo",
      defaultCurrency: "EGP",
      countryCode: "EG",
      allowNegativeStock: false,
    });
  });

  it("persists a change and returns the updated profile", async () => {
    const updated = await company.update(tenantId, {
      name: "Nile Goods",
      timezone: "Asia/Riyadh",
      defaultCurrency: "SAR",
      countryCode: "SA",
    });
    expect(updated).toMatchObject({
      name: "Nile Goods",
      timezone: "Asia/Riyadh",
      defaultCurrency: "SAR",
      countryCode: "SA",
    });
    expect(await company.get(tenantId)).toEqual(updated);
  });

  it("drives the negative-stock rule that the stock ledger reads", async () => {
    const policy = new PgTenantPolicyReader(pool);
    expect(await policy.allowsNegativeStock(tenantId)).toBe(false);
    await company.update(tenantId, { allowNegativeStock: true });
    expect(await policy.allowsNegativeStock(tenantId)).toBe(true);
    await company.update(tenantId, { allowNegativeStock: false });
  });

  it("follows the linked store's currency and refuses another one", async () => {
    await client.query(
      `insert into shopify_connections (organization_id, shop_domain, webhook_secret, active, shop_currency)
       values ($1, 'company-test.myshopify.com', 's', true, 'USD')`,
      [tenantId],
    );
    expect((await company.get(tenantId))?.storeCurrency).toBe("USD");
    await expect(company.update(tenantId, { defaultCurrency: "EGP" })).rejects.toMatchObject({
      code: "currency-follows-store",
      statusCode: 422,
    });
    const followed = await company.update(tenantId, { defaultCurrency: "USD" });
    expect(followed?.defaultCurrency).toBe("USD");
    // Other fields still change while linked.
    expect((await company.update(tenantId, { name: "Linked Goods" }))?.name).toBe("Linked Goods");
    await client.query("update shopify_connections set active = false where organization_id = $1", [tenantId]);
    expect((await company.get(tenantId))?.storeCurrency).toBeNull();
  });
});
