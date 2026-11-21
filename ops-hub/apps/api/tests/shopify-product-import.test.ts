import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addTestMember, asUser } from "./helpers/act-as";

const databaseUrl =
  process.env.DATABASE_URL ??
  "postgres://ops_hub:ops_hub@localhost:5432/ops_hub";
const runDbTests = process.env.RUN_DB_TESTS === "1";

const tenantId = "00000000-0000-4000-8000-00000000c801";
const otherTenantId = "00000000-0000-4000-8000-00000000c802";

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

describe.skipIf(!runDbTests)("shopify_product_syncs (migration 0028)", () => {
  beforeAll(async () => {
    await client.connect();
    for (const id of [tenantId, otherTenantId]) {
      await client.query("delete from organizations where id = $1::uuid", [id]);
      await client.query(
        "insert into organizations (id, slug, name) values ($1::uuid, $2, $2)",
        [id, id],
      );
    }
  });

  afterAll(async () => {
    await client.query("delete from organizations where id in ($1, $2)", [
      tenantId,
      otherTenantId,
    ]);
    await client.end();
  });

  it("has row-level security enabled and is granted to ops_app", async () => {
    const rls = await client.query<{ relrowsecurity: boolean }>(
      "select relrowsecurity from pg_class where relname = 'shopify_product_syncs'",
    );
    expect(rls.rows[0]?.relrowsecurity).toBe(true);
    const grant = await client.query<{
      has_select: boolean;
      has_insert: boolean;
      has_update: boolean;
    }>(
      `select has_table_privilege('ops_app', 'shopify_product_syncs', 'select') as has_select,
              has_table_privilege('ops_app', 'shopify_product_syncs', 'insert') as has_insert,
              has_table_privilege('ops_app', 'shopify_product_syncs', 'update') as has_update`,
    );
    expect(grant.rows[0]).toEqual({
      has_select: true,
      has_insert: true,
      has_update: true,
    });
  });

  it("keeps run rows tenant-scoped", async () => {
    await asTenant(tenantId, async () => {
      const runId = randomUUID();
      await client.query(
        `insert into shopify_product_syncs
           (id, organization_id, status, fetched, created_products, updated_products,
            created_variants, updated_variants, problems, error, started_at)
         values ($1, $2, 'success', 3, 1, 2, 3, 4, $3, '', now())`,
        [runId, tenantId, JSON.stringify([{ code: "missing-sku" }])],
      );
    });

    const own = await asTenant(tenantId, async () =>
      client.query<{ id: string; problems: unknown[] }>(
        "select id, problems from shopify_product_syncs",
      ),
    );
    expect(own.rows).toHaveLength(1);
    expect(own.rows[0]?.id).toBeDefined();
    expect(own.rows[0]?.problems).toEqual([{ code: "missing-sku" }]);

    const foreign = await asTenant(otherTenantId, async () =>
      client.query<{ id: string }>("select id from shopify_product_syncs"),
    );
    expect(foreign.rows).toHaveLength(0);
  });
});
