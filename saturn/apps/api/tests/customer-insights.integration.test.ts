import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CustomerInsightsService } from "../src/contexts/customers/customer-insights/service";
import { TenantSettingsService } from "../src/contexts/platform/settings/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { runWithUser } from "../src/infrastructure/supabase/request-context";
import { addTestMember, removeTestMembers } from "./helpers/act-as";

/** Lifecycle stages, ready-made lists and a full duplicate merge. */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-0000000c1501";
const DAY = 86_400_000;

describe.skipIf(!runDbTests)("customer insights", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const insights = new CustomerInsightsService(pool, new TenantSettingsService(pool));
  const ids: Record<string, string> = {};
  let owner = "";

  async function customer(name: string, phone: string, email: string | null = null) {
    const id = (await client.query<{ id: string }>(
      "insert into customers (organization_id, phone, full_name, email) values ($1, $2, $3, $4) returning id",
      [ORG, phone, name, email])).rows[0]!.id;
    ids[name] = id;
    return id;
  }
  async function delivered(customerId: string, daysAgo: number, total = 10_000) {
    await client.query(
      `insert into orders (organization_id, order_number, customer_id, status, subtotal_minor, total_minor, created_at)
       values ($1, 'CI-' || substr(md5(random()::text), 1, 8), $2, 'delivered', $3, $3, $4)`,
      [ORG, customerId, total, new Date(Date.now() - daysAgo * DAY)]);
  }

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'ci-test', 'CI')", [ORG]);
    owner = await addTestMember(client, ORG, "owner");
    await customer("never", "+201000000001");
    await delivered(await customer("once", "+201000000002"), 10);
    const repeat = await customer("repeat", "+201000000003");
    await delivered(repeat, 50);
    await delivered(repeat, 40); // last order 40 days ago → reorder candidate
    const vip = await customer("vip", "+201000000004");
    for (const d of [70, 65, 62, 61, 60.5]) await delivered(vip, d, 50_000); // slipping: at risk
    await delivered(await customer("lost", "+201000000005"), 200);
    const back = await customer("back", "+201000000006");
    await delivered(back, 300);
    await delivered(back, 3); // came back after a long gap
  });
  afterAll(async () => {
    await client.query("delete from organizations where id = $1", [ORG]);
    await removeTestMembers(client);
    await client.end();
    await pool.end();
  });

  it("puts every customer in the right lifecycle stage", async () => {
    const o = await runWithUser(owner, () => insights.overview(ORG));
    expect(o.stages).toMatchObject({ new: 1, first_time: 1, repeat: 1, at_risk: 1, lost: 1, recovered: 1 });
    const atRisk = await runWithUser(owner, () => insights.list(ORG, "at_risk"));
    expect(atRisk.map((c) => c.customerId)).toEqual([ids.vip]); // 5 orders, nothing for 60+ days
  });

  it("ready-made lists: reorder candidates, high-value inactive, contact today", async () => {
    const reorder = await runWithUser(owner, () => insights.list(ORG, "reorder_candidates"));
    expect(reorder.map((c) => c.customerId)).toEqual([ids.repeat]);
    expect(reorder[0]!.reason?.en).toMatch(/40 days/);
    const hvi = await runWithUser(owner, () => insights.list(ORG, "high_value_inactive"));
    expect(hvi[0]!.customerId).toBe(ids.vip);
    const today = await runWithUser(owner, () => insights.list(ORG, "contact_today"));
    expect(today.map((c) => c.customerId)).toEqual(expect.arrayContaining([ids.vip, ids.back]));
  });

  it("custom thresholds change the stages", async () => {
    await runWithUser(owner, () => insights.saveRules(ORG, { vipOrders: 2 }));
    const vip = await runWithUser(owner, () => insights.list(ORG, "vip"));
    expect(vip.map((c) => c.customerId)).toContain(ids.repeat);
    await runWithUser(owner, () => insights.saveRules(ORG, {}));
  });

  it("finds a duplicate by email and merges everything into the older record", async () => {
    const a = await customer("Mona A", "+201011111111", "mona@example.com");
    await new Promise((r) => setTimeout(r, 5));
    const b = await customer("Mona B", "+201022222222", "MONA@example.com ");
    // Unique index forbids the same email; the second one differs only by a trailing space.
    await client.query("insert into addresses (organization_id, customer_id, line1) values ($1, $2, 'street')", [ORG, b]);
    await delivered(b, 5);
    await client.query("insert into leads (organization_id, channel, customer_id) values ($1, 'web', $2)", [ORG, b]);
    // A agreed to offers long ago, B said no yesterday: the no stays.
    for (const [id, yes, days] of [[a, true, 90], [b, false, 1]] as const) {
      await client.query("insert into consents (organization_id, customer_id, channel, purpose, granted, source, granted_at) values ($1, $2, 'whatsapp', 'marketing', $3, 'test', now() - make_interval(days => $4))", [ORG, id, yes, days]);
    }

    const pairs = await runWithUser(owner, () => insights.duplicates(ORG));
    const pair = pairs.find((p) => [p.keep.id, p.merge.id].includes(a))!;
    expect(pair).toMatchObject({ keep: { id: a }, merge: { id: b }, reason: "same_email" });

    const result = await runWithUser(owner, () => insights.merge(ORG, b, a));
    expect(result.moved).toMatchObject({ orders: 1, addresses: 1, leads: 1 });
    expect((await client.query("select marketing_refused($1, '+201022222222') as no", [ORG])).rows[0].no).toBe(true);
    expect((await client.query("select granted from consents where customer_id = $1", [a])).rows).toEqual([{ granted: false }]);
    const left = await client.query("select 1 from customers where id = $1", [b]);
    expect(left.rowCount).toBe(0);
    const moved = await client.query<{ n: number }>("select count(*)::int as n from orders where customer_id = $1", [a]);
    expect(moved.rows[0]!.n).toBe(1);
    await expect(runWithUser(owner, () => insights.merge(ORG, b, a))).rejects.toThrow(/must exist/);
  });
});
