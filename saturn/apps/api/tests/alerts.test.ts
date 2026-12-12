import { OperixPool } from "../src/infrastructure/supabase/pool";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CrmService } from "../src/contexts/customers/crm/service";
import { KpiService } from "../src/contexts/analytics/kpis/service";

const databaseUrl =
  process.env.DATABASE_URL ??
  "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const tenantId = "00000000-0000-4000-8000-000000004502";

function service(pool: OperixPool): CrmService {
  return new CrmService({
    pool,
    clock: { now: () => new Date() },
    kpis: new KpiService({ pool, clock: { now: () => new Date() } }),
  });
}

describe("Team alert input checks", () => {
  // Validation runs before any query, so no database is needed.
  const crm = service(new OperixPool({ connectionString: databaseUrl }));

  it("rejects a bad kind, severity or message", async () => {
    await expect(crm.createAlert(tenantId, { kind: "x", message: "m" })).rejects.toThrow(/kind/);
    await expect(
      crm.createAlert(tenantId, { kind: "LOW_STOCK", severity: "panic", message: "m" }),
    ).rejects.toThrow(/severity/);
    await expect(crm.createAlert(tenantId, { kind: "LOW_STOCK", message: "  " })).rejects.toThrow(
      /message/,
    );
  });
});

describe.skipIf(!runDbTests)("Team alerts against Postgres", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const crm = service(pool);

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from alerts where organization_id=$1", [tenantId]);
    await client.query("delete from organizations where id=$1", [tenantId]);
    await client.query(
      "insert into organizations (id, slug, name) values ($1,'alerts-a','Alerts Tenant')",
      [tenantId],
    );
  });

  afterAll(async () => {
    await client.query("delete from alerts where organization_id=$1", [tenantId]);
    await client.query("delete from organizations where id=$1", [tenantId]);
    await pool.end();
    await client.end();
  });

  it("raises, dedupes, lists and acknowledges an alert", async () => {
    const first = await crm.createAlert(tenantId, {
      kind: "low_stock",
      severity: "critical",
      message: "SKU TEE-M has 2 left",
      dedupeKey: "TEE-M",
      source: "n8n",
    });
    expect(first.created).toBe(true);
    expect(first.alert).toMatchObject({ kind: "LOW_STOCK", severity: "critical", source: "n8n" });

    const repeat = await crm.createAlert(tenantId, {
      kind: "LOW_STOCK",
      message: "SKU TEE-M has 1 left",
      dedupeKey: "TEE-M",
    });
    expect(repeat.created).toBe(false);

    const other = await crm.createAlert(tenantId, { kind: "NEW_ORDER", message: "Order #1001" });
    expect(other.created).toBe(true);

    expect((await crm.listAlerts(tenantId, { open: true })).map((a) => a.kind).sort()).toEqual([
      "LOW_STOCK",
      "NEW_ORDER",
    ]);

    const acked = await crm.acknowledgeAlert(tenantId, first.alert!.id);
    expect(acked.acknowledgedAt).not.toBeNull();
    expect((await crm.listAlerts(tenantId, { open: true })).map((a) => a.kind)).toEqual(["NEW_ORDER"]);
    expect(await crm.listAlerts(tenantId)).toHaveLength(2);
  });

  it("404s an unknown alert", async () => {
    await expect(
      crm.acknowledgeAlert(tenantId, "00000000-0000-4000-8000-00000000ffff"),
    ).rejects.toMatchObject({ statusCode: 404 });
  });
});
