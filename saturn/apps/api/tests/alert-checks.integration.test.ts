import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AlertWatchService, DEFAULT_LIMITS, parseLimits } from "../src/contexts/analytics/kpis/watch-service";
import { TenantSettingsService } from "../src/contexts/platform/settings/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { runWithUser } from "../src/infrastructure/supabase/request-context";
import { addTestMember, removeTestMembers } from "./helpers/act-as";

/** G07: one alert per problem, closed when it is gone, quiet when all is well. */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-0000000a0701";
const CALM = "00000000-0000-4000-8000-0000000a0702";

describe("limits", () => {
  it("keep what is left out, and refuse nonsense", () => {
    expect(parseLimits({ oversold: { limit: 3 } }).oversold).toEqual({ on: true, limit: 3 });
    expect(parseLimits(null)).toEqual(DEFAULT_LIMITS);
    expect(DEFAULT_LIMITS.parcels_unscanned.on).toBe(false);
    for (const bad of [{ oversold: { limit: -1 } }, { oversold: { limit: 1.5 } }, { oversold: { on: "yes" } }, { parcels_unscanned: { hours: 0 } }]) {
      expect(() => parseLimits(bad)).toThrow(/whole number/);
    }
  });
});

describe.skipIf(!runDbTests)("alert checks", () => {
  const client = new Client({ connectionString: databaseUrl });
  const pool = new OperixPool({ connectionString: databaseUrl });
  const watch = new AlertWatchService({ pool, settings: new TenantSettingsService(pool) });
  let order: string;
  const alerts = async (org = ORG) =>
    (await client.query("select kind, resolved_at is not null as solved, params from alerts where organization_id = $1 order by triggered_at, id", [org])).rows;
  const problem = async () =>
    (await client.query<{ id: string }>(
      "insert into exceptions (organization_id, order_id, reason_code, due_at) values ($1, $2, 'INVALID_PHONE', now() - interval '1 hour') returning id", [ORG, order])).rows[0]!.id;
  const solve = (id: string) => client.query("update exceptions set status = 'resolved' where id = $1", [id]);

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = any($1::uuid[])", [[ORG, CALM]]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'alert-checks', 'A'), ($2, 'alert-calm', 'B')", [ORG, CALM]);
    const customer = randomUUID();
    await client.query("insert into customers (id, organization_id, phone) values ($1, $2, '+201000007001')", [customer, ORG]);
    order = (await client.query("insert into orders (organization_id, order_number, customer_id, status, currency, channel) values ($1, 'AL-1', $2, 'pending', 'EGP', 'manual') returning id", [ORG, customer])).rows[0].id;
  });
  afterAll(async () => {
    await client.query("delete from organizations where id = any($1::uuid[])", [[ORG, CALM]]);
    await removeTestMembers(client);
    await client.end();
    await pool.end();
  });

  it("a healthy business stays quiet", async () => {
    expect(await watch.check(CALM)).toEqual({ raised: [], closed: [] });
    expect(await alerts(CALM)).toEqual([]);
    expect((await watch.state(CALM)).find((c) => c.key === "oversold")).toMatchObject({ value: 0, breached: false });
    expect((await watch.state(CALM)).find((c) => c.key === "parcels_unscanned")).toMatchObject({ on: false, value: null });
  });

  it("one alert while it lasts, closed when solved, a new one for a new problem", async () => {
    const first = await problem();
    const both = await Promise.all([watch.check(ORG), watch.check(ORG)]);
    expect(both.flatMap((b) => b.raised)).toEqual(["PROBLEMS_LATE"]);
    const second = await problem();
    expect(await watch.check(ORG)).toEqual({ raised: [], closed: [] });
    expect(await alerts()).toEqual([{ kind: "PROBLEMS_LATE", solved: false, params: { n: 1, hours: 0 } }]);
    await solve(first);
    expect((await watch.check(ORG)).closed).toEqual([]);
    await solve(second);
    expect((await watch.check(ORG)).closed).toEqual(["PROBLEMS_LATE"]);
    expect((await alerts()).map((a) => a.solved)).toEqual([true]);
    const third = await problem();
    expect((await watch.check(ORG)).raised).toEqual(["PROBLEMS_LATE"]);
    await solve(third);
    await watch.check(ORG);
  });

  it("a limit and the off switch are respected, and only settings people change them", async () => {
    const owner = await addTestMember(client, ORG, "owner");
    const agent = await addTestMember(client, ORG, "sales_agent");
    const id = await problem();
    await expect(runWithUser(agent, () => watch.saveLimits(ORG, { problems_late: { limit: 1 } }))).rejects.toThrow(/row-level security/);
    await runWithUser(owner, () => watch.saveLimits(ORG, { problems_late: { limit: 1 } }));
    expect((await runWithUser(owner, () => watch.check(ORG))).raised).toEqual([]);
    await runWithUser(owner, () => watch.saveLimits(ORG, { problems_late: { limit: 0 } }));
    expect((await watch.check(ORG)).raised).toEqual(["PROBLEMS_LATE"]);
    await runWithUser(owner, () => watch.saveLimits(ORG, { problems_late: { on: false } }));
    expect((await watch.check(ORG)).closed).toEqual(["PROBLEMS_LATE"]);
    await solve(id);
  });

  it("every business is checked, and one failure doesn't stop the rest", async () => {
    await client.query("insert into tenant_settings (organization_id, key, value) values ($1, 'alert_checks', '{\"oversold\": {\"limit\": -5}}') on conflict (organization_id, key) do update set value = excluded.value", [CALM]);
    const failed: string[] = [];
    await watch.checkAll((id) => failed.push(id));
    expect(failed).toContain(CALM);
    expect(failed).not.toContain(ORG);
  });
});
