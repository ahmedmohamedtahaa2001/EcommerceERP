import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LeadService } from "../src/contexts/customers/leads/service";
import { TenantSettingsService } from "../src/contexts/platform/settings/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";

/** Botopia's routing rules on leads: same owner for returning customers, SLA reassignment. */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-0000000d1e01";

describe.skipIf(!runDbTests)("lead routing rules", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const leads = new LeadService(pool, new TenantSettingsService(pool));
  const agents: string[] = [];
  let customer = "";

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'lr-test', 'LR')", [ORG]);
    for (let i = 0; i < 2; i++) {
      const id = randomUUID();
      agents.push(id);
      await client.query("insert into users (id, email, password_hash) values ($1, $2, 'x')", [id, `agent${i}-${id}@lr.test`]);
      await client.query("insert into memberships (organization_id, user_id, role) values ($1, $2, 'sales_agent')", [ORG, id]);
    }
    customer = (await client.query<{ id: string }>(
      "insert into customers (organization_id, phone, full_name) values ($1, '+201055500011', 'Hany') returning id", [ORG])).rows[0]!.id;
  });
  afterAll(async () => {
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("delete from users where email like '%@lr.test'");
    await client.end();
    await pool.end();
  });

  it("records what came from the chat, and a returning customer goes back to the same rep", async () => {
    const first = await leads.create(ORG, {
      channel: "whatsapp", customerId: customer, source: "facebook_ad", summary: "50 chairs for a café",
      quantity: 50, nextStep: "Send a quote", nextStepAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    expect(first).toMatchObject({ source: "facebook_ad", quantity: 50, stage: "assigned", returningCustomer: false });
    expect(first.assignedAt).not.toBeNull();
    const second = await leads.create(ORG, { channel: "whatsapp", customerId: customer });
    expect(second.assigneeId).toBe(first.assigneeId);
  });

  it("flags an old customer who comes back", async () => {
    await client.query(
      `insert into orders (organization_id, order_number, customer_id, status, subtotal_minor, total_minor)
       values ($1, 'LR-1', $2, 'delivered', 100, 100)`, [ORG, customer]);
    const back = await leads.create(ORG, { channel: "phone", customerId: customer });
    expect(back.returningCustomer).toBe(true);
  });

  it("answering stops the clock; an unanswered lead moves to the other rep", async () => {
    const answered = await leads.create(ORG, { channel: "web" });
    const moved = await leads.moveStage(ORG, answered.id, "in_contact");
    expect(moved.firstResponseAt).not.toBeNull();

    const waiting = await leads.create(ORG, { channel: "web" });
    await client.query("update leads set assigned_at = now() - interval '2 hours' where id = $1", [waiting.id]);
    const result = await leads.reassignUnanswered(30);
    const mine = result.find((r) => r.leadId === waiting.id);
    expect(mine).toBeDefined();
    expect(mine!.to).not.toBe(waiting.assigneeId);
    const after = await leads.get(ORG, waiting.id);
    expect(after).toMatchObject({ reassignCount: 1, assigneeId: mine!.to });
  });

  it("updates details later without touching the rest", async () => {
    const lead = await leads.create(ORG, { channel: "web", summary: "first" });
    const updated = await leads.updateDetails(ORG, lead.id, { nextStep: "Call back", summary: null });
    expect(updated).toMatchObject({ nextStep: "Call back", summary: null, channel: "web" });
  });
});
