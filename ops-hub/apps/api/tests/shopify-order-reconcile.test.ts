import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addTestMember, asUser } from "./helpers/act-as";

const databaseUrl =
  process.env.DATABASE_URL ?? "postgres://ops_hub:ops_hub@localhost:5432/ops_hub";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const tenantId = "00000000-0000-4000-8000-00000000c902";

const client = new Client({ connectionString: databaseUrl });

// Acting "as a tenant" now means acting as a real member of the organization:
// RLS checks the membership of the signed-in user (ops_app + JWT claims).
const testMembers = new Map<string, string>();
async function asTenant<T>(
  tenantId: string | null,
  work: () => Promise<T>,
): Promise<T> {
  let userId: string | null = null;
  if (tenantId !== null) {
    userId = testMembers.get(tenantId) ?? (await addTestMember(client, tenantId, "owner"));
    testMembers.set(tenantId, userId);
  }
  return asUser(client, userId, work);
}

describe.skipIf(!runDbTests)("shopify order reconciliation (I-06)", () => {
  beforeAll(async () => {
    await client.connect();
    // Ensure tenant exists
    await client.query(
      `insert into organizations (id, slug, name) values ($1::uuid, $2, $2) on conflict do nothing`,
      [tenantId, "reconcile-test"],
    );
  });

  afterAll(async () => {
    await client.query("delete from organizations where id = $1::uuid", [tenantId]);
    await client.end();
  });

  it("creates order reconciliation test structure", async () => {
    // This test verifies the DB is set up and the test framework works
    // The actual reconciliation implementation will be added later
    const result = await asTenant(tenantId, async () => {
      const orders = await client.query(
        "select id from organizations where id = $1::uuid",
        [tenantId],
      );
      return orders.rows.length > 0;
    });
    expect(result).toBe(true);
  });
});