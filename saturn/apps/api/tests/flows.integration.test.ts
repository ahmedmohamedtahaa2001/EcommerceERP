import { randomBytes, randomUUID } from "node:crypto";

import type { FlowEdge, FlowGraph, FlowNode, TriggerConfig } from "@saturn/contracts";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { ApprovalService } from "../src/contexts/automation/approvals/service";
import { OfferService } from "../src/contexts/automation/flows/offers";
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
import { bindUser, openRequestScope } from "../src/infrastructure/supabase/request-context";
import { addTestMember, removeTestMembers } from "./helpers/act-as";

/** Flows from the event to the order, with an invented provider and courier. Nothing leaves this computer. */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-0000000f1001";
const OTHER = "00000000-0000-4000-8000-0000000f1002";

/** As the API runs a signed-in person's request. */
const asUser = <T>(userId: string, work: () => Promise<T>) =>
  new Promise<T>((resolve, reject) => openRequestScope(() => { bindUser(userId); work().then(resolve, reject); }));

describe.skipIf(!runDbTests)("automation flows", () => {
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
  const offers = new OfferService(pool);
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
  async function live(steps: FlowNode[], edges: [string, string, string][], trigger: TriggerConfig = { type: "order_status", is: "validated" }, anyHour = true) {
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
  const statusOf = async (id: string) => (await db.query("select status from orders where id = $1", [id])).rows[0].status as string;
  const problems = async (id: string) => (await db.query("select reason_code, metadata from exceptions where order_id = $1 order by created_at", [id])).rows as { reason_code: string; metadata: Record<string, string> }[];
  const due = (orderId: string) => db.query("update flow_runs set resume_at = now() where order_id = $1", [orderId]);
  const buttons = () => (sent.at(-1)!.body.interactive.action.buttons as { reply: { id: string; title: string } }[]).map((b) => b.reply);
  const tap = (from: string, choiceId: string, messageId = `in.${randomUUID()}`) => runner.reply(ORG, { from, text: "x", messageId, choiceId });

  const CONFIRM = node("q", "ask", {
    text: "طلبك {order} بـ {amount}، نأكد؟", question: "choices", minutes: 60,
    choices: [{ id: "c1", title: "تأكيد", means: "confirm" }, { id: "c2", title: "إلغاء", means: "cancel" }, { id: "c3", title: "كلموني", means: "nothing" }],
  });

  beforeAll(async () => {
    await db.connect();
    await db.query("delete from organizations where id = any($1)", [[ORG, OTHER]]);
    await db.query("insert into organizations (id, slug, name) values ($1, 'fl-test', 'FL'), ($2, 'fl-other', 'FO')", [ORG, OTHER]);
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

  it("a draft does nothing; a published flow takes only what happens from then on, once per event", async () => {
    const before = await order();
    await event(before.id);
    const f = await live([node("m", "message", { text: "Hi {first_name}, order {order}: {amount}" })], [["t", "next", "m"]]);
    const o = await order();
    await event(o.id);
    await event(o.id, "validated", '{"implied": true}');
    expect(await runner.runFor(ORG)).toEqual({ started: 1, handled: 1 });
    expect(await runner.runFor(ORG)).toEqual({ started: 0, handled: 0 });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body.text.body).toMatch(/^Hi Mona, order FL-.+: 350\.00 EGP$/);
    expect(await runOf(before.id)).toBeNull();
    expect(path(await runOf(o.id))).toBe("t:next m:sent");
    expect((await flows.get(ORG, f)).runs).toMatchObject({ total: 1, completed: 1 });
    // The order comes there again: once per order is the default.
    await event(o.id);
    expect((await runner.runFor(ORG)).started).toBe(0);
  });

  it("two servers at once send one message", async () => {
    await live([node("m", "message", { text: "Hello" })], [["t", "next", "m"]]);
    for (let i = 0; i < 5; i++) await event((await order()).id);
    await Promise.all([runner.runFor(ORG), runner.runFor(ORG), runner.runFor(ORG)]);
    expect(sent).toHaveLength(5);
  });

  it("the customer's tap confirms their order, and the usual confirmation message keeps quiet", async () => {
    await live([CONFIRM, node("w", "wait", { minutes: 5 }), node("m", "message", { text: "شكراً" })], [["t", "next", "w"], ["w", "next", "q"], ["q", "c1", "m"]]);
    const o = await order();
    await event(o.id);
    await runner.runFor(ORG);
    expect((await runOf(o.id))?.waitingFor).toBe("time");
    const usual = () => confirmations.runFollowUps({ firstDelayMinutes: -1 });
    const other = await order();
    await usual();
    const written = sent.map((x) => x.body.to);
    expect([written.includes(other.phone), written.includes(o.phone)]).toEqual([true, false]);
    await due(o.id);
    await runner.runDue(ORG);
    expect(buttons().map((b) => b.title)).toEqual(["تأكيد", "إلغاء", "كلموني"]);
    // Another phone can't answer for them.
    expect(await tap("+201099999999", buttons()[0]!.id)).toEqual({ orderId: null });
    await runner.runDue(ORG);
    expect(await statusOf(o.id)).toBe("validated");
    expect(await tap(o.phone, buttons()[0]!.id, "in.1")).toEqual({ orderId: o.id });
    await runner.runDue(ORG);
    expect(await statusOf(o.id)).toBe("confirmed");
    expect(path(await runOf(o.id))).toBe("t:next w:next q:c1 m:sent");
    const { rows: [e] } = await db.query("select source from order_events where order_id = $1 and to_status = 'confirmed'", [o.id]);
    expect(e.source).toBe("customer");
  });

  it("a cancellation is the customer's own; with money or a parcel in the way, a person decides and nobody says 'cancelled'", async () => {
    await live([CONFIRM, node("m", "message", { text: "اتلغى" })], [["t", "next", "q"], ["q", "c2", "m"]]);
    const plain = await order();
    await event(plain.id);
    await runner.runFor(ORG);
    await tap(plain.phone, buttons()[1]!.id);
    await runner.runDue(ORG);
    expect(await statusOf(plain.id)).toBe("cancelled");
    expect((await db.query("select cancel_reason from orders where id = $1", [plain.id])).rows[0].cancel_reason).toBe("customer_reply");
    expect(path(await runOf(plain.id))).toBe("t:next q:c2 m:sent");

    const paid = await order({ method: "card" });
    await event(paid.id);
    await runner.runFor(ORG);
    const messages = sent.length;
    await tap(paid.phone, buttons()[1]!.id);
    await runner.runDue(ORG);
    expect(await statusOf(paid.id)).toBe("validated");
    expect(sent).toHaveLength(messages);
    expect(path(await runOf(paid.id))).toBe("t:next q:not_updated");
    expect((await problems(paid.id)).map((p) => p.reason_code)).toEqual(["FLOW_CUSTOMER_ANSWER"]);
  });

  it("under the new access rules the customer's word goes through the cancellation service", async () => {
    await db.query("update organizations set access_policy = 'approved' where id = $1", [ORG]);
    await live([CONFIRM], [["t", "next", "q"]]);
    const o = await order();
    await event(o.id);
    await runner.runFor(ORG);
    await tap(o.phone, buttons()[1]!.id);
    await runner.runDue(ORG);
    expect(await statusOf(o.id)).toBe("cancelled");
    expect((await db.query("select status, source from order_cancellations where order_id = $1", [o.id])).rows).toEqual([{ status: "done", source: "message" }]);
  });

  it("the business's own cancel step never cancels: it asks a person", async () => {
    await live([node("s", "set_status", { to: "cancelled" }), node("h", "set_status", { to: "on_hold" })], [["t", "next", "s"], ["s", "not_updated", "h"]]);
    const o = await order();
    await event(o.id);
    await runner.runFor(ORG);
    expect(await statusOf(o.id)).toBe("on_hold");
    expect((await problems(o.id)).map((p) => p.reason_code)).toEqual(["FLOW_CANCEL_ASKED"]);
    expect(path(await runOf(o.id))).toBe("t:next s:not_updated h:updated");
  });

  it("no answer in time goes its own way, and a person calls; a late 'confirm' still counts", async () => {
    const caller = await addTestMember(db, ORG, "owner");
    await live([CONFIRM, node("a", "assign", {})], [["t", "next", "q"], ["q", "no_response", "a"]]);
    const o = await order();
    await event(o.id);
    await runner.runFor(ORG);
    const yes = buttons()[0]!.id;
    await due(o.id);
    await runner.runDue(ORG);
    expect(path(await runOf(o.id))).toBe("t:next q:no_response a:assigned");
    expect((await db.query("select status, assigned_to from cod_tasks where order_id = $1", [o.id])).rows[0]).toEqual({ status: "needs_agent", assigned_to: caller });
    await tap(o.phone, yes);
    expect(await statusOf(o.id)).toBe("confirmed");
  });

  it("typed words count only when it is clear what they answer", async () => {
    await live([CONFIRM], [["t", "next", "q"]]);
    const o = await order();
    await event(o.id);
    await runner.runFor(ORG);
    const say = (from: string, text: string, answersTo?: string) => runner.reply(ORG, { from, text, messageId: `in.${randomUUID()}`, ...(answersTo ? { answersTo } : {}) });
    // Not an answer: a person reads it, and nobody else takes it for one.
    expect(await say(o.phone, "what is this?")).toEqual({ orderId: o.id });
    expect((await problems(o.id)).map((p) => [p.reason_code, p.metadata.note])).toEqual([["FLOW_CUSTOMER_ANSWER", "what is this?"]]);
    expect(await say("+201055555555", "تأكيد")).toBeNull();
    // The same customer has a second order with the usual question open.
    const second = await order({ phone: o.phone });
    await db.query("update cod_tasks set sends = 1 where order_id = $1", [second.id]);
    expect(await say(o.phone, "1")).not.toBeNull();
    expect([await statusOf(o.id), await statusOf(second.id)]).toEqual(["validated", "validated"]);
    const asked = (await db.query("select asked_message_id as id from flow_runs where order_id = $1", [o.id])).rows[0].id;
    expect(await say(o.phone, "1", asked)).toEqual({ orderId: o.id });
    await runner.runDue(ORG);
    expect([await statusOf(o.id), await statusOf(second.id)]).toEqual(["confirmed", "validated"]);
  });

  it("words written before an automation asked, or after a colleague wrote, are no answer to it", async () => {
    await live([CONFIRM], [["t", "next", "q"]]);
    const o = await order();
    await event(o.id);
    await runner.runFor(ORG);
    const say = (more: object) => runner.reply(ORG, { from: o.phone, text: "1", messageId: `in.${randomUUID()}`, ...more });
    expect(await say({ writtenAt: new Date(Date.now() - 3_600_000) })).toBeNull();
    expect(await say({ personWroteAt: new Date(Date.now() + 1_000) })).toEqual({ orderId: o.id });
    await runner.runDue(ORG);
    expect(await statusOf(o.id)).toBe("validated");
    expect((await problems(o.id)).map((p) => p.reason_code)).toEqual(["FLOW_CUSTOMER_ANSWER"]);
    await say({ writtenAt: new Date() });
    await runner.runDue(ORG);
    expect(await statusOf(o.id)).toBe("confirmed");
  });

  it("asks for the address and gives the words to a person; the order is not changed", async () => {
    await live([node("c", "check_address"), node("q", "ask", { text: "ابعتلنا العنوان بالتفصيل", question: "address", minutes: 60 })], [["t", "next", "c"], ["c", "incomplete", "q"]]);
    const [good, bad] = [await order(), await order({ line1: "x" })];
    await event(good.id);
    await event(bad.id);
    await runner.runFor(ORG);
    expect(path(await runOf(good.id))).toBe("t:next c:complete");
    expect(sent).toHaveLength(1);
    const words = "12 شارع التسعين، التجمع الخامس، الدور 3";
    expect(await runner.reply(ORG, { from: bad.phone, text: words, messageId: "in.addr" })).toEqual({ orderId: bad.id });
    await runner.runDue(ORG);
    expect(await problems(bad.id)).toMatchObject([{ reason_code: "FLOW_ADDRESS_ANSWER", metadata: { note: words } }]);
  });

  it("an accepted offer becomes work for a person, at the price that was offered", async () => {
    const variant = (await db.query("select id, product_id from variants where organization_id = $1 and sku = 'SOCKS'", [ORG])).rows[0];
    const shirt = (await db.query("select product_id from variants where organization_id = $1 and sku = 'SHIRT'", [ORG])).rows[0].product_id;
    for (const priceMinor of [0, 20001]) await expect(offers.save(ORG, null, null, { name: "Slip", variantId: variant.id, priceMinor, message: "x" })).rejects.toMatchObject({ code: "offer-price" });
    // One that became dearer than its product can always be switched off.
    const slip = await offers.save(ORG, null, null, { name: "Slip", variantId: variant.id, priceMinor: 20001, message: "x", active: false });
    expect(slip.offer.active).toBe(false);
    const { offer } = await offers.save(ORG, null, null, { name: "Socks", triggerProductId: shirt, variantId: variant.id, priceMinor: 9900, message: "Add {product} for {price}?" });
    await live([node("u", "upsell", { offerId: offer.id, minutes: 60 })], [["t", "next", "u"]]);
    const [fits, not] = [await order({ sku: "SHIRT" }), await order({ sku: "SOCKS" })];
    await event(fits.id);
    await event(not.id);
    await runner.runFor(ORG);
    expect(path(await runOf(not.id))).toBe("t:next u:not_eligible");
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body.interactive.body.text).toContain("99");
    await tap(fits.phone, buttons()[0]!.id);
    await runner.runDue(ORG);
    expect(path(await runOf(fits.id))).toBe("t:next u:accepted");
    expect(await problems(fits.id)).toMatchObject([{ reason_code: "FLOW_OFFER_ACCEPTED", metadata: { sku: "SOCKS" } }]);
    expect((await db.query("select count(*)::int as n from order_lines where order_id = $1", [fits.id])).rows[0].n).toBe(1);
    expect((await offers.list(ORG))[0]!.answers).toMatchObject({ sent: 1, accepted: 1 });
  });

  it("tries again after an outage, stops at a refusal, and never repeats what may have arrived", async () => {
    await live([node("m", "message", { text: "Hello" }), node("i", "issue", { title: "Call them", hours: 4 })], [["t", "next", "m"], ["m", "failed", "i"]]);
    const o = await order();
    await event(o.id);
    provider = () => new Response(JSON.stringify({ error: { code: 130429, message: "slow down" } }), { status: 429 });
    await runner.runFor(ORG);
    expect(await runOf(o.id)).toMatchObject({ status: "waiting", waitingFor: "retry" });
    provider = null;
    await due(o.id);
    await runner.runDue(ORG);
    expect(path(await runOf(o.id))).toBe("t:next m:sent");

    const refused = await order();
    await event(refused.id);
    provider = () => new Response(JSON.stringify({ error: { code: 131026, message: "undeliverable" } }), { status: 400 });
    await runner.runFor(ORG);
    expect(path(await runOf(refused.id))).toBe("t:next m:failed i:next");

    const unclear = await order();
    await event(unclear.id);
    provider = () => { throw new Error("socket hang up"); };
    await runner.runFor(ORG);
    const run = (await runOf(unclear.id))!;
    // Not by the "failed" way: the customer may have the message.
    expect([run.status, run.errorCode, path(run)]).toEqual(["failed", "no_answer", "t:next m:failed"]);
    expect(await problems(unclear.id)).toMatchObject([{ reason_code: "FLOW_UNCLEAR", metadata: { code: "no_answer" } }]);
    provider = null;
    await expect(flows.retry(ORG, run.id, {})).rejects.toMatchObject({ code: "flow-may-repeat" });
    await flows.retry(ORG, run.id, { mayRepeat: true });
    await runner.runDue(ORG);
    expect(await runOf(unclear.id)).toMatchObject({ status: "completed", attempt: 2 });
  });

  it("a server that stopped in the middle leaves the run for a person", async () => {
    await live([node("m", "message", { text: "Hello" })], [["t", "next", "m"]]);
    const o = await order();
    await event(o.id);
    await runner.runFor(ORG);
    await db.query("update flow_runs set status = 'running', finished_at = null, claimed_at = now() - interval '11 minutes' where order_id = $1", [o.id]);
    sent.length = 0;
    await runner.runFor(ORG);
    expect(await runOf(o.id)).toMatchObject({ status: "failed", errorCode: "cut_off" });
    expect(sent).toHaveLength(0);
  });

  it("nobody is written to at night, and an order cancelled meanwhile ends the run", async () => {
    now = () => new Date("2027-01-05T01:00:00Z");
    await live([node("m", "message", { text: "Hello" })], [["t", "next", "m"]], undefined, false);
    const o = await order();
    await event(o.id);
    await runner.runFor(ORG);
    expect(await runOf(o.id)).toMatchObject({ status: "waiting", waitingFor: "hours", resumeAt: new Date("2027-01-05T08:00:00Z") });
    await db.query("update orders set status = 'cancelled' where id = $1", [o.id]);
    await due(o.id);
    await runner.runDue(ORG);
    expect(await runOf(o.id)).toMatchObject({ status: "cancelled", errorCode: "order_cancelled" });
    expect(sent).toHaveLength(0);
  });

  it("no connected channel is a clear failure, never a pretended message", async () => {
    await live([node("m", "message", { text: "Hello", channel: "sms" })], [["t", "next", "m"]]);
    const o = await order();
    await event(o.id);
    await runner.runFor(ORG);
    expect(await runOf(o.id)).toMatchObject({ status: "failed", errorCode: "no_channel" });
    expect(sent).toHaveLength(0);
  });

  it("starts from a parcel's news and from a customer given back by a caller, and makes a parcel through the courier's own checks", async () => {
    await live([node("p", "issue", { title: "Refused?", hours: 4 })], [["t", "next", "p"]], { type: "shipment_status", is: "delivery_exception" });
    await live([node("s", "ship")], [["t", "next", "s"]], { type: "call_released" });
    const o = await order({ status: "out_for_delivery" });
    const s = (await db.query("insert into shipments (organization_id, order_id, sequence, carrier, status) values ($1, $2, 1, 'bosta', 'delivery_exception') returning id", [ORG, o.id])).rows[0].id;
    await db.query("insert into shipment_events (organization_id, shipment_id, carrier_status, status, occurred_at) values ($1, $2, '47', 'delivery_exception', now())", [ORG, s]);
    const given = await order();
    const caller = await addTestMember(db, ORG, "owner");
    await db.query("update cod_tasks set assigned_to = $2 where order_id = $1", [given.id, caller]);
    await db.query("update cod_tasks set assigned_to = null where order_id = $1", [given.id]);
    expect((await runner.runFor(ORG)).started).toBe(2);
    expect(await problems(o.id)).toMatchObject([{ reason_code: "FLOW_ISSUE", metadata: { title: "Refused?" } }]);
    expect(shipped).toEqual([given.id]);
  });

  it("saving never touches what runs; publishing does, and two people can't overwrite each other", async () => {
    const f = await live([node("m", "message", { text: "Old" })], [["t", "next", "m"]]);
    const v1 = await flows.get(ORG, f);
    const graph = structuredClone(v1.graph);
    graph.nodes[1]!.config.text = "New";
    await flows.save(ORG, null, f, { name: "Renamed", graph, from: 1 });
    await expect(flows.save(ORG, null, f, { name: "x", graph: v1.graph, from: 1 })).rejects.toMatchObject({ code: "flow-changed" });
    const send = async () => { const o = await order(); await event(o.id); await runner.runFor(ORG); return sent.at(-1)!.body.text.body; };
    expect(await send()).toBe("Old");
    await flows.publish(ORG, null, f);
    expect(await send()).toBe("New");
    expect((await flows.get(ORG, f, 1)).graph.nodes[1]!.config.text).toBe("Old");
    await flows.setStatus(ORG, f, "paused");
    const o = await order();
    await event(o.id);
    expect((await runner.runFor(ORG)).started).toBe(0);
    await flows.publish(ORG, null, f);
    // What happened during the pause is not caught up.
    expect((await runner.runFor(ORG)).started).toBe(0);
  });

  it("won't publish what points at something gone", async () => {
    const f = await flows.create(ORG, null, { name: "x", graph: { nodes: [node("t", "trigger", { type: "order_created" }), node("g", "tag", { add: [randomUUID()] })], edges: [{ from: "t", exit: "next", to: "g" }] } });
    await expect(flows.publish(ORG, null, f.id)).rejects.toMatchObject({ code: "flow-problems", problemParams: { steps: "g:tag_gone" } });
  });

  it("rights: a person reads and draws only in their own business, and never writes runs", async () => {
    await live([node("m", "message", { text: "Hello" })], [["t", "next", "m"]]);
    const o = await order();
    await event(o.id);
    await runner.runFor(ORG);
    const stranger = await addTestMember(db, OTHER, "owner");
    const agent = await addTestMember(db, ORG, "sales_agent");
    expect((await asUser(stranger, () => flows.list(ORG))).length).toBe(0);
    expect((await asUser(agent, () => flows.runs(ORG, {}))).runs.length).toBe(1);
    await expect(asUser(agent, () => flows.create(ORG, agent, { name: "x", graph: { nodes: [], edges: [] } }))).rejects.toMatchObject({ code: "42501" });
    await expect(asUser(agent, async () => { const c = await pool.connect(); try { await c.query("update flow_runs set status = 'pending'"); } finally { c.release(); } })).rejects.toMatchObject({ code: "42501" });
  });

  it("tag rules look only forward, and take off only what a rule put on", async () => {
    const tags = new OrderTagService(pool);
    const [big, vip] = [await tags.create(ORG, "Big", "info", null), await tags.create(ORG, "VIP", "info", null)];
    const old = await order();
    await db.query("update orders set updated_at = now() - interval '1 hour' where organization_id = $1", [ORG]);
    await db.query("update order_events set recorded_at = now() - interval '1 hour' where organization_id = $1", [ORG]);
    await db.query("update shipments set updated_at = now() - interval '1 hour' where organization_id = $1", [ORG]);
    const { rule } = await tagRules.save(ORG, null, null, { name: "Big ones", tagId: big.id, rules: [{ field: "total", op: "gte", value: "300" }], enabled: true });
    expect(await tagRules.tryOut(ORG, { rules: rule.rules })).toMatchObject({ matching: expect.any(Number) });
    const o = await order();
    await tags.apply(ORG, { orderIds: [o.id], add: [vip.id], remove: [] }, null);
    expect(await tagRules.runFor(ORG)).toBe(1);
    const names = async (id: string) => (await tags.forOrder(ORG, id)).map((t) => t.name);
    expect(await names(o.id)).toEqual(["Big", "VIP"]);
    expect(await names(old.id)).toEqual([]);
    await db.query("update orders set total_minor = 100, updated_at = now() where id = $1", [o.id]);
    expect(await tagRules.runFor(ORG)).toBe(1);
    expect(await names(o.id)).toEqual(["VIP"]);
    // Off, then on again: it starts from then.
    await tagRules.save(ORG, null, rule.id, { ...rule, enabled: false });
    await tagRules.runFor(ORG);
    expect((await db.query("select 1 from tag_rule_state where organization_id = $1", [ORG])).rowCount).toBe(0);
  });
});
