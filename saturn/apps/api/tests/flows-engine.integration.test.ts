import { randomBytes, randomUUID } from "node:crypto";

import type { FlowEdge, FlowGraph, FlowNode } from "@saturn/contracts";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { AlertWatchService } from "../src/contexts/analytics/kpis/watch-service";
import { ApprovalService } from "../src/contexts/automation/approvals/service";
import { FlowRunner } from "../src/contexts/automation/flows/runner";
import { FlowService } from "../src/contexts/automation/flows/service";
import { TagRuleService } from "../src/contexts/automation/flows/tag-rules";
import { MarketingGate } from "../src/contexts/integration/connections/marketing-gate";
import { MessageLog } from "../src/contexts/integration/connections/message-log";
import { OrgMessenger } from "../src/contexts/integration/connections/messaging";
import { ConnectionService } from "../src/contexts/integration/connections/service";
import { SecretVault } from "../src/contexts/integration/connections/vault";
import { TenantSettingsService } from "../src/contexts/platform/settings/service";
import { CallQueueService } from "../src/contexts/sales/confirmations/queue-service";
import { ConfirmationService } from "../src/contexts/sales/confirmations/service";
import { cancelGate, CancellationService } from "../src/contexts/sales/orders/cancellation-service";
import { OrderLifecycleService } from "../src/contexts/sales/orders/lifecycle-service";
import { PgExceptionStore } from "../src/contexts/sales/orders/pg-exception-store";
import { PgOrderEventStore } from "../src/contexts/sales/orders/pg-order-event-store";
import { PgOrderStore } from "../src/contexts/sales/orders/pg-store";
import { OrderTagService } from "../src/contexts/sales/orders/tag-service";
import { CodService } from "../src/contexts/sales/risk/service";
import { ThreadKeeper } from "../src/contexts/support/conversations/thread-keeper";
import { InboxService } from "../src/contexts/support/inbox/service";
import { ReturnsService } from "../src/contexts/fulfillment/returns/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { flowPorts, flowWords, watchPorts } from "../src/operations/flow-ports";
import { templateFlow, type TemplateKey } from "../../web/src/pages/automations/flows/templates";
import { removeTestMembers } from "./helpers/act-as";

/** Flows from the event to the order, with an invented provider and courier. Nothing leaves this computer. */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-0000000f3001";
const OTHER = "00000000-0000-4000-8000-0000000f3002";

describe.skipIf(!runDbTests)("automation flows: new starts, conditions and the log", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const db = new Client({ connectionString: databaseUrl });
  const connections = new ConnectionService({ pool, vault: new SecretVault({ key: randomBytes(32).toString("base64") }) });
  const sent: { url: string; body: Record<string, any> }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  let provider: (() => Response) | null = null;
  let now = () => new Date();
  const clock = { now: () => now() };
  const messenger = new OrgMessenger(connections, async (url, init) => {
    sent.push({ url, body: JSON.parse(String(init?.body)) });
    return provider ? provider() : new Response(JSON.stringify({ messages: [{ id: `wamid.${randomUUID()}` }], ok: true }));
  }, new MessageLog(pool), new MarketingGate(pool));
  const settings = new TenantSettingsService(pool);
  const exceptions = new PgExceptionStore(pool);
  const lifecycle = new OrderLifecycleService({
    store: new PgOrderStore(pool), stock: { releaseForOrder: async () => 0, fulfillForOrder: async () => 0 } as never, cancelGate: cancelGate(pool),
  });
  const cancellations = new CancellationService({ pool, lifecycle, approvals: new ApprovalService(pool), shopifyNow: async () => null });
  const confirmations = new ConfirmationService({ releaseStock: async () => 0, pool, cod: new CodService({ pool, clock }), lifecycle, cancellations, exceptions, messenger, clock });
  const shipped: string[] = [];
  const ports = flowPorts({
    pool, confirmations, queue: new CallQueueService(pool), cancellations, lifecycle, exceptions, tickets: new InboxService({ pool, clock }), chats: new ThreadKeeper({ pool, clock: { now: () => new Date() }, changed: () => undefined }), returns: new ReturnsService({ pool, clock, stock: {} as never }), tags: new OrderTagService(pool), notes: new PgOrderEventStore(pool), clock,
    bosta: { createDeliveries: async (_t, ids) => ids.map((orderId) => { shipped.push(orderId); return { orderId, ok: true, trackingNumber: "TRK1" }; }) },
  });
  const runner = new FlowRunner({ pool, messenger, words: flowWords, clock, ports });
  const flows = new FlowService(pool, watchPorts(exceptions));
  const tagRules = new TagRuleService({ pool, settings });

  let n = 0;
  async function order(o: { status?: string; phone?: string; task?: boolean; method?: string; line1?: string | null; sku?: string; org?: string } = {}) {
    const org = o.org ?? ORG;
    const phone = o.phone ?? `+2010${String(10_000_000 + ++n)}`;
    const customer = (await db.query("insert into customers (organization_id, phone, full_name) values ($1, $2, 'Mona Ali') on conflict (organization_id, phone) do update set full_name = excluded.full_name returning id", [org, phone])).rows[0].id;
    const id = randomUUID();
    const address = o.line1 === null ? null : (await db.query("insert into addresses (organization_id, customer_id, line1, city, governorate_code) values ($1, $2, $3, 'Nasr City', 'CAI') returning id", [org, customer, o.line1 ?? "12 Example Street, floor 3"])).rows[0].id;
    await db.query("insert into orders (id, organization_id, order_number, customer_id, address_id, status, subtotal_minor, total_minor) values ($1, $2, $3, $4, $5, $6, 35000, 35000)", [id, org, `FL-${id.slice(0, 6)}`, customer, address, o.status ?? "validated"]);
    await db.query("insert into payments (organization_id, order_id, method, amount_minor, currency, status) values ($1, $2, $3, 35000, 'EGP', 'pending')", [org, id, o.method ?? "cod"]);
    if (o.sku) await db.query("insert into order_lines (organization_id, order_id, variant_id, sku, quantity, unit_price_minor, currency) select $1, $2, id, sku, 1, 35000, 'EGP' from variants where organization_id = $1 and sku = $3", [org, id, o.sku]);
    if (o.task !== false) await db.query("insert into cod_tasks (organization_id, order_id, channel, status, due_at) values ($1, $2, 'whatsapp', 'pending', now() + interval '1 day')", [org, id]);
    return { id, phone };
  }
  const event = (orderId: string, to = "validated", meta = "{}") =>
    db.query("insert into order_events (organization_id, order_id, event_type, to_status, actor_type, metadata) values ($1, $2, 'status_changed', $3, 'system', $4::jsonb)", [ORG, orderId, to, meta]);
  const node = (id: string, kind: FlowNode["kind"], config: FlowNode["config"] = {}): FlowNode => ({ id, kind, config });
  async function live(steps: FlowNode[], edges: [string, string, string][], trigger: FlowNode["config"] = { type: "order_status", is: "validated" }, anyHour = true) {
    const graph: FlowGraph = { nodes: [node("t", "trigger", trigger), ...steps], edges: edges.map(([from, exit, to]): FlowEdge => ({ from, exit, to })), ...(anyHour ? { anyHour } : {}) };
    const f = await flows.create(ORG, null, { name: `Flow ${randomUUID().slice(0, 5)}`, graph });
    await flows.publish(ORG, null, f.id);
    return f.id;
  }
  const runOf = async (orderId: string) => {
    const [r] = (await flows.runs(ORG, { orderId })).runs;
    return r ? flows.run(ORG, r.id) : null;
  };
  const path = (r: Awaited<ReturnType<typeof runOf>>) => r?.steps.map((s) => `${s.nodeId}:${s.exit ?? s.status}`).join(" ");
  const problems = async (id: string) => (await db.query("select reason_code, metadata from exceptions where order_id = $1 order by created_at", [id])).rows as { reason_code: string; metadata: Record<string, string> }[];
  const due = (orderId: string) => db.query("update flow_runs set resume_at = now() where order_id = $1", [orderId]);

  beforeAll(async () => {
    await db.connect();
    await db.query("delete from organizations where id = any($1)", [[ORG, OTHER]]);
    await db.query("insert into organizations (id, slug, name) values ($1, 'fe-test', 'FE'), ($2, 'fe-other', 'FEO')", [ORG, OTHER]);
    await connections.create(ORG, null, { provider: "whatsapp_cloud", values: { phone_number_id: "111", access_token: "tok", app_secret: "sec" } });
    await connections.create(ORG, null, { provider: "telegram", values: { bot_token: "1:A", chat_id: "-1" } });
    for (const sku of ["SHIRT", "SOCKS"]) {
      const p = (await db.query("insert into products (organization_id, name_ar, name_en, status) values ($1, $2, $2, 'active') returning id", [ORG, sku])).rows[0].id;
      await db.query("insert into variants (organization_id, product_id, sku, price_minor) values ($1, $2, $3, 20000)", [ORG, p, sku]);
    }
  });
  beforeEach(async () => {
    await db.query("delete from flows where organization_id = $1", [ORG]);
    await db.query("update organizations set access_policy = 'current' where id = $1", [ORG]);
    sent.length = 0;
    provider = null;
    now = () => new Date();
  });
  afterAll(async () => {
    await removeTestMembers(db);
    await db.query("delete from organizations where id = any($1)", [[ORG, OTHER]]);
    await db.end();
    await pool.end();
  });

  const ALL = { ship: true, assign: true };
  const NOTE = node("n", "note", { text: "Look at {order}" });
  const noteFlow = (trigger: FlowNode["config"]) => live([NOTE], [["t", "next", "n"]], trigger);
  const notes = async (id: string) => (await db.query("select note, customer_visible, source from order_events where order_id = $1 and event_type = 'note'", [id])).rows as { note: string; customer_visible: boolean; source: string }[];
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
  const inState = (orderId: string, to: string, minutes: number) =>
    db.query("insert into order_events (organization_id, order_id, event_type, to_status, created_at) values ($1, $2, 'status_changed', $3, $4)", [ORG, orderId, to, ago(minutes)]);
  /** As if it had been published long ago. */
  const longLive = (flowId: string) => db.query("update flows set published_at = now() - interval '30 days' where id = $1", [flowId]);
  const call = async (orderId: string, outcome: string, channel = "call") =>
    db.query("insert into cod_attempts (organization_id, task_id, channel, outcome) select $1, id, $3, $4 from cod_tasks where order_id = $2", [ORG, orderId, channel, outcome]);
  /** Three in the morning in Egypt, or noon. Ahead of the database's own clock, as a night always is. */
  const tomorrow = (hour: string) => new Date(`${new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)}T${hour}:00:00Z`);
  const flowsOff = () => db.query("delete from flows where organization_id = $1", [ORG]);
  const started = async () => (await runner.runFor(ORG)).started;

  it("an order that stays in a state: once, only when the time is over, and only while it is still there", async () => {
    await longLive(await noteFlow({ type: "order_waiting", is: "validated", minutes: 120 }));
    const [late, young, moved, back, old] = [await order(), await order(), await order({ status: "confirmed" }), await order(), await order()];
    await inState(late.id, "validated", 125);
    await inState(young.id, "validated", 115);
    await inState(moved.id, "validated", 125);
    await inState(moved.id, "confirmed", 60);
    // It left the state and came back an hour ago: its time began again.
    await inState(back.id, "validated", 125);
    await inState(back.id, "on_hold", 90);
    await inState(back.id, "validated", 60);
    // Due more than a day ago: yesterday's news.
    await inState(old.id, "validated", 120 + 25 * 60);
    expect(await started()).toBe(1);
    expect(await started()).toBe(0);
    expect(path(await runOf(late.id))).toBe("t:next n:next");
    for (const o of [young, moved, back, old]) expect(await runOf(o.id)).toBeNull();
    const [note] = await notes(late.id);
    expect(note).toMatchObject({ customer_visible: false, source: "system" });
    expect(note!.note).toMatch(/^Flow .+: Look at FL-/);
    const run = (await runOf(late.id))!;
    expect(Math.abs(run.eventAt!.getTime() - ago(5).getTime())).toBeLessThan(60_000);
  });

  it("publishing takes orders whose time runs out from then on, not those that waited long before", async () => {
    const [before, after] = [await order(), await order()];
    await inState(before.id, "validated", 60);
    await inState(after.id, "validated", 29);
    const f = await noteFlow({ type: "order_waiting", is: "validated", minutes: 30 });
    await db.query("update flows set published_at = now() - interval '2 minutes' where id = $1", [f]);
    expect(await started()).toBe(0);
    await db.query("update order_events set created_at = created_at - interval '2 minutes' where order_id = $1", [after.id]);
    expect(await started()).toBe(1);
    expect(await runOf(before.id)).toBeNull();
  });

  it("a message about waiting is not sent once the order moved on in the night", async () => {
    await longLive(await live([node("m", "message", { text: "Still waiting for you" })], [["t", "next", "m"]], { type: "order_waiting", is: "validated", minutes: 60 }, false));
    const o = await order();
    await inState(o.id, "validated", 61);
    now = () => tomorrow("01");
    await runner.runFor(ORG);
    expect((await runOf(o.id))?.waitingFor).toBe("hours");
    await db.query("update orders set status = 'confirmed' where id = $1", [o.id]);
    now = () => tomorrow("10");
    await due(o.id);
    await runner.runDue(ORG);
    expect(sent).toHaveLength(0);
    expect((await runOf(o.id))?.errorCode).toBe("order_moved");
  });

  it("how a call ended: the chosen result, only from people, not for a customer's own answer", async () => {
    await noteFlow({ type: "call_result", is: "no_answer" });
    const any = await noteFlow({ type: "call_result", oncePerOrder: false });
    const [a, b, c, d] = [await order(), await order(), await order(), await order()];
    await call(a.id, "no_answer");
    await call(b.id, "wrong_number");
    await call(c.id, "call_back", "whatsapp");
    await call(d.id, "confirmed");
    expect(await started()).toBe(3);
    expect(await notes(a.id)).toHaveLength(2);
    expect(await notes(b.id)).toHaveLength(1);
    expect(await notes(c.id)).toHaveLength(0);
    expect(await notes(d.id)).toHaveLength(0);
    // Every call counts for the one, only the first for the other.
    await call(a.id, "no_answer");
    expect(await started()).toBe(1);
    expect((await flows.get(ORG, any)).runs.total).toBe(3);
  });

  it("the real answer of a caller starts it, through the call service", async () => {
    await noteFlow({ type: "call_result", is: "no_answer" });
    const o = await order();
    const task = (await db.query("select id from cod_tasks where order_id = $1", [o.id])).rows[0].id;
    await confirmations.answer(ORG, task, { result: "no_answer", source: "agent", actor: null, requestId: randomUUID() });
    expect(await started()).toBe(1);
  });

  it("collected money: when all of it is there, once, also when it is counted again", async () => {
    await noteFlow({ type: "payment_collected", is: "leftover" });
    const [all, part, card] = [await order(), await order(), await order({ method: "card" })];
    const collect = (id: string, minor: number) => db.query("update payments set collected_minor = $2 where order_id = $1", [id, minor]);
    await collect(all.id, 35000);
    await collect(part.id, 1000);
    await collect(card.id, 35000);
    expect(await started()).toBe(1);
    await collect(all.id, 0);
    await collect(all.id, 35000);
    expect(await started()).toBe(0);
    expect(await runOf(part.id)).toBeNull();
    expect(await runOf(card.id)).toBeNull();
  });

  it("a new problem starts a flow; what flows open themselves never does, so they cannot wake each other", async () => {
    await live([node("i", "issue", { title: "Look", hours: 2 })], [["t", "next", "i"]], { type: "problem_opened", oncePerOrder: false });
    await noteFlow({ type: "problem_opened", is: "INSUFFICIENT_STOCK" });
    const [stock, phone, old] = [await order(), await order(), await order()];
    const open = (id: string, code: string, meta: object = {}) => exceptions.create(ORG, id, code, new Date(Date.now() + 3_600_000), meta as never);
    await open(stock.id, "INSUFFICIENT_STOCK");
    await open(phone.id, "INVALID_PHONE");
    await open(old.id, "FINAL_RESULT_UNKNOWN", { historical: true });
    expect(await started()).toBe(3);
    expect((await problems(stock.id)).map((p) => p.reason_code)).toEqual(["INSUFFICIENT_STOCK", "FLOW_ISSUE"]);
    // The FLOW_ISSUE problems are there now, and start nothing.
    expect(await started()).toBe(0);
    expect(await started()).toBe(0);
    expect(await runOf(old.id)).toBeNull();
  });

  it("a customer is not written to about a problem somebody solved meanwhile", async () => {
    await live([node("m", "message", { text: "We are looking into it" })], [["t", "next", "m"]], { type: "problem_opened", is: "DELIVERY_EXCEPTION" }, false);
    const o = await order({ status: "shipped" });
    const p = await exceptions.create(ORG, o.id, "DELIVERY_EXCEPTION", new Date(Date.now() + 3_600_000));
    now = () => tomorrow("01");
    await runner.runFor(ORG);
    await db.query("update exceptions set status = 'resolved', resolved_at = now() where id = $1", [p.id]);
    now = () => tomorrow("10");
    await due(o.id);
    await runner.runDue(ORG);
    expect([sent.length, (await runOf(o.id))?.errorCode]).toEqual([0, "order_moved"]);
  });

  it("started by hand: two clicks and two people at once make one run, and events never start it", async () => {
    const f = await noteFlow({ type: "manual", oncePerOrder: false });
    const o = await order();
    await event(o.id);
    expect(await started()).toBe(0);
    const requestId = randomUUID();
    const tries = await Promise.allSettled([
      flows.start(ORG, null, f, { orderId: o.id, requestId }, ALL), flows.start(ORG, null, f, { orderId: o.id, requestId }, ALL),
      flows.start(ORG, null, f, { orderId: o.id, requestId: randomUUID() }, ALL),
    ]);
    const { rows } = await db.query("select id, status from flow_runs where flow_id = $1", [f]);
    expect(rows).toHaveLength(1);
    expect(tries.filter((t) => t.status === "rejected").map((t) => (t as PromiseRejectedResult).reason.code)).toEqual(tries.some((t) => t.status === "fulfilled" && !t.value.repeated) && tries.filter((t) => t.status === "rejected").length === 2 ? ["flow-running", "flow-running"] : ["flow-running"]);
    await runner.runDue(ORG);
    expect(await notes(o.id)).toHaveLength(1);
    // It may run again, up to five times a day.
    for (let i = 0; i < 4; i++) { await flows.start(ORG, null, f, { orderId: o.id, requestId: randomUUID() }, ALL); await runner.runDue(ORG); }
    await expect(flows.start(ORG, null, f, { orderId: o.id, requestId: randomUUID() }, ALL)).rejects.toMatchObject({ code: "flow-ran" });
  });

  it("started by hand is refused for what may not be: other flows, a paused one, a cancelled or foreign order, a parcel without the right, a second time", async () => {
    const hand = await noteFlow({ type: "manual" });
    const usual = await noteFlow({ type: "order_created" });
    const ships = await live([node("s", "ship")], [["t", "next", "s"]], { type: "manual" });
    const o = await order();
    const go = (flow: string, orderId = o.id, right = true, requestId: unknown = randomUUID(), org = ORG) => flows.start(org, null, flow, { orderId, requestId }, { ship: right, assign: right }).then(() => "ok", (e) => e.code);
    expect(await go(usual)).toBe("flow-state");
    expect(await go(ships, o.id, false)).toBe("forbidden");
    expect(await go(hand, (await order({ status: "cancelled" })).id)).toBe("flow-order-cancelled");
    expect(await go(hand, (await order({ org: OTHER })).id)).toBe("flow-order-missing");
    expect(await go(hand, o.id, true, randomUUID(), OTHER)).toBe("flow-state");
    expect(await go(hand, o.id, true, "x")).toBe("flow-request");
    expect(await go(hand)).toBe("ok");
    await runner.runDue(ORG);
    expect(await go(hand)).toBe("flow-ran");
    await flows.setStatus(ORG, hand, "paused");
    expect(await go(hand, (await order()).id)).toBe("flow-state");
    expect(shipped).toEqual([]);
    expect((await flows.startable(ORG)).map((f) => [f.id, f.ships, f.writes])).toEqual([[ships, true, false]]);
  });

  it("looks at groups, the last call, what is left to pay, open problems and the time in Egypt", async () => {
    const check = (config: FlowNode["config"]) => flows.preview(ORG, { graph: { nodes: [node("t", "trigger", { type: "order_created" }), node("c", "check", config)], edges: [{ from: "t", exit: "next", to: "c" }] }, orderNumber: number }, at)
      .then((r) => r.steps[1]!.exit);
    const o = await order();
    const number = (await db.query("select order_number from orders where id = $1", [o.id])).rows[0].order_number as string;
    let at = new Date();
    const one = (field: string, op: string, value: string) => check({ match: "all", rules: [{ field, op, value }] });
    expect(await one("last_call", "ne", "busy")).toBe("no");
    await call(o.id, "no_answer");
    await call(o.id, "call_back", "whatsapp");
    expect(await one("last_call", "eq", "no_answer")).toBe("yes");
    await db.query("update payments set collected_minor = 10000 where order_id = $1", [o.id]);
    expect([await one("amount_due", "eq", "250"), await one("collected", "eq", "no")]).toEqual(["yes", "yes"]);
    await db.query("update payments set collected_minor = 35000 where order_id = $1", [o.id]);
    expect([await one("amount_due", "eq", "0"), await one("collected", "eq", "yes")]).toEqual(["yes", "yes"]);
    await exceptions.create(ORG, o.id, "INVALID_PHONE", new Date());
    expect(await one("open_problems", "eq", "1")).toBe("yes");
    await db.query("update orders set created_at = now() - interval '26 hours' where id = $1", [o.id]);
    await inState(o.id, "validated", 90);
    expect([await one("order_age_hours", "gte", "26"), await one("state_age_hours", "lt", "2"), await one("state_age_hours", "gte", "1.5")]).toEqual(["yes", "yes", "yes"]);
    // 22:30 UTC on a Friday: Saturday 00:30 in winter, 01:30 in summer.
    at = new Date("2026-01-09T22:30:00Z");
    expect([await one("weekday", "eq", "saturday"), await one("hour", "eq", "0")]).toEqual(["yes", "yes"]);
    at = new Date("2026-07-10T22:30:00Z");
    expect([await one("weekday", "eq", "saturday"), await one("hour", "eq", "1")]).toEqual(["yes", "yes"]);
    at = new Date();
    const group = (payment: string) => check({ match: "all", rules: [{ field: "total", op: "gte", value: "300" }], groups: [{ match: "any", rules: [{ field: "payment", op: "eq", value: payment }, { field: "total", op: "gt", value: "9000" }] }] });
    expect([await group("cod"), await group("prepaid")]).toEqual(["yes", "no"]);
    // Tags follow changes of the order, so they can't look at a clock.
    const tag = (await db.query("insert into tags (organization_id, name) values ($1, 'T') on conflict do nothing returning id", [ORG])).rows[0]?.id ?? (await db.query("select id from tags where organization_id = $1 limit 1", [ORG])).rows[0].id;
    await expect(tagRules.save(ORG, null, null, { name: "x", tagId: tag, match: "all", rules: [{ field: "hour", op: "gte", value: "3" }] })).rejects.toMatchObject({ code: "tag-rule-rules" });
  });

  /** A flow whose team message has no channel to go to: it fails for certain. */
  const failing = async (n: number) => {
    provider = () => new Response("{}", { status: 401 });
    const f = await live([node("m", "message", { text: "Hi" })], [["t", "next", "m"]]);
    const list: string[] = [];
    for (let i = 0; i < n; i++) { const o = await order(); await event(o.id); list.push(o.id); }
    await runner.runFor(ORG);
    await db.query("update flow_runs set tries = 9, resume_at = now() where flow_id = $1 and status = 'waiting'", [f]);
    await runner.runDue(ORG);
    provider = null;
    return { f, orders: list };
  };

  it("failed runs wait for a person until someone deals with them, and three in a row raise one alert", async () => {
    const watch = new AlertWatchService({ pool, settings });
    const { f, orders } = await failing(3);
    const row = async () => (await flows.list(ORG)).find((x) => x.id === f)!;
    expect(await row()).toMatchObject({ attention: 3, failing: true, runs: { failed: 3 } });
    expect((await watch.check(ORG)).raised).toContain("FLOWS_FAILING");
    expect((await watch.check(ORG)).raised).not.toContain("FLOWS_FAILING");
    const waiting = (await flows.runs(ORG, { view: "attention" })).runs;
    expect(waiting.map((r) => r.orderId).sort()).toEqual([...orders].sort());
    expect(await flows.handled(ORG, null, [waiting[0]!.id, waiting[0]!.id, randomUUID()])).toEqual({ handled: [waiting[0]!.id], left: 1 });
    expect((await flows.handled(ORG, null, [waiting[0]!.id])).handled).toEqual([]);
    expect(await row()).toMatchObject({ attention: 2, failing: false, runs: { failed: 3 } });
    expect((await watch.check(ORG)).closed).toContain("FLOWS_FAILING");
    // Another business can't reach it.
    expect((await flows.handled(OTHER, null, [waiting[1]!.id])).handled).toEqual([]);
    // Tried again and failed again: it waits for a person again.
    await flows.retry(ORG, waiting[0]!.id, {});
    await db.query("update flow_runs set node_id = 'gone' where id = $1", [waiting[0]!.id]);
    await runner.runDue(ORG);
    expect((await flows.run(ORG, waiting[0]!.id))).toMatchObject({ status: "failed", errorCode: "step_gone", handledAt: null });
    expect(await row()).toMatchObject({ attention: 3 });
  });

  it("an unclear result can't be waved through with the others", async () => {
    provider = () => { throw new Error("socket hang up"); };
    await live([node("m", "message", { text: "Hi" })], [["t", "next", "m"]]);
    const o = await order();
    await event(o.id);
    await runner.runFor(ORG);
    const run = (await runOf(o.id))!;
    expect([run.status, run.errorCode]).toEqual(["failed", "no_answer"]);
    expect(await flows.handled(ORG, null, [run.id])).toEqual({ handled: [], left: 1 });
    await flows.settle(ORG, run.id, "closed");
    expect((await flows.runs(ORG, { view: "attention" })).runs).toEqual([]);
    expect((await flows.run(ORG, run.id)).handledAt).not.toBeNull();
  });

  it("the log is found by order number, start, reason and day, and says how it went", async () => {
    const { orders } = await failing(1);
    await noteFlow({ type: "call_result", is: "busy" });
    const o = await order();
    await call(o.id, "busy");
    await runner.runFor(ORG);
    const number = (await db.query("select order_number from orders where id = $1", [o.id])).rows[0].order_number as string;
    const ids = async (filter: object) => (await flows.runs(ORG, filter)).runs.map((r) => r.orderId);
    expect(await ids({ q: `#${number}` })).toEqual([o.id]);
    expect(await ids({ q: "%" })).toEqual([]);
    expect(await ids({ trigger: "call_result" })).toEqual([o.id]);
    expect(await ids({ trigger: "nonsense" })).toHaveLength(2);
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(new Date());
    expect(await ids({ from: today, to: today })).toHaveLength(2);
    expect(await ids({ to: "2020-01-01" })).toEqual([]);
    expect(await ids({ from: "2026-13-45" })).toHaveLength(2);
    const [failed] = (await flows.runs(ORG, { view: "failed" })).runs;
    expect(await ids({ reason: failed!.errorCode! })).toEqual(orders);
    const run = (await flows.runs(ORG, { q: number })).runs[0]!;
    expect(run).toMatchObject({ trigger: "call_result", triggerIs: "busy", startedBy: null });
    expect(await flows.stats(ORG, 7)).toMatchObject({ started: 2, completed: 1, failed: 1, completedPercent: 50, active: 0, attention: 1, overdue: 0, reasons: [{ code: failed!.errorCode, runs: 1 }] });
    expect(await flows.stats(OTHER, 7)).toMatchObject({ started: 0, completedPercent: null, startSeconds: null, reasons: [] });
  });

  it("a page of the log follows the other without a gap or a double, whatever is filtered", async () => {
    const f = await noteFlow({ type: "manual" });
    const o = await order();
    await db.query("insert into flow_runs (organization_id, flow_id, version, order_id, source_id, node_id, status, started_at) select $1, $2, 1, $3, gen_random_uuid(), 'n', 'failed', now() - (n / 10) * interval '1 second' from generate_series(1, 120) n", [ORG, f, o.id]);
    const seen: string[] = [];
    let before: string | undefined;
    do {
      const page = await flows.runs(ORG, { view: "attention", trigger: "manual", ...(before ? { before } : {}) });
      seen.push(...page.runs.map((r) => r.id));
      before = page.next ?? undefined;
    } while (before);
    expect([seen.length, new Set(seen).size]).toEqual([120, 120]);
  });

  it("a run that began more than 35 days ago ends with a person, and does nothing more", async () => {
    await live([node("w", "wait", { minutes: 60 }), NOTE], [["t", "next", "w"], ["w", "next", "n"]]);
    const o = await order();
    await event(o.id);
    await runner.runFor(ORG);
    await db.query("update flow_runs set started_at = now() - interval '36 days', resume_at = now() where order_id = $1", [o.id]);
    await runner.runDue(ORG);
    expect(await runOf(o.id)).toMatchObject({ status: "failed", errorCode: "too_old" });
    expect(await notes(o.id)).toEqual([]);
  });

  it("a change wakes the flows at once, many changes only once, and none after the server began to stop", async () => {
    const own = new FlowRunner({ pool, messenger, words: flowWords, clock, ports });
    await noteFlow({ type: "order_status", is: "validated" });
    const o = await order();
    await event(o.id);
    for (let i = 0; i < 20; i++) own.wake(ORG);
    await vi.waitFor(async () => expect((await runOf(o.id))?.status).toBe("completed"), { timeout: 8_000, interval: 100 });
    expect(await notes(o.id)).toHaveLength(1);
    const next = await order();
    await event(next.id);
    own.wake(ORG);
    await own.close();
    await new Promise((r) => setTimeout(r, 50));
    own.wake(ORG);
    expect(await runOf(next.id)).toBeNull();
    // Nothing was lost: the usual pass finds it.
    expect(await started()).toBe(1);
  }, 20_000);

  it("two servers looking at the same moment start each new kind of event once", async () => {
    await longLive(await noteFlow({ type: "order_waiting", is: "validated", minutes: 60 }));
    await noteFlow({ type: "call_result" });
    const list = await Promise.all(Array.from({ length: 6 }, () => order()));
    for (const o of list) { await inState(o.id, "validated", 61); await call(o.id, "busy"); }
    await Promise.all([runner.runFor(ORG), runner.runFor(ORG), runner.runFor(ORG), runner.runFor(ORG)]);
    for (const o of list) expect(await notes(o.id)).toHaveLength(2);
  });

  it("news of a courier that carries an earlier time still counts as the last one", async () => {
    await longLive(await noteFlow({ type: "order_waiting", is: "shipped", minutes: 60 }));
    const o = await order({ status: "shipped" });
    await inState(o.id, "confirmed", 62);
    // Written after it, but it happened before.
    await inState(o.id, "shipped", 65);
    expect(await started()).toBe(1);
  });

  it("a wait longer than the usual age of an order still reaches the customer", async () => {
    await longLive(await live([node("m", "message", { text: "Still on hold" })], [["t", "next", "m"]], { type: "order_waiting", is: "on_hold", minutes: 15 * 1440 }));
    const [o, ancient] = [await order({ status: "on_hold" }), await order({ status: "on_hold" })];
    await db.query("update orders set created_at = now() - interval '16 days' where id = $1", [o.id]);
    await db.query("update orders set created_at = now() - interval '40 days' where id = $1", [ancient.id]);
    for (const x of [o, ancient]) await inState(x.id, "on_hold", 15 * 1440 + 5);
    await runner.runFor(ORG);
    expect(sent).toHaveLength(1);
    expect(await runOf(ancient.id)).toBeNull();
  });

  it("a flow that moves the order itself still tells the customer; somebody else's change stops it", async () => {
    await db.query("delete from orders where organization_id = $1", [ORG]);
    await longLive(await live([node("s", "set_status", { to: "on_hold" }), node("m", "message", { text: "We are holding it" })], [["t", "next", "s"], ["s", "updated", "m"]], { type: "order_waiting", is: "validated", minutes: 60 }));
    const o = await order();
    await inState(o.id, "validated", 61);
    await runner.runFor(ORG);
    expect(path(await runOf(o.id))).toBe("t:next s:updated m:sent");
    expect(sent).toHaveLength(1);
    const other = await order();
    await inState(other.id, "validated", 61);
    now = () => tomorrow("01");
    await db.query("update flow_versions set graph = graph - 'anyHour' where organization_id = $1", [ORG]);
    await runner.runFor(ORG);
    expect((await runOf(other.id))?.waitingFor).toBe("hours");
    await db.query("update orders set status = 'confirmed' where id = $1", [other.id]);
    now = () => tomorrow("10");
    await due(other.id);
    await runner.runDue(ORG);
    expect((await runOf(other.id))?.errorCode).toBe("order_moved");
    expect(sent).toHaveLength(1);
  });

  it("an answer counts however long ago the run began, and a person may try an old run again", async () => {
    await live([node("a", "ask", { question: "choices", text: "Shall we?", minutes: 60, choices: [{ id: "c1", title: "Yes", means: "confirm" }, { id: "c2", title: "No", means: "nothing" }] }), node("c", "assign")], [["t", "next", "a"], ["a", "no_response", "c"], ["a", "failed", "c"]]);
    const o = await order();
    await event(o.id);
    await runner.runFor(ORG);
    await db.query("update flow_runs set started_at = now() - interval '36 days', resume_at = now(), answer = $2 where order_id = $1", [o.id, JSON.stringify({ value: "c2", messageId: "wamid.x" })]);
    await runner.runDue(ORG);
    expect(await runOf(o.id)).toMatchObject({ status: "completed" });

    await flowsOff();
    await live([node("w", "wait", { minutes: 60 }), NOTE], [["t", "next", "w"], ["w", "next", "n"]]);
    const old = await order();
    await event(old.id);
    await runner.runFor(ORG);
    await db.query("update flow_runs set started_at = now() - interval '36 days', resume_at = now() where order_id = $1", [old.id]);
    await runner.runDue(ORG);
    const run = (await runOf(old.id))!;
    expect(run.errorCode).toBe("too_old");
    await flows.retry(ORG, run.id, {});
    await runner.runDue(ORG);
    expect((await runOf(old.id))?.errorCode).not.toBe("too_old");
  });

  it("a run cut off in the middle is reported also when the first try to report it fails", async () => {
    await noteFlow({ type: "order_status", is: "validated" });
    const o = await order();
    await event(o.id);
    await runner.runFor(ORG);
    await db.query("update flow_runs set status = 'running', finished_at = null, claimed_at = now() - interval '1 day' where order_id = $1", [o.id]);
    const once = vi.spyOn(ports, "problem").mockRejectedValueOnce(new Error("the database is away"));
    await expect(runner.runFor(ORG)).rejects.toThrow("away");
    expect(await problems(o.id)).toEqual([]);
    await Promise.all([runner.runFor(ORG), runner.runFor(ORG)]);
    await runner.runFor(ORG);
    expect((await problems(o.id)).map((p) => p.reason_code)).toEqual(["FLOW_UNCLEAR"]);
    once.mockRestore();
  });

  it("the customer's answer reaches a person when the run is cut off a second time at the same step", async () => {
    await live([node("a", "ask", { question: "choices", text: "Shall we?", minutes: 60, choices: [{ id: "c1", title: "Yes", means: "confirm" }, { id: "c2", title: "No", means: "nothing" }] }), node("c", "assign")], [["t", "next", "a"], ["a", "no_response", "c"], ["a", "failed", "c"]]);
    const o = await order();
    await event(o.id);
    await runner.runFor(ORG);
    const run = (await runOf(o.id))!;
    // Unclear once, something typed that nobody could read, then the button (which closed the first problem), and cut off while acting on it.
    await ports.problem(ORG, o.id, "FLOW_UNCLEAR", { runId: run.id, nodeId: "a" }, 4, null);
    await ports.problem(ORG, o.id, "FLOW_CUSTOMER_ANSWER", { runId: run.id, nodeId: "a", messageId: "wamid.typed" }, 4, null);
    await db.query("update exceptions set status = 'resolved' where order_id = $1", [o.id]);
    await db.query("update flow_runs set status = 'running', claimed_at = now() - interval '1 day', answer = $2 where id = $1", [run.id, JSON.stringify({ value: "c1", messageId: `wamid.${randomUUID()}` })]);
    const words = vi.spyOn(ports, "customerWrote").mockRejectedValueOnce(new Error("away"));
    await expect(runner.runFor(ORG)).rejects.toThrow("away");
    words.mockRestore();
    for (let i = 0; i < 3; i++) await runner.runFor(ORG);
    const all = await problems(o.id);
    expect(all.map((p) => p.reason_code)).toEqual(["FLOW_UNCLEAR", "FLOW_CUSTOMER_ANSWER", "FLOW_CUSTOMER_ANSWER"]);
    // In words, not by the number of the button.
    expect(all[2]!.metadata.note).toBe("Yes");
    expect((await notes(o.id)).map((x) => x.note)).toEqual([expect.stringContaining('Customer wrote "Yes"')]);
  });

  it("two servers that find the same runs cut off report each once", async () => {
    await live([node("a", "ask", { question: "choices", text: "Shall we?", minutes: 60, choices: [{ id: "c1", title: "Yes", means: "confirm" }, { id: "c2", title: "No", means: "nothing" }] }), node("c", "assign")], [["t", "next", "a"], ["a", "no_response", "c"], ["a", "failed", "c"]]);
    const list = await Promise.all(Array.from({ length: 12 }, () => order()));
    for (const o of list) await event(o.id);
    await runner.runFor(ORG);
    await db.query("update flow_runs set status = 'running', claimed_at = now() - interval '1 day', answer = jsonb_build_object('value', 'c1', 'messageId', 'wamid.' || id) where organization_id = $1", [ORG]);
    const servers = Array.from({ length: 3 }, () => new FlowRunner({ pool, messenger, words: flowWords, clock, ports }));
    await Promise.all(servers.map((s) => s.runFor(ORG)));
    for (const o of list) {
      expect((await problems(o.id)).map((p) => p.reason_code).sort()).toEqual(["FLOW_CUSTOMER_ANSWER", "FLOW_UNCLEAR"]);
      expect(await notes(o.id)).toHaveLength(1);
    }
  });

  it("work that waited its turn begins nothing once the server stops", async () => {
    await noteFlow({ type: "order_status", is: "validated" });
    const o = await order();
    await event(o.id);
    const own = new FlowRunner({ pool, messenger, words: flowWords, clock, ports });
    let go = () => undefined as void;
    const busy = (own as never as { inTurn(t: string, w: () => Promise<void>): Promise<void> }).inTurn(ORG, () => new Promise<void>((r) => { go = r; }));
    const waiting = own.runFor(ORG);
    const closed = own.close();
    await new Promise((r) => setTimeout(r, 20));
    go();
    await Promise.all([busy, closed]);
    expect(await waiting).toEqual({ started: 0, handled: 0 });
    expect(await runOf(o.id)).toBeNull();
    expect(await started()).toBe(1);
  });

  it("a button from weeks ago confirms nothing by itself, and a person who settles an old run lets it go on", async () => {
    await live([node("a", "ask", { question: "choices", text: "Shall we?", minutes: 60, choices: [{ id: "c1", title: "Yes", means: "confirm" }, { id: "c2", title: "No", means: "nothing" }] }), node("c", "assign")], [["t", "next", "a"], ["a", "no_response", "c"], ["a", "failed", "c"]]);
    const o = await order();
    await event(o.id);
    await runner.runFor(ORG);
    const run = (await runOf(o.id))!;
    await db.query("update flow_runs set status = 'failed', waiting_for = null, error_code = 'no_answer', started_at = now() - interval '40 days', finished_at = now() - interval '40 days' where id = $1", [run.id]);
    await db.query("update flow_run_steps set started_at = now() - interval '40 days' where run_id = $1", [run.id]);
    await runner.reply(ORG, { from: o.phone, text: "Yes", messageId: `wamid.${randomUUID()}`, choiceId: `flow:${run.id}:a:c1` });
    await runner.runDue(ORG);
    expect((await db.query("select status from orders where id = $1", [o.id])).rows[0].status).toBe("validated");
    expect((await problems(o.id)).map((p) => p.reason_code)).toContain("FLOW_CUSTOMER_ANSWER");

    await flowsOff();
    await live([node("m", "message", { text: "Hello" }), NOTE], [["t", "next", "m"], ["m", "sent", "n"]]);
    const old = await order();
    await event(old.id);
    provider = () => { throw new Error("socket hang up"); };
    await runner.runFor(ORG);
    provider = null;
    await db.query("update flow_runs set started_at = now() - interval '36 days' where order_id = $1", [old.id]);
    await flows.settle(ORG, (await runOf(old.id))!.id, "arrived");
    await runner.runDue(ORG);
    expect(await runOf(old.id)).toMatchObject({ status: "completed" });
  });

  it("the same step writes its note once, also when a person does it again", async () => {
    const o = await order();
    for (let i = 0; i < 2; i++) await ports.note(ORG, o.id, "Flow: hello", "run n");
    await ports.note(ORG, o.id, "Flow: hello", "run other");
    expect(await notes(o.id)).toHaveLength(2);
  });

  it("a provider that gives no answers is left alone after three, however often the flows are woken", async () => {
    await live([node("m", "message", { text: "Hello" })], [["t", "next", "m"]]);
    for (let i = 0; i < 9; i++) await event((await order()).id);
    let [now2, most] = [0, 0];
    const slow = new FlowRunner({ pool, words: flowWords, clock, ports, messenger: new OrgMessenger(connections, async () => {
      most = Math.max(most, ++now2);
      sent.push({ url: "", body: {} });
      await new Promise((r) => setTimeout(r, 2_500));
      now2--;
      throw new Error("socket hang up");
    }, new MessageLog(pool), new MarketingGate(pool)) });
    const wakes = setInterval(() => slow.wake(ORG), 200);
    await new Promise((r) => setTimeout(r, 17_000));
    clearInterval(wakes);
    await slow.close();
    expect([sent.length, most]).toEqual([3, 1]);
  }, 40_000);

  it("many businesses woken at once are looked at a few at a time", async () => {
    let [busy, most, done] = [0, 0, 0];
    const own = new FlowRunner({ pool, messenger, words: flowWords, clock, ports });
    vi.spyOn(own as never, "server").mockImplementation((async () => { most = Math.max(most, ++busy); await new Promise((r) => setTimeout(r, 60)); busy--; done++; return { rowCount: 0 }; }) as never);
    for (let i = 0; i < 10; i++) own.wake(randomUUID());
    await vi.waitFor(() => expect(done).toBe(10), { timeout: 6_000 });
    expect(most).toBe(3);
    await own.close();
  }, 10_000);

  it("the same order in capitals is the same order, and one request can't start two orders", async () => {
    const f = await noteFlow({ type: "manual", oncePerOrder: false });
    const [a, b] = [await order(), await order()];
    const up = await Promise.allSettled([a.id, a.id.toUpperCase()].map((orderId, i) => flows.start(ORG, null, i ? f.toUpperCase() : f, { orderId, requestId: randomUUID() }, ALL)));
    expect(up.map((x) => x.status).sort()).toEqual(["fulfilled", "rejected"]);
    await runner.runDue(ORG);
    const requestId = randomUUID();
    const two = await Promise.allSettled([a, b].map((o) => flows.start(ORG, null, f, { orderId: o.id, requestId }, ALL)));
    expect(two.filter((x) => x.status === "rejected").map((x) => (x as PromiseRejectedResult).reason.code)).toEqual(["flow-request"]);
  });

  it("moving a customer to another caller by hand needs the right to do so", async () => {
    const f = await live([node("a", "assign")], [["t", "next", "a"]], { type: "manual" });
    const o = await order();
    await expect(flows.start(ORG, null, f, { orderId: o.id, requestId: randomUUID() }, { ship: true, assign: false })).rejects.toMatchObject({ code: "forbidden" });
    expect(await runOf(o.id)).toBeNull();
    expect(await flows.startable(ORG)).toMatchObject([{ id: f, assigns: true, once: true, texts: [] }]);
  });

  it("odd words in the address of the page break nothing", async () => {
    await noteFlow({ type: "order_created" });
    for (const f of [{ before: ["a", "b"] }, { before: "2026-01-01|x" }, { before: `0000-01-01T00:00:00Z|${randomUUID()}` }, { before: `2026-02-31T00:00:00Z|${randomUUID()}` }, { q: "a\0b" }, { q: ["1"] }, { reason: "a\0" }, { reason: ["x"] }, { from: "0000-01-01" }, { from: ["2026-01-01"] }, { trigger: ["a"] }, { view: ["failed"] }, { flowId: ["a"] }, { orderId: ["a"] }]) {
      const code = await flows.runs(ORG, f as never).then(() => "ok", (e) => e.statusCode ?? e.status ?? String(e));
      expect([JSON.stringify(f), code === "ok" || code === 404]).toEqual([JSON.stringify(f), true]);
    }
  });

  it("the ready-made flows do what they say", async () => {
    const use = async (key: TemplateKey) => {
      await flowsOff();
      const f = await flows.create(ORG, null, { name: key, graph: { ...templateFlow(key, "en"), anyHour: true } });
      await flows.publish(ORG, null, f.id);
      await longLive(f.id);
      sent.length = 0;
      return f.id;
    };
    // The first call without an answer: nothing yet. The second: one message. The third: no more.
    await use("no_answer");
    const o = await order();
    for (const wanted of [0, 1, 1]) {
      await db.query("update cod_tasks set attempts = attempts + 1 where order_id = $1", [o.id]);
      await call(o.id, "no_answer");
      await runner.runFor(ORG);
      expect(sent).toHaveLength(wanted); }

    await use("stuck");
    const [stuck, arrived] = [await order({ status: "shipped" }), await order({ status: "shipped" })];
    for (const x of [stuck, arrived]) await event(x.id, "shipped");
    await runner.runFor(ORG);
    await db.query("update orders set status = 'out_for_delivery' where id = $1", [stuck.id]);
    await db.query("update orders set status = 'delivered' where id = $1", [arrived.id]);
    for (const x of [stuck, arrived]) await due(x.id);
    await runner.runDue(ORG);
    expect([(await problems(stuck.id)).length, (await problems(arrived.id)).length]).toEqual([1, 0]);

    await use("waiting");
    const waits = await order();
    await inState(waits.id, "validated", 1441);
    await runner.runFor(ORG);
    expect([(await problems(waits.id)).map((p) => p.reason_code), sent.length]).toEqual([["FLOW_ISSUE"], 1]);

    const hand = await use("by_hand");
    const late = await order({ status: "shipped" });
    await flows.start(ORG, null, hand, { orderId: late.id, requestId: randomUUID() }, ALL);
    await runner.runDue(ORG);
    expect([sent.length, (await notes(late.id)).length]).toEqual([1, 1]);
  });
});
