import { OperixPool } from "../src/infrastructure/supabase/pool";
import { systemClock } from "@saturn/shared";
import { Client} from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { InvalidApiKeyError } from "../src/contexts/platform/api-keys/errors";
import { hashApiKey } from "../src/contexts/platform/api-keys/keys";
import { PgApiKeyStore } from "../src/contexts/platform/api-keys/pg-store";
import { ApiKeyService } from "../src/contexts/platform/api-keys/service";
import { addTestMember, asUser } from "./helpers/act-as";

const databaseUrl =
  process.env.DATABASE_URL ??
  "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";

// Distinct from the other integration suites so parallel workers never
// clobber each other's fixture tenants.
const tenantA = "00000000-0000-4000-8000-000000000101";
const tenantB = "00000000-0000-4000-8000-000000000102";

const pool = new OperixPool({ connectionString: databaseUrl });
const client = new Client({ connectionString: databaseUrl });
const store = new PgApiKeyStore(pool);
const service = new ApiKeyService({ store, clock: systemClock });

// Acting "as a tenant" now means acting as a real member of the organization:
// RLS checks the membership of the signed-in user (ops_app + JWT claims).
const testMembers = new Map<string, string>();
async function asAppTenant<T>(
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

describe.skipIf(!runDbTests)("API key store against Postgres", () => {
  let created: { id: string; secret: string } | undefined;

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from api_keys where organization_id in ($1, $2)", [
      tenantA,
      tenantB,
    ]);
    await client.query("delete from organizations where id in ($1, $2)", [
      tenantA,
      tenantB,
    ]);
    await client.query(
      "insert into organizations (id, slug, name) values ($1, 'ak-a', 'Tenant A'), ($2, 'ak-b', 'Tenant B')",
      [tenantA, tenantB],
    );
  });

  afterAll(async () => {
    await client.query("reset role");
    await client.query("delete from organizations where id in ($1, $2)", [
      tenantA,
      tenantB,
    ]);
    await client.end();
    await pool.end();
  });

  it("round-trips a key: create, lookup by hash, authenticate", async () => {
    const result = await service.create(
      { name: "storefront", scopes: ["orders:read"] },
      { kind: "apiKey", id: "bootstrap" },
      tenantA,
    );
    created = { id: result.summary.id, secret: result.secret };

    const record = await store.findByHash(hashApiKey(result.secret));
    expect(record).toMatchObject({
      id: result.summary.id,
      tenantId: tenantA,
      name: "storefront",
      scopes: ["orders:read"],
      ipAllowlist: null,
    });
    // The SECURITY DEFINER lookup stamps last_used_at.
    expect(record?.lastUsedAt).not.toBeNull();

    const principal = await service.authenticate(result.secret, null);
    expect(principal).toMatchObject({ tenantId: tenantA, name: "storefront" });
  });

  it("resolves the same tenant's key through the app role without tenant scope", async () => {
    expect(created).toBeDefined();
    const rows = await asAppTenant(null, () =>
      client.query<{ organization_id: string }>(
        "select organization_id from find_api_key_by_hash($1)",
        [hashApiKey(created!.secret)],
      ),
    );

    // The SECURITY DEFINER function bypasses RLS for the global auth lookup
    // even under ops_app, where a plain select would fail closed.
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]?.organization_id).toBe(tenantA);
  });

  it("fails closed on direct row access without tenant scope", async () => {
    expect(created).toBeDefined();
    const scoped = await asAppTenant(tenantA, () =>
      client.query<{ count: number }>(
        "select count(*)::int as count from api_keys",
      ),
    );
    const unscoped = await asAppTenant(null, () =>
      client.query<{ count: number }>(
        "select count(*)::int as count from api_keys",
      ),
    );

    expect(scoped.rows[0]?.count).toBe(1);
    expect(unscoped.rows[0]?.count).toBe(0);
  });

  it("cannot read another tenant's keys under the app role", async () => {
    const count = await asAppTenant(tenantA, () =>
      client.query<{ count: number }>(
        "select count(*)::int as count from api_keys where organization_id = $1",
        [tenantB],
      ),
    );

    expect(count.rows[0]?.count).toBe(0);
  });

  it("returns 401 for a revoked key on every path", async () => {
    expect(created).toBeDefined();

    const revoked = await service.revoke(tenantA, created!.id);
    expect(revoked).not.toBeNull();
    expect(revoked?.before.name).toBe("storefront");
    expect(revoked?.revokedAt).toBeInstanceOf(Date);

    await expect(
      service.authenticate(created!.secret, null),
    ).rejects.toThrow(InvalidApiKeyError);
    await expect(
      store.findByHash(hashApiKey(created!.secret)),
    ).resolves.toBeNull();
  });

  it("rejects re-revocation with 404 semantics", async () => {
    expect(created).toBeDefined();
    await expect(service.revoke(tenantA, created!.id)).resolves.toBeNull();
    await expect(
      service.revoke(tenantB, created!.id),
    ).resolves.toBeNull();
  });
});
