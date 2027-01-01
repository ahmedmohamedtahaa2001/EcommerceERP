import { randomBytes, randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { deliveryReports, MessageLog } from "../src/contexts/integration/connections/message-log";
import { OrgMessenger } from "../src/contexts/integration/connections/messaging";
import { ConnectionService } from "../src/contexts/integration/connections/service";
import { SecretVault } from "../src/contexts/integration/connections/vault";
import { RecipeService, fill, templateValues } from "../src/contexts/automation/recipes/service";
import { TenantSettingsService } from "../src/contexts/platform/settings/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";

/** Recipes: one event → one action, once, through the business's own channels. */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-0000000e1c01";

describe("recipe messages", () => {
  it("a template gets its values in the order the message uses them, never an empty one", () => {
    expect(templateValues("طلبك {order} يا {name}: {tracking}", { order: "OP-1", name: "", tracking: "77" })).toEqual(["OP-1", "—", "77"]);
  });

  it("reads delivery reports, and ignores what is not one", () => {
    const report = { entry: [{ changes: [{ value: { statuses: [
      { id: "w1", status: "delivered" }, { id: "w2", status: "failed", errors: [{ code: 131026, title: "Message undeliverable" }] }, { id: "w3", status: "strange" }, null] } }] }] };
    expect(deliveryReports(report)).toEqual([
      { messageId: "w1", status: "delivered", errorCode: null, errorDetail: null },
      { messageId: "w2", status: "failed", errorCode: "131026", errorDetail: "Message undeliverable" }]);
    for (const junk of [null, {}, { entry: "x" }, { entry: [{ changes: [{}] }] }]) expect(deliveryReports(junk)).toEqual([]);
  });

  it("fills the placeholders and leaves the rest", () => {
    expect(fill("طلبك {order} — جهّز {amount} ({x})", { order: "OP-1", amount: "350 ج.م" })).toBe("طلبك OP-1 — جهّز 350 ج.م ({x})");
  });
});

describe.skipIf(!runDbTests)("automation recipes", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const settings = new TenantSettingsService(pool);
  const connections = new ConnectionService({ pool, vault: new SecretVault({ key: randomBytes(32).toString("base64") }) });
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  /** What the invented provider does next; no real one is ever called. */
  let answer: (() => Response) | null = null;
  const log = new MessageLog(pool);
  const messenger = new OrgMessenger(connections, async (url, init) => {
    calls.push({ url, body: JSON.parse(String(init?.body)) });
    return answer ? answer() : new Response(JSON.stringify({ messages: [{ id: `wamid.${calls.length}` }], ok: true }));
  }, log);
  /** Noon in Cairo: customers may be written to. */
  let recipeNow = new Date("2026-12-01T10:00:00Z");
  const recipes = new RecipeService({ pool, messenger, settings, clock: { now: () => recipeNow } });
  const ids: Record<string, string> = {};

  async function order(name: string, method: "cod" | "prepaid", status = "out_for_delivery") {
    const cu = (await client.query<{ id: string }>(
      "insert into customers (organization_id, phone, full_name) values ($1, $2, $3) returning id",
      [ORG, `+2010${Math.floor(Math.random() * 1e8).toString().padStart(8, "0")}`, name])).rows[0]!.id;
    const id = randomUUID();
    ids[name] = id;
    await client.query(
      `insert into orders (id, organization_id, order_number, customer_id, status, subtotal_minor, total_minor)
       values ($1, $2, $3, $4, $5, 35000, 35000)`, [id, ORG, `RC-${name}`, cu, status]);
    await client.query(
      `insert into payments (organization_id, order_id, method, amount_minor, currency, status)
       values ($1, $2, $3, 35000, 'EGP', 'pending')`, [ORG, id, method]);
    return id;
  }
  const event = (orderId: string, to: string) =>
    client.query(
      `insert into order_events (organization_id, order_id, event_type, to_status, actor_type)
       values ($1, $2, 'status_changed', $3, 'system')`, [ORG, orderId, to]);

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'rc-test', 'RC')", [ORG]);
    await connections.create(ORG, null, { provider: "whatsapp_cloud", values: { phone_number_id: "111", access_token: "tok", app_secret: "sec" } });
    await connections.create(ORG, null, { provider: "telegram", values: { bot_token: "1:A", chat_id: "-1" } });
    const cod = await order("Mona", "cod");
    const pre = await order("Ali", "prepaid");
    await client.query(
      "insert into shipments (organization_id, order_id, sequence, carrier, tracking_number, status) values ($1, $2, 1, 'bosta', '77001', 'label_created')",
      [ORG, cod]);
    await event(cod, "shipped");
    await event(cod, "out_for_delivery");
    await event(pre, "out_for_delivery");
    await event(cod, "returned_to_sender");
  });
  afterAll(async () => {
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.end();
    await pool.end();
  });

  it("does nothing while recipes are off", async () => {
    expect(await recipes.runFor(ORG)).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it("runs each enabled recipe once per event, through WhatsApp and Telegram", async () => {
    const s = await recipes.getSettings(ORG);
    s.recipes.order_shipped.enabled = true;
    s.recipes.cash_reminder.enabled = true;
    s.recipes.refused_alert.enabled = true;
    await recipes.saveSettings(ORG, s);

    expect(await recipes.runFor(ORG)).toBe(4); // shipped, 2 reminders (1 skipped), refused alert
    const whatsapp = calls.filter((c) => c.url.includes("graph.facebook.com"));
    expect(whatsapp).toHaveLength(2);
    expect(JSON.stringify(whatsapp[0]!.body)).toContain("77001");
    expect(JSON.stringify(whatsapp.map((w) => w.body))).toContain("جهّز");
    const telegram = calls.filter((c) => c.url.includes("api.telegram.org"));
    expect(String(telegram[0]!.body.text)).toContain("RC-Mona");

    const runs = await recipes.runs(ORG);
    expect(runs.find((r) => r.orderNumber === "RC-Ali")).toMatchObject({ recipe: "cash_reminder", state: "skipped", code: "prepaid" });

    expect(await recipes.runFor(ORG)).toBe(0); // nothing twice
    expect(calls).toHaveLength(3);
  });

  it("what the log calls no news is told to nobody", async () => {
    const id = await order("Quiet", "cod", "shipped");
    await event(id, "shipped");
    await client.query("update outbox_events set quiet = 'passed_over' where order_id = $1 and event_type = 'order.status_changed'", [id]);
    await recipes.runFor(ORG);
    expect((await client.query("select 1 from recipe_runs where order_id = $1", [id])).rowCount).toBe(0);
    await client.query("delete from orders where id = $1", [id]);
  });

  it("switched on again, it tells only what happens from then on", async () => {
    const s = await recipes.getSettings(ORG);
    s.recipes.order_confirmed.enabled = true;
    const old = await order("Before", "cod", "confirmed");
    await event(old, "confirmed");
    const was = recipeNow;
    recipeNow = new Date();
    await new Promise((r) => setTimeout(r, 20));
    recipeNow = new Date();
    await recipes.saveSettings(ORG, s);
    expect((await recipes.getSettings(ORG)).recipes.order_confirmed.since).toBe(recipeNow.toISOString());
    recipeNow = was;
    const before = calls.length;
    await recipes.runFor(ORG);
    expect(calls).toHaveLength(before);
    s.recipes.order_confirmed.enabled = false;
    await recipes.saveSettings(ORG, s);
  });

  // ---- G25: tries, limits, and saying what really happened ------------------

  /** A shipped order whose message is noted and tried once with this answer. */
  async function shipped(name: string, first: (() => Response) | null) {
    const id = await order(name, "cod", "shipped");
    await event(id, "shipped");
    answer = first;
    const before = calls.length;
    await recipes.runFor(ORG);
    const run = async () => (await recipes.runs(ORG)).find((r) => r.orderNumber === `RC-${name}`)!;
    const due = () => client.query("update recipe_runs set next_attempt_at = now() where order_id = $1 and status = 'queued'", [id]);
    return { id, run, due, tries: () => calls.length - before };
  }
  const says = (status: number, error?: object) => () => new Response(error ? JSON.stringify({ error }) : "bad gateway", { status });

  it("at night the customer's message waits, and the team's goes out", async () => {
    answer = null;
    recipeNow = new Date("2026-12-01T01:00:00Z");
    const [mine, theirs] = [await order("Night", "cod", "shipped"), await order("NightBack", "cod", "returned_to_sender")];
    await event(mine, "shipped");
    await event(theirs, "returned_to_sender");
    const before = calls.length;
    await recipes.runFor(ORG);
    expect(calls.slice(before).map((c) => new URL(c.url).host)).toEqual(["api.telegram.org"]);
    recipeNow = new Date("2026-12-01T10:00:00Z");
    await recipes.runFor(ORG);
    expect(calls.slice(before).map((c) => new URL(c.url).host)).toEqual(["api.telegram.org", "graph.facebook.com"]);
  });

  it("no clear answer: a person says what became of it, and nothing is sent again", async () => {
    const [came, lost] = [await shipped("CameTwo", says(502)), await shipped("LostTwo", says(502))];
    expect([(await came.run()).state, (await lost.run()).state]).toEqual(["uncertain", "uncertain"]);
    await expect(recipes.settle(ORG, (await came.run()).id, "maybe")).rejects.toMatchObject({ code: "recipe-settle" });
    await recipes.settle(ORG, (await came.run()).id, "arrived");
    await recipes.settle(ORG, (await lost.run()).id, "closed");
    expect([(await came.run()).state, (await lost.run()).state]).toEqual(["accepted", "skipped"]);
    await expect(recipes.settle(ORG, (await lost.run()).id, "arrived")).rejects.toMatchObject({ code: "recipe-run-state" });
    answer = null;
    const before = calls.length;
    await recipes.runFor(ORG);
    expect(calls.length).toBe(before);
  });

  it("an outage is tried again later, up to a limit, and then a person can ask again", async () => {
    const m = await shipped("Outage", says(503, { message: "down", code: 131016 }));
    expect(await m.run()).toMatchObject({ state: "queued", attempts: 1, code: "131016", canRetry: false });
    await recipes.runFor(ORG); // not due yet
    expect(m.tries()).toBe(1);
    for (let i = 0; i < 6; i++) { await m.due(); await recipes.runFor(ORG); }
    expect(m.tries()).toBe(5);
    expect(await m.run()).toMatchObject({ state: "failed", attempts: 5, code: "tries_used", canRetry: true });
    answer = null;
    await recipes.retry(ORG, (await m.run()).id, false);
    await expect(recipes.retry(ORG, (await m.run()).id, false)).rejects.toMatchObject({ code: "recipe-run-not-failed" });
    await recipes.runFor(ORG);
    expect(await m.run()).toMatchObject({ state: "accepted", attempts: 1, channel: "whatsapp", code: null });
  });

  it("a refusal is final at once, with the provider's reason", async () => {
    const m = await shipped("Refused", says(400, { message: "Not a WhatsApp number", code: 131026 }));
    await m.due(); await recipes.runFor(ORG);
    expect(m.tries()).toBe(1);
    expect(await m.run()).toMatchObject({ state: "failed", code: "131026", detail: expect.stringContaining("Not a WhatsApp number") });
  });

  it("an account or template problem waits for a person to fix it, and is not lost", async () => {
    const m = await shipped("Paused", says(400, { message: "Template is paused", code: 132015 }));
    expect(await m.run()).toMatchObject({ state: "queued", code: "132015" });
    answer = null;
    await recipes.runFor(ORG);
    expect(m.tries()).toBe(1); // not before its time
    await client.query("update recipe_runs set next_attempt_at = now() where order_id = $1", [m.id]);
    await recipes.runFor(ORG);
    expect(await m.run()).toMatchObject({ state: "accepted" });
  });

  it("no clear answer is never sent again by itself", async () => {
    for (const [name, first] of [
      ["Gateway", says(502)],
      ["Timeout", () => { throw Object.assign(new Error("aborted"), { name: "TimeoutError" }); }],
      ["NoNumber", () => new Response(JSON.stringify({ messages: [] }))],
    ] as const) {
      const m = await shipped(name, first);
      await client.query("update recipe_runs set next_attempt_at = now() where order_id = $1", [m.id]);
      answer = null;
      await recipes.runFor(ORG);
      expect(m.tries()).toBe(1);
      expect(await m.run()).toMatchObject({ state: "uncertain", canRetry: true });
      await expect(recipes.retry(ORG, (await m.run()).id, false)).rejects.toMatchObject({ code: "recipe-run-uncertain" });
    }
    // A server that stopped in the middle of a send leaves the same doubt.
    const cut = await shipped("Cut", null);
    await client.query("update recipe_runs set status = 'sending', claimed_at = now() - interval '11 minutes' where order_id = $1", [cut.id]);
    await recipes.runFor(ORG);
    expect(await cut.run()).toMatchObject({ state: "uncertain", code: "cut_off" });
    expect(cut.tries()).toBe(1);
  });

  it("a connection that was never made is safe to try again", async () => {
    const m = await shipped("Refusal", () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }); });
    expect(await m.run()).toMatchObject({ state: "queued", code: "ECONNREFUSED" });
    answer = null; await m.due(); await recipes.runFor(ORG);
    expect((await m.run()).state).toBe("accepted");
  });

  it("two runs at once send each message once", async () => {
    const id = await order("Twice", "cod", "shipped");
    await event(id, "shipped");
    answer = null;
    const before = calls.length;
    await Promise.all([recipes.runFor(ORG), recipes.runFor(ORG), recipes.runFor(ORG)]);
    expect(calls.length - before).toBe(1);
  });

  it("says delivered or failed only when the provider reports it", async () => {
    const m = await shipped("Report", null);
    expect((await m.run()).state).toBe("accepted");
    const messageId = (await client.query("select provider_message_id from recipe_runs where order_id = $1", [m.id])).rows[0].provider_message_id;
    const report = (status: "sent" | "delivered" | "failed") => log.report(ORG, [{ messageId, status, errorCode: status === "failed" ? "131026" : null, errorDetail: null }]);
    await report("delivered");
    expect((await m.run()).state).toBe("delivered");
    expect(await report("sent")).toBe(0); // a late, earlier report changes nothing
    expect((await m.run()).state).toBe("delivered");

    const lost = await shipped("Lost", null);
    const lostId = (await client.query("select provider_message_id from recipe_runs where order_id = $1", [lost.id])).rows[0].provider_message_id;
    await log.report(ORG, [{ messageId: lostId, status: "failed", errorCode: "131047", errorDetail: "More than 24 hours" }]);
    expect(await lost.run()).toMatchObject({ state: "failed", code: "131047", detail: "More than 24 hours", canRetry: true });
    expect((await recipes.runs(ORG, { problems: true })).some((r) => r.orderNumber === "RC-Lost")).toBe(true);
    await recipes.retry(ORG, (await lost.run()).id, false);
    await recipes.runFor(ORG);
    expect((await lost.run()).state).toBe("accepted");
  });

  it("the order moved on, or the message is too late: nothing is sent", async () => {
    const m = await shipped("Moved", says(503, { message: "down" }));
    await client.query("update orders set status = 'delivered' where id = $1", [m.id]);
    answer = null; await m.due(); await recipes.runFor(ORG);
    expect(m.tries()).toBe(1);
    expect(await m.run()).toMatchObject({ state: "skipped", code: "order_moved" });

    const late = await shipped("Late", says(503, { message: "down" }));
    await client.query("update recipe_runs set expires_at = now() - interval '1 minute' where order_id = $1", [late.id]);
    answer = null; await late.due(); await recipes.runFor(ORG);
    expect(late.tries()).toBe(1);
    expect(await late.run()).toMatchObject({ state: "failed", code: "expired", canRetry: false });
    await expect(recipes.retry(ORG, (await late.run()).id, false)).rejects.toMatchObject({ code: "recipe-run-expired" });
  });

  it("with no channel it waits, and goes out once one is connected", async () => {
    const held = (await client.query("delete from provider_connections where organization_id = $1 and provider = 'whatsapp_cloud' returning id", [ORG])).rowCount;
    expect(held).toBe(1);
    const m = await shipped("Waiting", null);
    expect(m.tries()).toBe(0);
    expect((await m.run()).state).toBe("not_connected");
    await connections.create(ORG, null, { provider: "whatsapp_cloud", values: { phone_number_id: "111", access_token: "tok", app_secret: "sec" } });
    await recipes.runFor(ORG);
    expect(await m.run()).toMatchObject({ state: "accepted", recipient: expect.stringMatching(/^…\d{4}$/) });
  });
});
