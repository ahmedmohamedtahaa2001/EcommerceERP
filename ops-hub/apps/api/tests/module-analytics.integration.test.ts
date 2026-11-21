import { OperixPool } from "../src/supabase/pool";
import { afterAll, describe, expect, it } from "vitest";

import { ModuleAnalyticsService } from "../src/observability/module-analytics";

const runDbTests = process.env.RUN_DB_TESTS === "1";
const databaseUrl =
  process.env.DATABASE_URL ?? "postgres://ops_hub:ops_hub@localhost:5432/ops_hub";
const tenantId = "00000000-0000-4000-8000-000000007301";
const pool = new OperixPool({ connectionString: databaseUrl });

describe.skipIf(!runDbTests)("Module analytics covers every module (observability)", () => {
  afterAll(async () => {
    await pool.end();
  });

  it("returns a block for each module with the expected fields", async () => {
    const summary = await new ModuleAnalyticsService(pool).summary(tenantId);
    for (const key of [
      "orders", "inventory", "returns", "leads", "tickets", "shipments",
      "exceptions", "cod", "warehouse", "backlog", "customers", "products",
      "suppliers", "settings", "audit", "integrations",
    ] as const) {
      expect(summary, key).toHaveProperty(key);
    }
    expect(summary.customers.repeatRate === null || typeof summary.customers.repeatRate === "number").toBe(true);
    expect(Array.isArray(summary.audit.topActions7d)).toBe(true);
    expect(typeof summary.integrations.webhookDeliveriesByStatus).toBe("object");
    expect(summary.health.outboxLagSeconds).toHaveProperty("sampleSize");
    expect(summary.health.webhookLagSeconds).toHaveProperty("sampleSize");
    expect(summary.health.connectors.bosta).toHaveProperty("active");
  });

  it("reports zeros, not invented figures, for an empty tenant", async () => {
    const summary = await new ModuleAnalyticsService(pool).summary(tenantId);
    expect(summary.customers.total).toBe(0);
    expect(summary.suppliers.total).toBe(0);
    expect(summary.audit.last7d).toBe(0);
    expect(summary.products.variants).toBe(0);
  });
});
