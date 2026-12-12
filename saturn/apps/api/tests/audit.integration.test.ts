import { OperixPool } from "../src/infrastructure/supabase/pool";
import { Client} from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PgAuditReader, PgAuditWriter } from "../src/contexts/platform/audit/pg";
import { addTestMember, asUser } from "./helpers/act-as";
import type { AuditEntryRecord } from "../src/contexts/platform/audit/types";

const databaseUrl =
  process.env.DATABASE_URL ??
  "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";

// Distinct from the other integration suites so parallel workers never
// clobber each other's fixture tenants.
const tenantA = "00000000-0000-4000-8000-000000000201";
const tenantB = "00000000-0000-4000-8000-000000000202";
const objectId = "00000000-0000-4000-8000-000000000c01";

const client = new Client({ connectionString: databaseUrl });
const pool = new OperixPool({ connectionString: databaseUrl });
const auditWriter = new PgAuditWriter(pool);
const auditReader = new PgAuditReader(pool);

describe.skipIf(!runDbTests)("audit_log against Postgres", () => {
  let written: AuditEntryRecord | undefined;

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from audit_log where organization_id in ($1, $2)", [
      tenantA,
      tenantB,
    ]);
    await client.query("delete from organizations where id in ($1, $2)", [
      tenantA,
      tenantB,
    ]);
    await client.query(
      "insert into organizations (id, slug, name) values ($1, 'aud-a', 'Tenant A'), ($2, 'aud-b', 'Tenant B')",
      [tenantA, tenantB],
    );
  });

  afterAll(async () => {
    await client.query("delete from audit_log where organization_id in ($1, $2)", [
      tenantA,
      tenantB,
    ]);
    await client.query("delete from organizations where id in ($1, $2)", [
      tenantA,
      tenantB,
    ]);
    await client.end();
    await pool.end();
  });

  it("writes and reads an entry with before/after state", async () => {
    await auditWriter.record({
      tenantId: tenantA,
      actorType: "user",
      actorId: "11111111-1111-4111-8111-111111111111",
      action: "api_key.created",
      objectType: "api_key",
      objectId,
      before: null,
      after: { name: "storefront", scopes: ["orders:read"] },
    });

    const entries = await auditReader.list(tenantA, {
      objectType: "api_key",
      objectId,
      limit: 50,
    });

    expect(entries).toHaveLength(1);
    written = entries[0];
    expect(written).toMatchObject({
      tenantId: tenantA,
      actorType: "user",
      action: "api_key.created",
      objectType: "api_key",
      objectId,
    });
    expect(written?.after).toEqual({
      name: "storefront",
      scopes: ["orders:read"],
    });
  });

  it("never exposes another tenant's entries", async () => {
    const entries = await auditReader.list(tenantB, { limit: 50 });
    expect(entries).toEqual([]);
  });

  it("fails closed for the app role without tenant scope", async () => {
    const result = await asUser(client, null, () =>
      client.query<{ count: number }>("select count(*)::int as count from audit_log"),
    );

    expect(result.rows[0]?.count).toBe(0);
  });

  it("rejects updates to the append-only log for the app role", async () => {
    expect(written).toBeDefined();
    const owner = await addTestMember(client, tenantA, "owner");
    await expect(
      asUser(client, owner, () =>
        client.query("update audit_log set action = 'tampered' where id = $1", [
          written!.id,
        ]),
      ),
    ).rejects.toThrow(/permission denied/);
  });
});
