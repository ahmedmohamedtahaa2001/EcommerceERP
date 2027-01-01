import { randomBytes, randomUUID } from "node:crypto";

import type { FlowGraph, FlowNode } from "@saturn/contracts";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { ApprovalService } from "../src/contexts/automation/approvals/service";
import { FlowRunner } from "../src/contexts/automation/flows/runner";
import { eventsSql } from "../src/contexts/automation/flows/starts";
import { FlowService } from "../src/contexts/automation/flows/service";
import { FlowWhy } from "../src/contexts/automation/flows/why";
import { ReturnsService } from "../src/contexts/fulfillment/returns/service";
import { MarketingGate } from "../src/contexts/integration/connections/marketing-gate";
import { MessageLog } from "../src/contexts/integration/connections/message-log";
import { OrgMessenger } from "../src/contexts/integration/connections/messaging";
import { ConnectionService } from "../src/contexts/integration/connections/service";
import { SecretVault } from "../src/contexts/integration/connections/vault";
import { PgStockStore } from "../src/contexts/inventory/stock/pg-store";
import { StockService } from "../src/contexts/inventory/stock/service";
import { DlqService } from "../src/contexts/platform/dlq/service";
import { CallQueueService } from "../src/contexts/sales/confirmations/queue-service";
import { ConfirmationService } from "../src/contexts/sales/confirmations/service";
import { cancelGate, CancellationService } from "../src/contexts/sales/orders/cancellation-service";
import { OrderService } from "../src/contexts/sales/orders/service";
import { PgVariantStore } from "../src/contexts/catalog/catalog/pg-store";
import { ShopifyService } from "../src/contexts/integration/integrations/shopify/service";
import { OrderEditService } from "../src/contexts/sales/orders/edit-service";
import { OrderLifecycleService } from "../src/contexts/sales/orders/lifecycle-service";
import { PgExceptionStore } from "../src/contexts/sales/orders/pg-exception-store";
import { PgOrderEventStore } from "../src/contexts/sales/orders/pg-order-event-store";
import { PgOrderStore } from "../src/contexts/sales/orders/pg-store";
import { OrderTagService } from "../src/contexts/sales/orders/tag-service";
import { CodService } from "../src/contexts/sales/risk/service";
import { ThreadKeeper } from "../src/contexts/support/conversations/thread-keeper";
import { InboxService } from "../src/contexts/support/inbox/service";
import { SupportService } from "../src/contexts/support/support/service";
import { EVENT_DEAD_LETTER, EventLog } from "../src/infrastructure/events/event-log";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { currentTrace, runApart, runWithTrace, runWithUser } from "../src/infrastructure/supabase/request-context";
import { withOrg } from "../src/infrastructure/supabase/with-org";
import { flowPorts, flowWords, watchPorts } from "../src/operations/flow-ports";
import { addTestMember, removeTestMembers } from "./helpers/act-as";

/** From the change in a domain, over the one event log, to what an automation makes another domain do. Invented data; provider and courier are ours. */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const ORG = "00000000-0000-4000-8000-0000000e7001";
const OTHER = "00000000-0000-4000-8000-0000000e7002";

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("domain events and the automations that follow them", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const db = new Client({ connectionString: databaseUrl });
  const clock = { now: () => new Date() };
  const connections = new ConnectionService({ pool, vault: new SecretVault({ key: randomBytes(32).toString("base64") }) });
  const sent: string[] = [];
  const messenger = new OrgMessenger(connections, async (url) => { sent.push(url); return new Response(JSON.stringify({ messages: [{ id: `wamid.${randomUUID()}` }], ok: true })); }, new MessageLog(pool), new MarketingGate(pool));
  const exceptions = new PgExceptionStore(pool);
  const lifecycle = new OrderLifecycleService({ store: new PgOrderStore(pool), stock: { releaseForOrder: async () => 0, fulfillForOrder: async () => 0 } as never, cancelGate: cancelGate(pool) });
  const cancellations = new CancellationService({ pool, lifecycle, approvals: new ApprovalService(pool), shopifyNow: async () => null });
  const confirmations = new ConfirmationService({ releaseStock: async () => 0, pool, cod: new CodService({ pool, clock }), lifecycle, cancellations, exceptions, messenger, clock });
  const stockStore = new PgStockStore(pool);
  const returns = new ReturnsService({ pool, clock, stock: new StockService({ store: stockStore, transactions: stockStore, clock } as never) });
  const tickets = new InboxService({ pool, clock });
  const shipped: string[] = [];
  const ports = flowPorts({
    pool, confirmations, queue: new CallQueueService(pool), cancellations, lifecycle, exceptions, tickets, chats: new ThreadKeeper({ pool, clock, changed: () => undefined }), returns, tags: new OrderTagService(pool), notes: new PgOrderEventStore(pool), clock,
    bosta: { createDeliveries: async (_t, ids) => ids.map((orderId) => { shipped.push(orderId); return { orderId, ok: true, trackingNumber: "TRK1" }; }) },
  });
  const newRunner = () => new FlowRunner({ pool, messenger, words: flowWords, clock, ports });
  const runner = newRunner();
  const flows = new FlowService(pool, watchPorts(exceptions));
  const why = new FlowWhy(pool);
  const ALL = { customers: true, refunds: true };
  const log = new EventLog(pool);
  let [product, variant, location] = ["", "", ""];

  let n = 0;
  async function order(o: { status?: string; org?: string; method?: string; task?: boolean; quantity?: number; discount?: number } = {}) {
    const org = o.org ?? ORG;
    const [id, q] = [randomUUID(), o.quantity ?? 2];
    const customer = (await db.query("insert into customers (organization_id, phone, full_name) values ($1, $2, 'Mona Ali') returning id", [org, `+2011${String(10_000_000 + ++n)}`])).rows[0].id as string;
    await db.query("insert into orders (id, organization_id, order_number, customer_id, status, currency, subtotal_minor, total_minor, discount_minor) values ($1, $2, $3, $4, $5, 'EGP', $6, $6, $7)", [id, org, `EV-${id.slice(0, 6)}`, customer, o.status ?? "validated", q * 10_000, o.discount ?? 0]);
    await db.query("insert into payments (organization_id, order_id, method, amount_minor, currency, status) values ($1, $2, $3, $4, 'EGP', 'pending')", [org, id, o.method ?? "cod", q * 10_000]);
    const line = org === ORG ? (await db.query("insert into order_lines (organization_id, order_id, variant_id, sku, quantity, unit_price_minor, currency) values ($1, $2, $3, 'EV-1', $4, 10000, 'EGP') returning id", [org, id, variant, q])).rows[0].id as string : "";
    if (o.task) await db.query("insert into cod_tasks (organization_id, order_id, channel, status, due_at) values ($1, $2, 'whatsapp', 'pending', now() + interval '1 day')", [org, id]);
    return { id, customer, line, q };
  }
  const collect = (id: string, minor?: number) => db.query("update payments set collected_minor = coalesce($2, amount_minor) where order_id = $1", [id, minor ?? null]);
  const event = (orderId: string, to: string, more: { meta?: string; at?: string } = {}) =>
    db.query("insert into order_events (organization_id, order_id, event_type, to_status, metadata, created_at) values ($1, $2, 'status_changed', $3, $4::jsonb, now() - $5::interval)", [ORG, orderId, to, more.meta ?? "{}", more.at ?? "0 minutes"]);
  async function parcel(orderId: string, more: { link?: string; org?: string } = {}) {
    return (await db.query("insert into shipments (organization_id, order_id, carrier, status, sequence, link_method, tracking_number) values ($1, $2, 'bosta', 'in_transit', 1, $3, $4) returning id", [more.org ?? ORG, orderId, more.link ?? "created", `T${randomUUID().slice(0, 8)}`])).rows[0].id as string;
  }
  const courier = (shipment: string, status: string, minutesAgo = 0) =>
    db.query("insert into shipment_events (organization_id, shipment_id, carrier_status, status, occurred_at) values ($1, $2, $3, $3, now() - make_interval(mins => $4))", [ORG, shipment, status, minutesAgo]);
  const node = (id: string, kind: FlowNode["kind"], config: FlowNode["config"] = {}): FlowNode => ({ id, kind, config });
  /** A flow that is live since an hour: one step after the other, by the first exit, or as drawn. */
  async function live(trigger: FlowNode["config"], steps: FlowNode[], edges?: [string, string, string][], org = ORG) {
    const graph: FlowGraph = { anyHour: true, nodes: [node("t", "trigger", trigger), ...steps], edges: (edges ?? [["t", "next", steps[0]!.id]]).map(([from, exit, to]) => ({ from, exit, to })) };
    const f = await flows.create(org, null, { name: `F ${randomUUID().slice(0, 5)}`, graph });
    await flows.publish(org, null, f.id);
    await db.query("update flows set published_at = now() - interval '1 hour' where id = $1", [f.id]);
    return f.id;
  }
  const NOTE = node("n", "note", { text: "Look at {order}" });
  const pass = () => runner.runFor(ORG);
  const runOf = async (orderId: string) => { const [r] = (await flows.runs(ORG, { orderId })).runs; return r ? flows.run(ORG, r.id) : null; };
  const path = (r: Awaited<ReturnType<typeof runOf>>) => r?.steps.map((s) => `${s.nodeId}:${s.exit ?? s.status}`).join(" ");
  const eventsOf = async (orderId: string) => (await db.query("select * from outbox_events where order_id = $1 order by created_at, id", [orderId])).rows as Record<string, any>[]; // eslint-disable-line @typescript-eslint/no-explicit-any
  const one = async (orderId: string, type: string) => (await eventsOf(orderId)).filter((e) => e.event_type === type);
  const whyOf = async (eventId: string, flowId: string) => (await why.event(ORG, ALL, eventId)).flows.find((f) => f.flowId === flowId);
  const count = async (table: string, orderId: string) => Number((await db.query(`select count(*) as n from ${table} where order_id = $1`, [orderId])).rows[0].n);
  const sellable = (o: { line: string }, quantity: number) => [{ orderLineId: o.line, outcome: "sellable" as const, quantity, locationId: location }];
  /** A customer's return through the real steps, up to just before the inspection. */
  async function back(o: { id: string; line: string }, quantity: number) {
    const r = await returns.createReturn(ORG, { orderId: o.id, reasonCode: "too_small", lines: [{ orderLineId: o.line, quantity }] });
    for (const s of ["approved", "label_issued", "in_transit_back", "received"] as const) await returns.transition(ORG, r.id, s);
    return r.id;
  }

  beforeAll(async () => {
    await db.connect();
    await db.query("delete from stock_movements where organization_id = any($1)", [[ORG, OTHER]]);
    await db.query("delete from organizations where id = any($1)", [[ORG, OTHER]]);
    await db.query("insert into organizations (id, slug, name) values ($1, 'ev-test', 'EV'), ($2, 'ev-other', 'EVO')", [ORG, OTHER]);
    await connections.create(ORG, null, { provider: "whatsapp_cloud", values: { phone_number_id: "111", access_token: "tok", app_secret: "sec" } });
    product = (await db.query("insert into products (organization_id, name_ar, name_en, status) values ($1, 'قميص', 'Shirt', 'active') returning id", [ORG])).rows[0].id;
    variant = (await db.query("insert into variants (organization_id, product_id, sku, price_minor, currency) values ($1, $2, 'EV-1', 10000, 'EGP') returning id", [ORG, product])).rows[0].id;
    location = (await db.query("insert into locations (organization_id, type, code, name) values ($1, 'warehouse', 'MAIN', 'Main') returning id", [ORG])).rows[0].id;
  });
  // Each test begins with an empty log: an earlier test's news would start its flows.
  beforeEach(async () => {
    for (const table of ["flows", "order_events", "outbox_events", "dlq_entries"]) await db.query(`delete from ${table} where organization_id = any($1)`, [[ORG, OTHER]]);
    sent.length = 0; shipped.length = 0;
  });
  afterAll(async () => {
    await db.query("delete from stock_movements where organization_id = any($1)", [[ORG, OTHER]]);
    await db.query("delete from organizations where id = any($1)", [[ORG, OTHER]]);
    await removeTestMembers(db);
    await db.end();
    await pool.end();
  });

  /* ── What the domains say ─────────────────────────────────────────── */

  it("every domain tells its own changes, each sound by the contract and without personal data", async () => {
    const o = await order({ status: "pending", task: true });
    await new OrderEditService(pool).editLines(ORG, o.id, { lines: [{ sku: "EV-1", quantity: 2 }] });
    const line = (await db.query("select id from order_lines where order_id = $1", [o.id])).rows[0].id as string;
    await event(o.id, "validated");
    await db.query("update cod_tasks set status = 'needs_agent' where order_id = $1", [o.id]);
    const caller = await addTestMember(db, ORG, "owner");
    await db.query("update cod_tasks set assigned_to = $2 where order_id = $1", [o.id, caller]);
    await db.query("update cod_tasks set assigned_to = null where order_id = $1", [o.id]);
    await db.query("insert into cod_attempts (organization_id, task_id, channel, outcome, response) select $1, id, 'call', 'no_answer', 'Mona said 01012345678' from cod_tasks where order_id = $2", [ORG, o.id]);
    await db.query("insert into shipment_requests (organization_id, order_id, idempotency_key, status) values ($1, $2, $3, 'pending')", [ORG, o.id, `k${o.id}`]);
    await db.query("update shipment_requests set status = 'unknown' where order_id = $1", [o.id]);
    await courier(await parcel(o.id), "delivered");
    await db.query("update orders set status = 'delivered' where id = $1", [o.id]);
    await collect(o.id, 5_000);
    await collect(o.id);
    const r = await back({ id: o.id, line }, 1);
    await returns.inspect(ORG, r, sellable({ line }, 1), null);
    await returns.requestRefund(ORG, { orderId: o.id, returnId: r, amountMinor: 10_000 }, null);
    const p = await exceptions.create(ORG, o.id, "DELIVERY_EXCEPTION", new Date());
    await exceptions.settleOf(db, ORG, o.id, p.reasonCode, {}, null);
    await db.query("update exceptions set status = 'resolved' where id = $1", [p.id]);
    const t = await tickets.createTicket(ORG, { customerId: o.customer, orderId: o.id, type: "complaint", subject: "Mona's shirt", body: "It is torn" });
    await new SupportService(pool).setStatus(ORG, t.id, "resolved");
    const types = (await eventsOf(o.id)).map((e) => e.event_type as string);
    for (const type of ["order.created", "order.edited", "order.status_changed", "call_task.created", "call_task.status_changed", "call_task.assigned", "call_task.released", "call.recorded", "shipment.request_changed",
      "shipment.created", "shipment.status_changed", "return.requested", "return.status_changed", "refund.status_changed", "payment.status_changed", "payment.collected", "problem.opened", "problem.resolved", "ticket.opened", "ticket.status_changed"]) {
      expect(types, type).toContain(type);
    }
    expect((await log.accept(ORG)).refused).toBe(0);
    const all = await eventsOf(o.id);
    expect(all.every((e) => e.published_at && !e.refused && e.correlation_id && e.producer && e.aggregate_id)).toBe(true);
    expect(JSON.stringify(all.map((e) => e.payload))).not.toMatch(/Mona|torn|\+?20?1[01]\d{8}|10000/);
    expect(all.find((e) => e.event_type === "return.status_changed" && e.payload.to === "dispositioned")!.payload).toMatchObject({ kind: "customer", outcomes: ["sellable"] });
  });

  it("a customer's message starts a flow and a flow gives the chat to a person, without waking itself", async () => {
    const chats = new ThreadKeeper({ pool, clock, changed: () => undefined });
    const o = await order();
    const phone = (await db.query("select phone from customers where id = $1", [o.customer])).rows[0].phone as string;
    const writes = (text: string) => chats.received(ORG, { messageId: randomUUID(), phone, userId: null, name: null, kind: "text", text, file: null, answersTo: null, at: new Date(), reading: false });
    const f = await live({ type: "customer_waiting", oncePerOrder: false }, [node("h", "hand_over", { text: "Asks about {order}" }), NOTE], [["t", "next", "h"], ["h", "handed_over", "n"]]);
    await writes("Mona asks: where is it?");
    await log.accept(ORG);
    await pass();
    expect(path(await runOf(o.id))).toBe("t:next h:handed_over n:next");
    const thread = (await db.query("select id, unread_count from conversations where organization_id = $1 and contact_key = $2", [ORG, phone])).rows[0];
    expect(thread.unread_count).toBe(2);
    await pass();
    expect((await flows.runs(ORG, { orderId: o.id })).runs).toHaveLength(1);
    // Answered before the flow came to it: no news any more, so the customer gets no message.
    await db.query("update conversations set settled_seq = 9999999999 where id = $1", [thread.id]);
    await db.query("select conversation_refresh($1, $2)", [ORG, thread.id]);
    await flows.setStatus(ORG, f, "paused");
    await live({ type: "customer_waiting", oncePerOrder: false }, [node("m", "message", { text: "We saw your message" })]);
    await db.query("update conversations set settled_seq = 0 where id = $1", [thread.id]);
    await db.query("select conversation_refresh($1, $2)", [ORG, thread.id]);
    await db.query("update conversations set settled_seq = 9999999999 where id = $1", [thread.id]);
    await db.query("select conversation_refresh($1, $2)", [ORG, thread.id]);
    await log.accept(ORG);
    sent.length = 0;
    await pass();
    expect(sent).toHaveLength(0);
    // No chat with this customer: the flow goes on by the other way.
    const quiet = await order({ status: "pending" });
    await live({ type: "order_status", is: "validated" }, [node("h", "hand_over"), NOTE], [["t", "next", "h"], ["h", "not_handed_over", "n"]]);
    await event(quiet.id, "validated");
    await db.query("update orders set status = 'validated' where id = $1", [quiet.id]);
    await log.accept(ORG);
    await pass();
    expect(path(await runOf(quiet.id))).toBe("t:next h:not_handed_over n:next");
  });

  it("customers: consent and opting out are told with the customer's id, never the number", async () => {
    const o = await order();
    const phone = (await db.query("select phone from customers where id = $1", [o.customer])).rows[0].phone as string;
    await db.query("insert into consents (organization_id, customer_id, channel, purpose, granted, source) values ($1, $2, 'whatsapp', 'marketing', false, 'test')", [ORG, o.customer]);
    await db.query("insert into marketing_opt_outs (organization_id, phone, source, message_id) values ($1, $2, 'whatsapp', $3)", [ORG, phone.slice(1), randomUUID()]);
    await db.query("insert into inbound_messages (organization_id, message_id) values ($1, 'm1')", [ORG]);
    await db.query("update inbound_messages set done_at = now() where organization_id = $1", [ORG]);
    const rows = (await db.query("select event_type, aggregate_id, payload from outbox_events where organization_id = $1 and event_type like 'customer.%'", [ORG])).rows;
    expect(rows).toHaveLength(3);
    expect(rows.filter((r) => r.aggregate_id === o.customer).map((r) => r.event_type).sort()).toEqual(["customer.consent_changed", "customer.opted_out"]);
    expect(JSON.stringify(rows)).not.toContain(phone.slice(1));
    expect((await log.accept(ORG)).refused).toBe(0);
  });

  it("[transaction rollback] no change, no event; and an event never without its change", async () => {
    const o = await order();
    await expect(withOrg(pool, ORG, async (c) => {
      await c.query("insert into order_events (organization_id, order_id, event_type, to_status) values ($1, $2, 'status_changed', 'confirmed')", [ORG, o.id]);
      expect((await c.query("select 1 from outbox_events where order_id = $1 and event_type = 'order.status_changed'", [o.id])).rowCount).toBe(1);
      throw new Error("the rest of the change failed");
    })).rejects.toThrow("the rest");
    expect(await one(o.id, "order.status_changed")).toHaveLength(0);
  });

  it("[duplicate event] the same fact told again is one event and one run", async () => {
    await live({ type: "order_status", is: "validated", oncePerOrder: false }, [NOTE]);
    const o = await order();
    await event(o.id, "validated");
    const [e] = await one(o.id, "order.status_changed");
    await db.query("select emit_domain_event($1, 'order.status_changed', 'sales', 'order', $2, $2, '{\"to\":\"validated\"}', $3)", [ORG, o.id, e!.source_id]);
    expect(await one(o.id, "order.status_changed")).toHaveLength(1);
    expect((await pass()).started).toBe(1);
    expect((await pass()).started).toBe(0);
  });

  it("what is no news is on record and starts nothing, and the page says why", async () => {
    const f = await live({ type: "order_status", is: "validated" }, [NOTE]);
    const made = await live({ type: "shipment_created" }, [NOTE]);
    const moved = await live({ type: "shipment_status", is: "in_transit" }, [NOTE]);
    const asked = await live({ type: "return_requested" }, [NOTE]);
    const o = await order({ status: "shipped" });
    await event(o.id, "validated", { meta: '{"implied": true}' });
    const p = await parcel(o.id, { link: "phone_and_amount" });
    await db.query("update shipments set link_method = 'manual' where id = $1", [p]);
    await courier(p, "delivered", 30);
    await courier(p, "delivered", 20);
    await db.query("update orders set status = 'returned_to_sender' where id = $1", [o.id]);
    await returns.receiveRefused(ORG, o.id);
    expect((await pass()).started).toBe(0);
    expect(await whyOf((await one(o.id, "order.status_changed"))[0]!.id, f)).toMatchObject({ run: null, why: "quiet" });
    expect(await whyOf((await one(o.id, "shipment.created"))[0]!.id, made)).toMatchObject({ why: "quiet" });
    const said = await one(o.id, "shipment.status_changed");
    expect(said.map((e) => e.quiet)).toEqual([null, "repeated"]);
    expect(await whyOf(said[0]!.id, moved)).toMatchObject({ why: "other_choice" });
    expect(await one(o.id, "return.requested")).toHaveLength(0);
    expect((await why.event(ORG, ALL, (await one(o.id, "return.refused_parcel_received"))[0]!.id)).flows.some((x) => x.flowId === asked)).toBe(false);
  });

  /* ── Reading the log ──────────────────────────────────────────────── */

  it("[version mismatch, invalid payload, manual recovery] an event nobody can read starts nothing, is seen by a person, and can be read again", async () => {
    await live({ type: "order_status", is: "validated" }, [NOTE]);
    const [a, b] = [await order(), await order()];
    await event(a.id, "validated");
    await event(b.id, "validated");
    await db.query("update outbox_events set event_version = 9 where order_id = $1 and event_type = 'order.status_changed'", [a.id]);
    await db.query(`update outbox_events set payload = '{"to": {"secret": "Mona"}}' where order_id = $1 and event_type = 'order.status_changed'`, [b.id]);
    expect((await pass()).started).toBe(0);
    const dlq = new DlqService({ pool, clock, handler: async (source, payload, tenantId) => source === EVENT_DEAD_LETTER && log.again(tenantId, String((payload as { eventId: string }).eventId)) });
    const dead = (await dlq.list(ORG, { status: "dead" })).filter((d) => d.source === EVENT_DEAD_LETTER);
    expect(dead.map((d) => d.error).sort()).toEqual(["bad_payload to", "unknown_version 9"]);
    expect(JSON.stringify(dead)).not.toContain("Mona");
    expect((await why.events(ORG, ALL, { state: "refused" })).events).toHaveLength(2);
    // Read once: the next pass doesn't put it there again.
    await pass();
    expect((await dlq.list(ORG, { status: "dead" })).filter((d) => d.source === EVENT_DEAD_LETTER)).toHaveLength(2);
    // Still not readable: it stays dead. Then the program learned to.
    const mine = dead.find((d) => d.error.startsWith("unknown"))!;
    expect(await dlq.replay(ORG, mine.id)).toMatchObject({ ok: false, status: "dead" });
    await db.query("update outbox_events set event_version = 1 where order_id = $1", [a.id]);
    expect(await dlq.replay(ORG, mine.id)).toMatchObject({ ok: true, status: "replayed" });
    expect(await dlq.replay(ORG, mine.id)).toMatchObject({ ok: false });
    expect((await pass()).started).toBe(1);
    expect(await log.again(OTHER, String((dead.find((d) => d !== mine)!.payload as { eventId: string }).eventId))).toBe(false);
  });

  it("[concurrent events, concurrent workflows] three servers at once: every event read once, one run and one ticket for each", async () => {
    await live({ type: "order_status", is: "validated" }, [node("k", "open_ticket", { title: "Check", ticketType: "general" })]);
    const orders = await Promise.all(Array.from({ length: 12 }, () => order()));
    await Promise.all(orders.map(async (o) => withOrg(pool, ORG, (c) => c.query("insert into order_events (organization_id, order_id, event_type, to_status) values ($1, $2, 'status_changed', 'validated')", [ORG, o.id]))));
    await Promise.all([newRunner(), newRunner(), newRunner()].map((r) => r.runFor(ORG)));
    await pass();
    for (const o of orders) { expect(await count("flow_runs", o.id)).toBe(1); expect(await count("tickets", o.id)).toBe(1); }
  });

  it("[out of order] the courier's late news is judged by when it happened, and is no news once the parcel went on", async () => {
    const f = await live({ type: "shipment_status", is: "out_for_delivery", oncePerOrder: false }, [node("m", "message", { text: "Today!" })]);
    const o = await order({ status: "delivered" });
    const p = await parcel(o.id);
    await courier(p, "delivered", 1);
    await db.query("update shipments set status = 'delivered' where id = $1", [p]);
    await courier(p, "out_for_delivery", 90);
    await courier(p, "out_for_delivery", 30);
    await pass();
    expect(sent).toHaveLength(0);
    const late = (await one(o.id, "shipment.status_changed")).filter((e) => e.payload.to === "out_for_delivery");
    expect(await whyOf(late[0]!.id, f)).toMatchObject({ why: "before_live" });
    expect((await runOf(o.id))).toBeNull();
    expect(late[1]!.quiet).toBe("repeated");
    await courier(p, "in_transit", 20);
    await courier(p, "out_for_delivery", 10);
    await pass();
    expect(await runOf(o.id)).toMatchObject({ status: "cancelled", errorCode: "order_moved" });
    expect(sent).toHaveLength(0);
  });

  it("a late report between two alike makes the second one news after all", async () => {
    const p = await parcel((await order({ status: "shipped" })).id);
    await courier(p, "out_for_delivery", 50);
    await courier(p, "out_for_delivery", 10);
    const quiet = async () => (await db.query("select quiet from outbox_events where event_type = 'shipment.status_changed' and aggregate_id = $1 order by occurred_at", [p])).rows.map((r) => r.quiet);
    expect(await quiet()).toEqual([null, "repeated"]);
    await courier(p, "delivery_exception", 30);
    expect(await quiet()).toEqual([null, null, null]);
  });

  it("cash that is taken back again starts nothing; collected again, it does, and never twice for one flow", async () => {
    const f = await live({ type: "payment_collected", oncePerOrder: false }, [NOTE]);
    const o = await order({ status: "delivered" });
    await collect(o.id);
    await collect(o.id, 0);
    expect((await pass()).started).toBe(0);
    expect(await whyOf((await one(o.id, "payment.collected"))[0]!.id, f)).toMatchObject({ why: "quiet" });
    await collect(o.id);
    expect((await pass()).started).toBe(1);
    await collect(o.id, 0);
    // The run it did start is still shown on it.
    expect(await whyOf((await one(o.id, "payment.collected")).at(-1)!.id, f)).toMatchObject({ run: { status: "completed" }, why: null });
    await collect(o.id);
    expect((await pass()).started).toBe(0);
    expect(await count("flow_runs", o.id)).toBe(1);
  });

  it("an unusual channel is no reason to miss an order, and a forged row starts nothing", async () => {
    await live({ type: "order_created" }, [NOTE]);
    const o = await order();
    await db.query("insert into orders (organization_id, order_number, customer_id, status, currency, subtotal_minor, total_minor, channel) values ($1, 'EV-CH', $2, 'validated', 'EGP', 1, 1, $3)", [ORG, o.customer, "x".repeat(90)]);
    expect((await pass()).started).toBe(2);
    await live({ type: "order_status", is: "shipped" }, [NOTE]);
    await runWithUser(await addTestMember(db, ORG, "owner"), async () => {
      await expect(withOrg(pool, ORG, (c) => c.query("insert into outbox_events (organization_id, event_type, payload, order_id) values ($1, 'order.status_changed', '{\"to\":\"shipped\"}', $2)", [ORG, o.id]))).rejects.toThrow(/row-level security/);
    });
    await db.query("insert into outbox_events (organization_id, event_type, payload, order_id, occurred_at, source_id) values ($1, 'order.status_changed', '{\"to\":\"shipped\"}', $2, now(), gen_random_uuid())", [ORG, o.id]);
    expect((await pass()).started).toBe(0);
  });

  it("a timer set during a request is not part of its story", async () => {
    const at = { correlationId: randomUUID(), causationId: randomUUID() };
    expect(await runWithTrace(at, () => new Promise((done) => runApart(() => setTimeout(() => done(currentTrace()), 1))))).toBeNull();
    expect(runWithTrace(at, () => currentTrace())).toEqual(at);
  });

  it("an event follows its row when the store puts the time right: yesterday's order is not new", async () => {
    const f = await live({ type: "order_created" }, [NOTE]);
    const [fresh, old] = [await order(), await order()];
    await db.query("update orders set created_at = now() - interval '3 days' where id = $1", [old.id]);
    expect((await pass()).started).toBe(1);
    expect(await runOf(fresh.id)).not.toBeNull();
    expect(await whyOf((await one(old.id, "order.created"))[0]!.id, f)).toMatchObject({ run: null, why: "before_live" });
  });

  it("the reason given is the reason it did not start: what the page calls \"soon\" starts, everything else does not", async () => {
    const pick = async (type: FlowNode["config"], steps = [NOTE]) => live(type, steps);
    const cases: [string, string][] = [];
    const say = async (orderId: string, type: string, flow: string, expected: string) => { const e = (await one(orderId, type)).at(-1)!; cases.push([e.id, flow]); await log.accept(ORG); expect(await whyOf(e.id, flow), expected).toMatchObject({ run: null, why: expected }); };
    const [created, status, once, writes, paused, ticket] = [await pick({ type: "order_created" }), await pick({ type: "order_status", is: "confirmed", oncePerOrder: false }), await pick({ type: "order_status", is: "on_hold" }),
      await pick({ type: "order_status", is: "validated" }, [node("m", "message", { text: "Hi" })]), await pick({ type: "order_status", is: "confirmed" }), await pick({ type: "ticket_opened" })];
    await flows.setStatus(ORG, paused, "paused");
    const o = await order();
    await event(o.id, "confirmed");
    await say(o.id, "order.created", created, "soon");
    await say(o.id, "order.status_changed", status, "soon");
    await say(o.id, "order.status_changed", once, "other_choice");
    await say(o.id, "order.status_changed", paused, "not_live");
    const gone = await order({ status: "cancelled" });
    await say(gone.id, "order.created", created, "order_over");
    const old = await order();
    await db.query("update orders set created_at = now() - interval '20 days' where id = $1", [old.id]);
    await event(old.id, "validated");
    await say(old.id, "order.status_changed", writes, "order_old");
    const before = await order();
    await event(before.id, "confirmed", { at: "2 hours" });
    await say(before.id, "order.status_changed", status, "before_live");
    await tickets.createTicket(ORG, { customerId: o.customer, type: "question" });
    const loose = (await db.query("select id from outbox_events where organization_id = $1 and event_type = 'ticket.opened' and order_id is null", [ORG])).rows[0].id as string;
    expect(await whyOf(loose, ticket)).toMatchObject({ why: "no_order" });
    const held = await order();
    await event(held.id, "on_hold", { at: "5 minutes" });
    await pass();
    await event(held.id, "on_hold");
    await say(held.id, "order.status_changed", once, "once");
    const longLive = await pick({ type: "order_status", is: "confirmed", oncePerOrder: false });
    await db.query("update flows set published_at = now() - interval '9 days' where id = $1", [longLive]);
    const late = await order();
    await event(late.id, "confirmed", { at: "30 hours" });
    await say(late.id, "order.status_changed", longLive, "too_old");
    await pass();
    const started = await Promise.all(cases.map(async ([e, f]) => (await whyOf(e, f))!));
    expect(started.map((x) => x.run !== null)).toEqual([true, true, false, false, false, false, false, false, false]);
  });

  /* ── Who may see and change it ────────────────────────────────────── */

  it("[permission denied, tenant isolation] only who reads orders sees the log of their own business, and nobody signed in writes or changes it", async () => {
    const [mine, theirs] = [await order(), await order({ org: OTHER })];
    const [owner, stranger] = [await addTestMember(db, ORG, "owner"), await addTestMember(db, OTHER, "owner")];
    const e = (await one(mine.id, "order.created"))[0]!;
    await runWithUser(owner, async () => {
      expect((await why.events(ORG, ALL, { orderId: mine.id })).events).toHaveLength(2 - 1);
      expect((await why.events(OTHER, ALL, { orderId: theirs.id })).events).toHaveLength(0);
      await withOrg(pool, ORG, async (c) => {
        expect((await c.query("update outbox_events set quiet = 'x' where id = $1", [e.id])).rowCount).toBe(0);
        expect((await c.query("delete from outbox_events where id = $1", [e.id])).rowCount).toBe(0);
      });
      await expect(withOrg(pool, ORG, (c) => c.query("insert into outbox_events (organization_id, event_type, payload, producer, order_id) values ($1, 'order.created', '{}', 'sales', $2)", [ORG, mine.id]))).rejects.toThrow(/row-level security/);
    });
    await runWithUser(stranger, async () => { await expect(why.event(ORG, ALL, e.id)).rejects.toMatchObject({ statusCode: 404 }); });
    // A role of today that may not read orders.
    await runWithUser(await addTestMember(db, ORG, "production_operator"), async () => { expect((await why.events(ORG, ALL, {})).events).toHaveLength(0); });
    await expect(why.event(OTHER, ALL, e.id)).rejects.toMatchObject({ statusCode: 404 });
  });

  it("one business's event never starts another's flow", async () => {
    await live({ type: "order_created" }, [NOTE], undefined, OTHER);
    const o = await order();
    await runner.runFor(OTHER);
    await pass();
    expect(await runOf(o.id)).toBeNull();
  });

  /* ── What domains do when an automation asks ──────────────────────── */

  it("[workflow A] a new order that passed its checks: a person gets it to call, once, and the confirmation is the call centre's own", async () => {
    await live({ type: "order_status", is: "validated" }, [node("c", "open_call"), NOTE], [["t", "next", "c"], ["c", "opened", "n"]]);
    const confirmed = await live({ type: "order_status", is: "confirmed" }, [node("n", "note", { text: "Pack it" })]);
    const o = await order();
    await event(o.id, "validated");
    await pass();
    expect(path(await runOf(o.id))).toBe("t:next c:opened n:next");
    const task = (await db.query("select id, status from cod_tasks where order_id = $1", [o.id])).rows;
    expect(task).toMatchObject([{ status: "needs_agent" }]);
    await confirmations.answer(ORG, task[0].id, { result: "confirmed", source: "agent", actor: null, requestId: randomUUID() });
    await pass();
    expect((await db.query("select status from orders where id = $1", [o.id])).rows[0].status).toBe("confirmed");
    expect((await flows.runs(ORG, { orderId: o.id, flowId: confirmed })).runs).toHaveLength(1);
    expect((await db.query("select 1 from audit_log where organization_id = $1 and action = 'confirmation.opened' and object_id = $2", [ORG, task[0].id])).rowCount).toBe(1);
  });

  it("[invalid action] the domain says no: with its reason, and nothing is made", async () => {
    await live({ type: "order_status", is: "shipped" }, [node("c", "open_call"), node("r", "request_refund"), NOTE], [["t", "next", "c"], ["c", "not_opened", "r"], ["r", "not_requested", "n"]]);
    const o = await order({ status: "shipped" });
    await event(o.id, "shipped");
    await pass();
    const run = await runOf(o.id);
    expect(path(run)).toBe("t:next c:not_opened r:not_requested n:next");
    expect(run!.steps.slice(1, 3).map((s) => s.output.reason)).toEqual(["order_not_waiting", "no_return"]);
    expect(await count("cod_tasks", o.id)).toBe(0);
    expect(await count("refunds", o.id)).toBe(0);
    const wished = await order();
    await db.query("insert into order_cancellations (organization_id, order_id, kind, source, reason, status) values ($1, $2, 'request', 'message', 'customer_request', 'waiting_approval')", [ORG, wished.id]);
    expect(await ports.openCall(ORG, wished.id)).toEqual({ ok: false, reason: "cancellation_waiting" });
    const prepaid = await order({ method: "card" });
    expect(await ports.openCall(ORG, prepaid.id)).toEqual({ ok: false, reason: "not_cod" });
    expect(await ports.openCall(ORG, o.id)).toEqual({ ok: false, reason: "order_not_waiting" });
    expect(await ports.openCall(OTHER, prepaid.id)).toEqual({ ok: false, reason: "order_gone" });
  });

  it("[workflow B] a failed delivery: a follow-up for a person with the parcel on it, and no second parcel", async () => {
    await live({ type: "shipment_status", is: "delivery_exception", oncePerOrder: false }, [node("k", "open_ticket", { title: "Call about the delivery", text: "Order {order}", ticketType: "delivery_issue" })]);
    const o = await order({ status: "out_for_delivery" });
    const p = await parcel(o.id);
    await courier(p, "delivery_exception");
    await pass();
    const t = (await db.query("select * from tickets where order_id = $1", [o.id])).rows;
    expect(t).toMatchObject([{ type: "delivery_issue", shipment_id: p, customer_id: o.customer, status: "open" }]);
    expect((await db.query("select internal, direction from ticket_messages where ticket_id = $1", [t[0].id])).rows).toEqual([{ internal: true, direction: "outbound" }]);
    expect(shipped).toHaveLength(0);
    expect((await db.query("select status from payments where order_id = $1", [o.id])).rows[0].status).toBe("pending");
  });

  it("[workflow C, human intervention] an inspected return: the returns desk asks for the refund by its own rules, a person approves, and no money moves", async () => {
    await live({ type: "return_status", is: "dispositioned" }, [node("r", "request_refund")]);
    const after = await live({ type: "refund_status", is: "approved" }, [NOTE]);
    const waiting = await live({ type: "refund_status", is: "pending_approval" }, [NOTE]);
    const o = await order({ status: "delivered" });
    await collect(o.id);
    const r = await back(o, 1);
    await pass();
    expect(await count("refunds", o.id)).toBe(0);
    await returns.inspect(ORG, r, sellable(o, 1), null);
    await pass();
    const [refund] = (await db.query("select * from refunds where order_id = $1", [o.id])).rows;
    expect(refund).toMatchObject({ status: "pending_approval", amount_minor: 10_000, requested_by: null, return_id: r, currency: "EGP" });
    // What an automation asked for does not start the next one.
    expect(await whyOf((await one(o.id, "refund.status_changed"))[0]!.id, waiting)).toMatchObject({ run: null, why: "by_automation" });
    const [inspector, other] = [await addTestMember(db, ORG, "owner"), await addTestMember(db, ORG, "owner")];
    await db.query("update return_inspections set inspected_by = $2 where return_id = $1", [r, inspector]);
    await expect(returns.approveRefund(ORG, refund.id, inspector)).rejects.toThrow("other than the person who inspected");
    await returns.approveRefund(ORG, refund.id, other);
    await pass();
    expect((await flows.runs(ORG, { flowId: after })).runs).toHaveLength(1);
    expect((await db.query("select collected_minor from payments where order_id = $1", [o.id])).rows[0].collected_minor).toBe(20_000);
    const less = { customers: false, refunds: false };
    expect((await why.events(ORG, less, { orderId: o.id })).events.some((e) => e.type.startsWith("refund."))).toBe(false);
    await expect(why.event(ORG, less, (await one(o.id, "refund.status_changed"))[0]!.id)).rejects.toMatchObject({ statusCode: 404 });
  });

  it("a refund is only asked for where there is nothing to judge", async () => {
    const ask = (o: { id: string }, returnId: string | null = null) => returns.proposeRefund(ORG, { orderId: o.id, returnId, key: randomUUID() });
    const ready = async (more: { discount?: number; paid?: number | null } = {}, found?: "damaged") => {
      const o = await order({ status: "delivered", ...(more.discount ? { discount: more.discount } : {}) });
      if (more.paid !== null) await collect(o.id, more.paid);
      const r = await back(o, 2);
      expect(await ask(o)).toEqual({ ok: false, reason: "not_inspected" });
      await returns.inspect(ORG, r, found ? [{ orderLineId: o.line, outcome: found, quantity: 1, cause: "courier" }, { ...sellable(o, 1)[0]! }] : sellable(o, 2), null);
      return { ...o, r };
    };
    // The courier delivered it, and that says nothing about the money.
    expect(await ask(await ready({ paid: null }))).toEqual({ ok: false, reason: "money_not_in" });
    expect(await ask(await ready({ paid: 19_999 }))).toEqual({ ok: false, reason: "money_not_in" });
    expect(await ask(await ready({}, "damaged"))).toEqual({ ok: false, reason: "inspection_needs_person" });
    expect(await ask(await ready({ discount: 500 }))).toEqual({ ok: false, reason: "amount_needs_person" });
    const refused = await order({ status: "returned_to_sender" });
    await returns.receiveRefused(ORG, refused.id);
    expect(await ask(refused)).toEqual({ ok: false, reason: "refused_parcel" });
    const ok = await ready();
    expect(await ask(await order(), ok.r)).toEqual({ ok: false, reason: "no_return" });
    const both = await Promise.all([ask(ok), ask(ok), ask(ok)]);
    expect(new Set(both.map((x) => x.ok && x.id)).size).toBe(1);
    expect(both.filter((x) => x.ok && !x.already)).toHaveLength(1);
    // A person who asks for the same return as well is told so, and may ask again once it is refused.
    const twice = () => returns.requestRefund(ORG, { orderId: ok.id, returnId: ok.r, amountMinor: 20_000 }, null);
    await expect(twice()).rejects.toMatchObject({ statusCode: 409 });
    await returns.rejectRefund(ORG, both[0]!.ok ? both[0]!.id : "");
    await expect(returns.rejectRefund(ORG, both[0]!.ok ? both[0]!.id : "")).rejects.toThrow("not waiting");
    await twice();
    // Approved too low by mistake: a person may ask for the rest, and for no more than the order was worth.
    const low = await ready();
    const ask2 = (o: { id: string }, returnId: string | null, amountMinor: number) => returns.requestRefund(ORG, { orderId: o.id, returnId, amountMinor }, null);
    const first = await ask2(low, low.r, 2_000);
    await returns.approveRefund(ORG, first.id, await addTestMember(db, ORG, "owner"));
    await expect(ask2(low, low.r, 18_001)).rejects.toMatchObject({ statusCode: 409 });
    await ask2(low, low.r, 18_000);
    await expect(ask2(low, null, 1)).rejects.toMatchObject({ statusCode: 409 });
    // Another order's return is not this order's.
    await expect(ask2(await order(), low.r, 100)).rejects.toMatchObject({ statusCode: 404 });
    // The same step once more, after a person said no: still its one refund, not a second request.
    const [step, again] = [randomUUID(), await ready()];
    const asked = await returns.proposeRefund(ORG, { orderId: again.id, key: step });
    await returns.rejectRefund(ORG, asked.ok ? asked.id : "");
    expect(await returns.proposeRefund(ORG, { orderId: again.id, key: step })).toEqual({ ...asked, already: true });
    // Two bought, one kept and paid for, one back: nothing to give back.
    const kept = await order({ status: "delivered" });
    await collect(kept.id, 10_000);
    await returns.inspect(ORG, await back(kept, 1), sellable(kept, 1), null);
    expect(await ask(kept)).toEqual({ ok: false, reason: "money_not_in" });
    // Tax on top of the prices: how much of it goes back is for a person.
    const taxed = await ready();
    await db.query("update orders set total_minor = total_minor + 2800 where id = $1", [taxed.id]);
    await collect(taxed.id);
    expect(await ask(taxed)).toEqual({ ok: false, reason: "amount_needs_person" });
    const paidBack = await ready();
    await returns.requestRefund(ORG, { orderId: paidBack.id, amountMinor: 100 }, null);
    expect(await ask(paidBack)).toEqual({ ok: false, reason: "refunded_before" });
  });

  it("[workflow D] delivered and the cash not in after its time: a problem for a person; the payment is not touched", async () => {
    await live({ type: "order_waiting", is: "delivered", minutes: 30 }, [node("c", "check", { match: "all", rules: [{ field: "collected", op: "eq", value: "no" }] }), node("i", "issue", { title: "Cash missing", hours: 24 })], [["t", "next", "c"], ["c", "yes", "i"]]);
    const partly = await live({ type: "payment_partial" }, [NOTE]);
    const [paid, open] = [await order({ status: "delivered" }), await order({ status: "delivered" })];
    for (const o of [paid, open]) await event(o.id, "delivered", { at: "31 minutes" });
    await collect(paid.id);
    await pass();
    expect(path(await runOf(paid.id))).toBe("t:next c:no");
    expect(path(await runOf(open.id))).toBe("t:next c:yes i:next");
    expect((await db.query("select status, collected_minor from payments where order_id = $1", [open.id])).rows[0]).toEqual({ status: "pending", collected_minor: 0 });
    await collect(open.id, 500);
    await pass();
    expect((await flows.runs(ORG, { flowId: partly })).runs.map((r) => r.orderId)).toEqual([open.id]);
  });

  it("[workflow E] a complaint becomes a problem for a person, and a flow's own ticket starts nothing", async () => {
    const f = await live({ type: "ticket_opened", is: "complaint", oncePerOrder: false }, [node("i", "issue", { title: "Complaint", hours: 4 }), node("k", "open_ticket", { title: "Follow up", ticketType: "complaint" })], [["t", "next", "i"], ["i", "next", "k"]]);
    const o = await order({ status: "delivered" });
    await tickets.createTicket(ORG, { customerId: o.customer, orderId: o.id, type: "question" });
    await tickets.createTicket(ORG, { customerId: o.customer, orderId: o.id, type: "complaint" });
    await pass(); await pass(); await pass();
    expect(await count("flow_runs", o.id)).toBe(1);
    expect(await count("tickets", o.id)).toBe(3);
    const own = (await one(o.id, "ticket.opened")).at(-1)!;
    expect((await why.event(ORG, ALL, own.id)).payload.customerId).toBe(o.customer);
    expect((await why.event(ORG, { customers: false, refunds: false }, own.id)).payload.customerId).toBeUndefined();
    expect(await whyOf(own.id, f)).toMatchObject({ why: "by_automation" });
    expect((await one(o.id, "problem.opened"))[0]).toMatchObject({ quiet: "opened_by_automation" });
  });

  it("[workflow F] a problem from any domain goes to one place, and everything that followed is one story", async () => {
    const f = await live({ type: "problem_opened", is: "PACKING_PROBLEM" }, [node("k", "open_ticket", { title: "Warehouse stopped", ticketType: "general" }), NOTE], [["t", "next", "k"], ["k", "opened", "n"]]);
    const o = await order({ status: "confirmed" });
    const story = randomUUID();
    await runWithTrace({ correlationId: story }, () => exceptions.create(ORG, o.id, "PACKING_PROBLEM", new Date()));
    await pass();
    const e = (await one(o.id, "problem.opened"))[0]!;
    expect(e.correlation_id).toBe(story);
    const seen = await why.event(ORG, ALL, e.id);
    expect(seen.flows).toMatchObject([{ flowId: f, run: { status: "completed" }, why: null }]);
    expect(seen.story.runs).toHaveLength(1);
    expect(seen.story.events.map((x) => x.type)).toEqual(["problem.opened", "ticket.opened"]);
    expect(seen.story.events[1]!.causedByRun).toBe(seen.story.runs[0]!.id);
    expect((await runOf(o.id))!.eventId).toBe(e.id);
    // The flow waits for something else now: what it did then is still shown.
    await db.query("update flows set trigger_type = 'payment_collected' where id = $1", [f]);
    expect(await whyOf(e.id, f)).toMatchObject({ run: { status: "completed" } });
  });

  it("[workflow G] the store changes an order the team took on: the problem starts a flow, the flow asks support, and the order keeps its items", async () => {
    const f = await live({ type: "problem_opened", is: "SHOPIFY_ITEMS_DIFFER" }, [node("k", "open_ticket", { title: "Store changed {order}", ticketType: "general" })]);
    const orders = new OrderService({ store: new PgOrderStore(pool), variants: new PgVariantStore(pool), businessCurrency: async () => "EGP", events: new PgOrderEventStore(pool) });
    const shopify = new ShopifyService(pool, orders);
    const payload = (quantity: number) => ({ id: 880_001, name: "#G880001", currency: "EGP", phone: "01000088001", financial_status: "pending", line_items: [{ sku: "EV-1", title: "EV", quantity, price: "100.00" }], shipping_address: { first_name: "Mona", address1: "1 Nile St", province: "Cairo" } }) as never;
    const id = (await shopify.importPayload(ORG, payload(1))).orderId!;
    await db.query("update orders set status = 'confirmed' where id = $1", [id]);
    await shopify.refreshImported(ORG, id, payload(3));
    await shopify.refreshImported(ORG, id, payload(3));
    await pass(); await pass();
    expect(await one(id, "problem.opened")).toHaveLength(1);
    expect((await runOf(id))!).toMatchObject({ flowId: f, status: "completed" });
    expect(await count("tickets", id)).toBe(1);
    expect((await db.query("select sum(quantity)::int as q from order_lines where order_id = $1", [id])).rows[0].q).toBe(1);
    // Both agree again: the problem ends by itself, and nobody is asked twice.
    await shopify.refreshImported(ORG, id, payload(1));
    await pass();
    expect(await one(id, "problem.resolved")).toHaveLength(1);
    expect(await count("tickets", id)).toBe(1);
  });

  /* ── When things break ────────────────────────────────────────────── */

  it("[worker crash] stopped in the middle of a step: nothing is repeated by itself, and a person's retry finds what was made", async () => {
    await live({ type: "order_status", is: "validated" }, [node("k", "open_ticket", { title: "Check", ticketType: "general" })]);
    const o = await order();
    await event(o.id, "validated");
    await pass();
    const run = (await runOf(o.id))!;
    // As if the server had died after the ticket was made and before that was written down.
    await db.query("update flow_runs set status = 'running', node_id = 'k', finished_at = null, claimed_at = now() - interval '20 minutes' where id = $1", [run.id]);
    await db.query("update flow_run_steps set status = 'running', exit = null, finished_at = null where run_id = $1 and node_id = 'k'", [run.id]);
    await newRunner().runFor(ORG);
    expect(await runOf(o.id)).toMatchObject({ status: "failed", errorCode: "cut_off" });
    expect(await count("tickets", o.id)).toBe(1);
    await flows.retry(ORG, run.id, { mayRepeat: true });
    await pass();
    const again = await runOf(o.id);
    expect(again).toMatchObject({ status: "completed" });
    expect(again!.steps.at(-1)!.output).toMatchObject({ already: true });
    expect(await count("tickets", o.id)).toBe(1);
  });

  it("[restart during a wait, cancellation] another server goes on after the wait; an order cancelled meanwhile ends it", async () => {
    await live({ type: "order_created" }, [node("w", "wait", { minutes: 5 }), NOTE], [["t", "next", "w"], ["w", "next", "n"]]);
    const [a, b] = [await order(), await order()];
    await pass();
    expect(await runOf(a.id)).toMatchObject({ status: "waiting" });
    await lifecycle.transition(ORG, b.id, "cancelled", null, "test");
    await db.query("update flow_runs set resume_at = now() where organization_id = $1", [ORG]);
    await newRunner().runFor(ORG);
    expect(path(await runOf(a.id))).toBe("t:next w:next n:next");
    expect(await runOf(b.id)).toMatchObject({ status: "cancelled", errorCode: "order_cancelled" });
  });

  /** Somebody else holds these rows while `work` runs. True: `work` did not have to wait for them. */
  async function whileHeld(sql: string, id: string, work: () => Promise<unknown>): Promise<boolean> {
    const c = await pool.connect();
    let held = true;
    try {
      await c.query("begin");
      await c.query(sql, [id]);
      const done = work().then(() => held);
      const through = await Promise.race([done, new Promise<boolean>((r) => setTimeout(() => r(false), 700))]);
      held = false;
      await c.query("commit");
      await done;
      return through;
    } finally { c.release(); }
  }

  it("what another server holds is passed over: no event is read twice, no step is done twice", async () => {
    const o = await order();
    const e = (await one(o.id, "order.created"))[0]!;
    expect(await whileHeld("select 1 from outbox_events where id = $1 for update", e.id, () => log.accept(ORG))).toBe(true);
    expect((await one(o.id, "order.created"))[0]!.published_at).toBeNull();
    await live({ type: "order_created" }, [node("w", "wait", { minutes: 60 }), NOTE], [["t", "next", "w"], ["w", "next", "n"]]);
    await pass();
    const run = (await runOf(o.id))!;
    await db.query("update flow_runs set resume_at = now() - interval '1 minute' where id = $1", [run.id]);
    expect(await whileHeld("select 1 from flow_runs where id = $1 for update", run.id, pass)).toBe(true);
    expect((await runOf(o.id))!.status).toBe("waiting");
    await pass();
    expect((await runOf(o.id))!.status).toBe("completed");
  });

  it("a call is asked for only after whoever is changing the order is done", async () => {
    const o = await order();
    let r: unknown;
    expect(await whileHeld("update orders set status = 'cancelled' where id = $1", o.id, async () => { r = await ports.openCall(ORG, o.id); })).toBe(false);
    expect(r).toEqual({ ok: false, reason: "order_not_waiting" });
    expect(await count("cod_tasks", o.id)).toBe(0);
  });

  it("nobody is told old news: a call already made, a refund refused since, a rest that was paid", async () => {
    const say = [node("m", "message", { text: "We will call you today" })];
    await live({ type: "call_opened" }, say);
    await live({ type: "refund_status", is: "pending_approval" }, say);
    await live({ type: "payment_partial" }, say);
    const [called, refunded, paid] = [await order({ task: true }), await order({ status: "delivered" }), await order({ status: "delivered" })];
    await db.query("update orders set status = 'delivered' where id = $1", [called.id]);
    const r = await returns.requestRefund(ORG, { orderId: refunded.id, amountMinor: 100 }, null);
    await returns.rejectRefund(ORG, r.id);
    await collect(paid.id, 5_000);
    await collect(paid.id);
    expect((await pass()).started).toBe(3);
    for (const o of [called, refunded, paid]) expect(await runOf(o.id)).toMatchObject({ status: "cancelled", errorCode: "order_moved" });
    expect(sent).toHaveLength(0);
    // While it is still true it is told.
    await order({ task: true });
    const part = await order({ status: "delivered" });
    await collect(part.id, 5_000);
    await pass();
    expect(sent).toHaveLength(2);
  });

  it("what a run leaves to people when it ends is on record as its doing", async () => {
    const o = await order({ task: true });
    await live({ type: "order_created" }, [node("w", "wait", { minutes: 60 }), node("m", "message", { text: "Hi" })], [["t", "next", "w"], ["w", "next", "m"]]);
    await pass();
    const run = (await runOf(o.id))!;
    await db.query("update flow_runs set asked_at = now(), status = 'running', claimed_at = now() - interval '1 hour' where id = $1", [run.id]);
    await pass();
    expect((await runOf(o.id))!.errorCode).toBe("cut_off");
    expect((await one(o.id, "call_task.status_changed")).at(-1)).toMatchObject({ causation_id: run.id, payload: { to: "needs_agent" } });
  });

  it("no business reads or reopens another's event", async () => {
    const o = await order();
    await log.accept();
    const graph = eventsSql(node("t", "trigger", { type: "order_created" }))!;
    expect((await db.query(graph, [ORG, ""])).rows.map((x) => x.order_id)).toContain(o.id);
    expect((await db.query(graph, [OTHER, ""])).rows).toEqual([]);
    const e = (await one(o.id, "order.created"))[0]!;
    await db.query("update outbox_events set refused = 'bad_payload', published_at = null where id = $1", [e.id]);
    expect(await log.again(OTHER, e.id)).toBe(false);
    expect((await one(o.id, "order.created"))[0]!.refused).toBe("bad_payload");
    expect(await log.again(ORG, e.id)).toBe(true);
  });

  it("returns: a refused parcel is no customer's return, and no message goes out once the return went on", async () => {
    await live({ type: "return_status", is: "received" }, [NOTE]);
    const refused = await order({ status: "returned_to_sender" });
    await returns.receiveRefused(ORG, refused.id);
    await db.query("insert into returns (organization_id, order_id, reason_code, status, kind) values ($1, $2, 'refused', 'approved', 'refused')", [ORG, (await order({ status: "returned_to_sender" })).id]);
    await db.query("update returns set status = 'received' where organization_id = $1 and kind = 'refused' and status = 'approved'", [ORG]);
    expect((await pass()).started).toBe(0);
    await live({ type: "return_status", is: "approved" }, [node("m", "message", { text: "Send it back" })]);
    const o = await order({ status: "delivered" });
    await back(o, 1);
    await pass();
    expect((await flows.runs(ORG, { orderId: o.id })).runs.map((r) => r.status).sort()).toEqual(["cancelled", "completed"]);
    expect(sent).toHaveLength(0);
  });

  it("[transient failure] a pass that broke down loses nothing: the events wait on the log", async () => {
    await live({ type: "order_status", is: "validated" }, [NOTE]);
    const o = await order();
    await event(o.id, "validated");
    const broken = new OperixPool({ connectionString: databaseUrl });
    await broken.end();
    await expect(new FlowRunner({ pool: broken, messenger, words: flowWords, clock, ports }).runFor(ORG)).rejects.toThrow();
    expect((await one(o.id, "order.status_changed"))[0]!.published_at).toBeNull();
    expect((await pass()).started).toBe(1);
  });

  it("a flow that stops can't touch another's calls: open questions go to people through the call centre", async () => {
    const o = await order({ task: true });
    const f = await live({ type: "order_created" }, [node("w", "wait", { minutes: 60 })]);
    await pass();
    await db.query("update flow_runs set asked_at = now() where order_id = $1", [o.id]);
    await flows.stop(ORG, { flowId: f });
    expect((await db.query("select status from cod_tasks where order_id = $1", [o.id])).rows[0].status).toBe("needs_agent");
  });

  it("[large volume] a day's import of 6,000 orders is read in order, without a run too many", async () => {
    const f = await live({ type: "order_status", is: "validated" }, [NOTE]);
    const customer = (await order({ org: ORG })).customer;
    await db.query(`with o as (insert into orders (organization_id, order_number, customer_id, status, currency, subtotal_minor, total_minor, created_at)
        select $1, 'BULK-' || g, $2, 'delivered', 'EGP', 100, 100, now() - interval '40 days' from generate_series(1, 6000) g returning id)
      insert into order_events (organization_id, order_id, event_type, to_status, created_at) select $1, id, 'status_changed', 'validated', now() - interval '40 days' from o`, [ORG, customer]);
    const o = await order();
    await event(o.id, "validated");
    const began = Date.now();
    // Oldest first, so the newest may need a second pass.
    const started = (await pass()).started + (await pass()).started;
    expect(started).toBe(1);
    expect(await runOf(o.id)).not.toBeNull();
    expect(Date.now() - began).toBeLessThan(20_000);
    expect(Number((await db.query("select count(*) as n from outbox_events where organization_id = $1 and published_at is null and refused is null", [ORG])).rows[0].n)).toBe(0);
    expect(Number((await db.query("select count(*) as n from flow_runs where flow_id = $1", [f])).rows[0].n)).toBe(1);
  }, 40_000);
});
