import { OperixPool } from "../src/infrastructure/supabase/pool";
import { randomUUID } from "node:crypto";

import { Client} from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CrmService } from "../src/contexts/customers/crm/service";
import { KpiService } from "../src/contexts/analytics/kpis/service";

/**
 * Segment refresh (Phase 5): membership is computed in one query and written
 * in one insert. These tests pin the rule outputs so the batching change
 * cannot silently alter who lands in a segment.
 */
const databaseUrl =
  process.env.DATABASE_URL ??
  "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const tenantId = "00000000-0000-4000-8000-000000003501";
const pool = new OperixPool({ connectionString: databaseUrl });
const client = new Client({ connectionString: databaseUrl });

async function seedCustomer(name: string, orderStatuses: string[]): Promise<string> {
  const customerId = randomUUID();
  await client.query(
    `insert into customers (id, organization_id, phone, full_name)
     values ($1,$2,$3,$4)`,
    [customerId, tenantId, `+2010${customerId.replace(/-/g, "").slice(0, 8)}`, name],
  );
  for (const status of orderStatuses) {
    await client.query(
      `insert into orders (id, organization_id, order_number, customer_id, status)
       values ($1,$2,$3,$4,$5)`,
      [randomUUID(), tenantId, `OP-SEG-${randomUUID().slice(0, 8)}`, customerId, status],
    );
  }
  return customerId;
}

describe.skipIf(!runDbTests)("segment refresh rules", () => {
  let service: CrmService;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    await client.connect();
    await client.query(
      `insert into organizations (id, slug, name) values ($1,'segment-test','Segment test')
       on conflict do nothing`,
      [tenantId],
    );
    // The DB persists between runs: clear this tenant's CRM rows so counts are exact.
    await client.query("delete from segment_members where organization_id=$1", [tenantId]);
    await client.query("delete from segments where organization_id=$1", [tenantId]);
    await client.query("delete from orders where organization_id=$1", [tenantId]);
    await client.query("delete from customers where organization_id=$1", [tenantId]);
    ids.single = await seedCustomer("Single order", ["validated"]);
    ids.repeat = await seedCustomer("Repeat", ["validated", "shipped"]);
    ids.returned = await seedCustomer("Returned", ["delivered", "returned_to_sender"]);
    ids.none = await seedCustomer("No orders", []);
    service = new CrmService({
      pool,
      clock: { now: () => new Date() },
      kpis: new KpiService({ pool, clock: { now: () => new Date() } }),
    });
    for (const key of ["first_time", "repeat", "high_rto_risk"]) {
      await service.createSegment(tenantId, { key, name: key });
    }
  });

  afterAll(async () => {
    await client.query("delete from segment_members where organization_id=$1", [tenantId]);
    await client.end();
    await pool.end();
  });

  async function membersOf(key: string): Promise<string[]> {
    const rows = await service.listSegmentMembers(tenantId, key);
    return rows.map((r) => r.customerId).sort();
  }

  it("first_time = exactly one order", async () => {
    const result = await service.refreshSegment(tenantId, "first_time");
    expect(await membersOf("first_time")).toEqual([ids.single]);
    expect(result.members).toBe(1);
  });

  it("repeat = two or more orders", async () => {
    const result = await service.refreshSegment(tenantId, "repeat");
    // "Returned" has two orders too, so it is a repeat customer as well.
    expect(await membersOf("repeat")).toEqual([ids.repeat, ids.returned].sort());
    expect(result.members).toBe(2);
  });

  it("high_rto_risk = any returned order", async () => {
    const result = await service.refreshSegment(tenantId, "high_rto_risk");
    expect(await membersOf("high_rto_risk")).toEqual([ids.returned]);
    expect(result.members).toBe(1);
  });

  it("refresh replaces old membership rather than appending", async () => {
    await service.refreshSegment(tenantId, "repeat");
    await service.refreshSegment(tenantId, "repeat");
    expect(await membersOf("repeat")).toEqual([ids.repeat, ids.returned].sort());
  });

  it("a customer with no orders is never a member of an order-based segment", async () => {
    await service.refreshSegment(tenantId, "repeat");
    expect(await membersOf("repeat")).not.toContain(ids.none);
    expect(await membersOf("repeat")).not.toContain(ids.single);
  });
});
