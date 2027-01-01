import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { systemClock } from "@saturn/shared";

import { InboxService } from "../src/contexts/support/inbox/service";
import { SupportService } from "../src/contexts/support/support/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { runWithUser } from "../src/infrastructure/supabase/request-context";
import { addTestMember, removeTestMembers } from "./helpers/act-as";

/** The CS desk: first response, reopen tracking, and the manager numbers. */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-0000000c5e01";

describe.skipIf(!runDbTests)("customer service desk", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const inbox = new InboxService({ pool, clock: systemClock });
  const support = new SupportService(pool);
  // The ticket is half an hour old: just after midnight that was yesterday.
  const from = new Date(Date.now() - 1_800_000).toISOString().slice(0, 10);
  const today = new Date().toISOString().slice(0, 10);
  let agent = "";
  let customer = "";

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'cs-test', 'CS')", [ORG]);
    agent = await addTestMember(client, ORG, "support");
    customer = (await client.query<{ id: string }>(
      "insert into customers (organization_id, phone, full_name) values ($1, '+201000000321', 'Nada') returning id", [ORG])).rows[0]!.id;
  });
  afterAll(async () => {
    await client.query("delete from organizations where id = $1", [ORG]);
    await removeTestMembers(client);
    await client.end();
    await pool.end();
  });

  it("an internal note isn't a first response; the first customer-facing reply is", async () => {
    const t = await runWithUser(agent, () =>
      inbox.createTicket(ORG, { customerId: customer, type: "complaint", subject: "Late delivery", body: "Where is my order?" }));
    await runWithUser(agent, () => inbox.assignTicket(ORG, t.id, agent));
    // Make the ticket 30 minutes old.
    await client.query("update tickets set created_at = now() - interval '30 minutes' where id = $1", [t.id]);
    await runWithUser(agent, () => inbox.reply(ORG, t.id, { body: "checking with the courier", internal: true }));
    expect((await runWithUser(agent, () => support.get(ORG, t.id))).firstResponseAt).toBeNull();
    await runWithUser(agent, () => inbox.reply(ORG, t.id, { body: "It arrives today", internal: false, channel: "whatsapp" }));
    const detail = await runWithUser(agent, () => support.get(ORG, t.id));
    expect(detail.firstResponseAt).not.toBeNull();
    expect(detail).toMatchObject({ subject: "Late delivery", customerName: "Nada", ownerId: agent, priority: "high" });
    expect(detail.messages).toHaveLength(3);

    await runWithUser(agent, () => support.setStatus(ORG, t.id, "resolved"));
    const m = await runWithUser(agent, () => support.metrics(ORG, { from, to: today }));
    expect(m).toMatchObject({ created: 1, resolved: 1, firstContactResolutionRate: 100, backlog: 0 });
    expect(m.firstResponseMinutes.p50).toBeCloseTo(30, 0);
    expect(m.agents[0]).toMatchObject({ handled: 1, resolved: 1, reopened: 0 });

    // The customer writes back: reopening counts against first-contact resolution.
    const reopened = await runWithUser(agent, () => support.setStatus(ORG, t.id, "open"));
    expect(reopened.reopened).toBe(true);
    await runWithUser(agent, () => support.setStatus(ORG, t.id, "resolved"));
    const after = await runWithUser(agent, () => support.metrics(ORG, { from, to: today }));
    expect(after.firstContactResolutionRate).toBe(0);
  });

  it("an unanswered ticket past its SLA shows as breached and oldest waiting", async () => {
    const t = await runWithUser(agent, () => inbox.createTicket(ORG, { customerId: customer, type: "general", body: "hi" }));
    await client.query("update tickets set created_at = now() - interval '3 hours', sla_due_at = now() - interval '1 hour' where id = $1", [t.id]);
    const m = await runWithUser(agent, () => support.metrics(ORG, { from, to: today }));
    expect(m).toMatchObject({ backlog: 1, slaBreached: 1 });
    expect(m.oldestWaitingMinutes).toBeGreaterThanOrEqual(179);
    const list = await runWithUser(agent, () => support.list(ORG, { status: "active" }));
    expect(list[0]).toMatchObject({ id: t.id, breached: true, answered: false, subject: "hi" });
    await expect(runWithUser(agent, () => support.setStatus(ORG, t.id, "nonsense"))).rejects.toThrow(/status must be/);
  });
});
