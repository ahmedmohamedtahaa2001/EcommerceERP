import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const databaseUrl =
  process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";

/**
 * Policies must check permissions once per statement. A boolean helper
 * called with a column (`app_has_perm(organization_id, …)`) runs per row;
 * use the array form instead, e.g.
 *   organization_id = any ((select app_perm_orgs('orders:read'))::uuid[])
 * (see migration 20261201000200_rls_once_per_statement.sql).
 */
describe.skipIf(!runDbTests)("RLS policy shape (DB)", () => {
  let client: Client;
  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl });
    await client.connect();
  });
  afterAll(async () => {
    await client.end();
  });

  it("no policy calls a per-row permission helper", async () => {
    const r = await client.query<{ name: string }>(
      `select tablename || '.' || policyname as name
         from pg_policies
        where schemaname = 'public'
          and coalesce(qual, '') || coalesce(with_check, '')
              ~ 'app_(has_perm|has_any_perm|is_member|can_location)\\('
        order by 1`,
    );
    expect(r.rows.map((row) => row.name)).toEqual([]);
  });
});
