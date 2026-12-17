import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { IntegrationHealthService } from "../src/contexts/integration/health/service";
import { runAsServer } from "../src/infrastructure/supabase/request-context";

const databaseUrl = process.env.DATABASE_URL;
const runDbTests = process.env.RUN_DB_TESTS === "1" && databaseUrl !== undefined;
const tenantId = "00000000-0000-4000-8000-000000004e01";

describe.skipIf(!runDbTests)("Integration health (DB)", () => {
  const pool = new Pool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [tenantId]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'health-test', 'health-test')", [tenantId]);
  });
  afterAll(async () => {
    await client.query("delete from organizations where id = $1", [tenantId]);
    await client.end();
    await pool.end();
  });

  it("reports both providers as off when nothing is connected", async () => {
    const health = await runAsServer(() => new IntegrationHealthService(pool).read(tenantId));
    expect(health.providers.map((p) => [p.provider, p.level])).toEqual([["shopify", "off"], ["bosta", "off"]]);
    expect(health.lastRun).toBeNull();
    expect(health.deadLetters).toBe(0);
  });

  it("counts a given-up webhook and flags the provider", async () => {
    await client.query(
      `insert into bosta_connections (organization_id, api_key, webhook_secret, last_synced_at) values ($1, 'k', 's', now())`,
      [tenantId],
    );
    await client.query(
      `insert into integration_inbox (organization_id, provider, topic, delivery_id, payload, status, attempts)
       values ($1, 'bosta', 'delivery-state', 'x-1', '{}', 'dead', 8)`,
      [tenantId],
    );
    const health = await runAsServer(() => new IntegrationHealthService(pool).read(tenantId));
    const bosta = health.providers.find((p) => p.provider === "bosta")!;
    expect(bosta).toMatchObject({ connected: true, deadWebhooks: 1, level: "attention", reasons: ["dead-webhooks"] });
    expect(bosta.lastWebhookAt).not.toBeNull();
  });
});
