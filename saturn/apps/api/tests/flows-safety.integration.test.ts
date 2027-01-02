import { createHmac, randomBytes, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import type { FlowEdge, FlowGraph, FlowNode, TriggerConfig } from "@saturn/contracts";
import Fastify from "fastify";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { ApprovalService } from "../src/contexts/automation/approvals/service";
import { OfferService } from "../src/contexts/automation/flows/offers";
import { FlowRunner } from "../src/contexts/automation/flows/runner";
import { FlowService } from "../src/contexts/automation/flows/service";
import { TagRuleService } from "../src/contexts/automation/flows/tag-rules";
import { mayTell, notTold } from "../src/contexts/automation/recipes/once-per-event";
import { RecipeService } from "../src/contexts/automation/recipes/service";
import { PgShipmentStore } from "../src/contexts/fulfillment/shipments/pg-store";
import { MarketingGate } from "../src/contexts/integration/connections/marketing-gate";
import { MessageLog } from "../src/contexts/integration/connections/message-log";
import { OrgMessenger } from "../src/contexts/integration/connections/messaging";
import { WhatsAppGateway } from "../src/contexts/integration/whatsapp/gateway";
import { WhatsAppInbound } from "../src/contexts/integration/whatsapp/inbound";
import { registerConnectionRoutes } from "../src/contexts/integration/connections/routes";
import { ConnectionService } from "../src/contexts/integration/connections/service";
import { SecretVault } from "../src/contexts/integration/connections/vault";
import { BostaClient } from "../src/contexts/integration/integrations/bosta/client";
import { BostaService } from "../src/contexts/integration/integrations/bosta/service";
import { TenantSettingsService } from "../src/contexts/platform/settings/service";
import { CallQueueService } from "../src/contexts/sales/confirmations/queue-service";
import { ConfirmationService } from "../src/contexts/sales/confirmations/service";
import { cancelGate, CancellationService, type ShopifyOrderNow } from "../src/contexts/sales/orders/cancellation-service";
import { OrderLifecycleService } from "../src/contexts/sales/orders/lifecycle-service";
import { PgExceptionStore } from "../src/contexts/sales/orders/pg-exception-store";
import { PgOrderEventStore } from "../src/contexts/sales/orders/pg-order-event-store";
import { PgOrderStore } from "../src/contexts/sales/orders/pg-store";
import { OrderTagService } from "../src/contexts/sales/orders/tag-service";
import { CodService } from "../src/contexts/sales/risk/service";
import { runAsServer } from "../src/infrastructure/supabase/request-context";
import { ThreadKeeper } from "../src/contexts/support/conversations/thread-keeper";
import { InboxService } from "../src/contexts/support/inbox/service";
import { ReturnsService } from "../src/contexts/fulfillment/returns/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { flowPorts, flowWords, watchPorts } from "../src/operations/flow-ports";
import { flowReply } from "../src/operations/register";
import { addTestMember, removeTestMembers } from "./helpers/act-as";

/**
 * What must never go wrong with automation flows, whatever the providers do.
 * Real HTTP servers play Meta, Telegram and Bosta, so connections are really
 * cut and answers really late, and customers' messages come in by the signed
 * webhook. This proves SATURN's side only: how the real services behave is
 * not known from here.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const ORG = "00000000-0000-4000-8000-0000000f2001";
type Mode = "ok" | "slow" | "cut-after" | "502-bare" | "html-200" | "no-id" | "limit" | "refuse";

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("automation flows, whatever goes wrong", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const db = new Client({ connectionString: databaseUrl });
  const connections = new ConnectionService({ pool, vault: new SecretVault({ key: randomBytes(32).toString("base64") }) });
  /** What the provider took, whatever it answered: this is what customers get. */
  const taken: { to: string; id: string; body: Record<string, any> }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  let meta: Server; let bosta: Server; let metaUrl = ""; let bostaUrl = "";
  let mode: Mode = "ok";
  let bostaMode: Mode = "ok";
  let parcels: { _id: string; trackingNumber: string; businessReference: string; createdAt: string; state: { code: number; value: string } }[] = [];
  let bostaCalls = 0;
  /** Runs while the provider has the message and has not answered yet. */
  let during: (() => Promise<unknown>) | null = null;
  let shopify: () => ShopifyOrderNow | null = () => null;

  const json = (res: ServerResponse, status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  const read = (req: IncomingMessage) => new Promise<Record<string, any>>((r) => { let s = ""; req.on("data", (c) => (s += c)); req.on("end", () => r(JSON.parse(s || "{}"))); }); // eslint-disable-line @typescript-eslint/no-explicit-any
  /** After the work is done: how the answer gets lost. */
  const answer = async (req: IncomingMessage, res: ServerResponse, how: Mode, good: unknown) => {
    if (how === "cut-after") return req.socket.destroy();
    if (how === "slow") { await new Promise((r) => setTimeout(r, 700)); return json(res, 200, good); }
    if (how === "502-bare") { res.writeHead(502); return res.end(); }
    if (how === "html-200") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<html>"); }
    if (how === "no-id") return json(res, 200, { success: true, data: {} });
    return json(res, 200, good);
  };

  const clock = { now: () => new Date() };
  const messageLog = new MessageLog(pool);
  const marketing = new MarketingGate(pool);
  // The real sender with its real reading of answers; only the address and the patience differ.
  const messenger = new OrgMessenger(connections, (url, init) =>
    fetch(url.replace(/^https:\/\/[^/]+/, metaUrl), { ...init, signal: AbortSignal.timeout(300) }), messageLog, marketing);
  const settings = new TenantSettingsService(pool);
  const exceptions = new PgExceptionStore(pool);
  const lifecycle = new OrderLifecycleService({
    store: new PgOrderStore(pool), stock: { releaseForOrder: async () => 0, fulfillForOrder: async () => 0 } as never, cancelGate: cancelGate(pool),
  });
  const cancellations = new CancellationService({ pool, lifecycle, approvals: new ApprovalService(pool), shopifyNow: async () => shopify() });
  const confirmations = new ConfirmationService({ releaseStock: async () => 0, pool, cod: new CodService({ pool, clock }), lifecycle, cancellations, exceptions, messenger, clock });
  const courier = new BostaService(pool, new PgShipmentStore(pool),
    { transition: (t: string, id: string, status: string) => db.query("update orders set status = $3 where organization_id = $1 and id = $2", [t, id, status]) } as never,
    (key) => new BostaClient(key, bostaUrl, ((u: string, init: RequestInit) => fetch(u, { ...init, signal: AbortSignal.timeout(300) })) as typeof fetch));
  const portDeps = { pool, confirmations, queue: new CallQueueService(pool), cancellations, lifecycle, exceptions, tickets: new InboxService({ pool, clock }), chats: new ThreadKeeper({ pool, clock: { now: () => new Date() }, changed: () => undefined }), returns: new ReturnsService({ pool, clock, stock: {} as never }), tags: new OrderTagService(pool), notes: new PgOrderEventStore(pool), clock, bosta: courier };
  const runnerWith = (more: object = {}) => new FlowRunner({ pool, messenger, words: flowWords, clock, ports: flowPorts(portDeps), ...more });
  const runner = runnerWith();
  const flows = new FlowService(pool, watchPorts(exceptions));
  const offers = new OfferService(pool);
  const recipeNow = new Date("2026-12-01T10:00:00Z");
  const recipes = new RecipeService({ pool, messenger, settings, clock: { now: () => recipeNow } });
  const web = Fastify();
  let connectionId = "";

  let n = 0;
  async function order(o: { status?: string; phone?: string; task?: boolean; method?: string; sku?: string; age?: string } = {}) {
    const phone = o.phone ?? `+2011${String(10_000_000 + ++n)}`;
    const customer = (await db.query("insert into customers (organization_id, phone, full_name) values ($1, $2, 'Mona Ali') on conflict (organization_id, phone) do update set full_name = excluded.full_name returning id", [ORG, phone])).rows[0].id as string;
    const id = randomUUID();
    const address = (await db.query("insert into addresses (organization_id, customer_id, line1, city, governorate_code) values ($1, $2, '12 Example Street, floor 3', 'Nasr City', 'CAI') returning id", [ORG, customer])).rows[0].id;
    await db.query("insert into orders (id, organization_id, order_number, customer_id, address_id, status, subtotal_minor, total_minor, created_at) values ($1, $2, $3, $4, $5, $6, 35000, 35000, now() - $7::interval)",
      [id, ORG, `FS-${id.slice(0, 13)}`, customer, address, o.status ?? "validated", o.age ?? "0"]);
    await db.query("insert into payments (organization_id, order_id, method, amount_minor, currency, status) values ($1, $2, $3, 35000, 'EGP', 'pending')", [ORG, id, o.method ?? "cod"]);
    if (o.sku) await db.query("insert into order_lines (organization_id, order_id, variant_id, sku, quantity, unit_price_minor, currency) select $1, $2, id, sku, 1, 35000, 'EGP' from variants where organization_id = $1 and sku = $3", [ORG, id, o.sku]);
    if (o.task !== false) await db.query("insert into cod_tasks (organization_id, order_id, channel, status, due_at, created_at) values ($1, $2, 'whatsapp', 'pending', now() + interval '1 day', now() - interval '5 minutes')", [ORG, id]);
    return { id, phone, customer };
  }
  const event = (orderId: string, to = "validated", at = "0") =>
    db.query("insert into order_events (organization_id, order_id, event_type, to_status, actor_type, created_at) values ($1, $2, 'status_changed', $3, 'system', now() - $4::interval)", [ORG, orderId, to, at]);
  const node = (id: string, kind: FlowNode["kind"], config: FlowNode["config"] = {}): FlowNode => ({ id, kind, config });
  const drawing = (steps: FlowNode[], edges: [string, string, string][], trigger: TriggerConfig = { type: "order_status", is: "validated" }): FlowGraph =>
    ({ nodes: [node("t", "trigger", trigger), ...steps], edges: edges.map(([from, exit, to]): FlowEdge => ({ from, exit, to })), anyHour: true });
  async function live(...of: Parameters<typeof drawing>) {
    const f = await flows.create(ORG, null, { name: `Flow ${randomUUID().slice(0, 5)}`, graph: drawing(...of) });
    await flows.publish(ORG, null, f.id);
    return f.id;
  }
  const change = async (id: string, graph: FlowGraph) => {
    await flows.save(ORG, null, id, { name: "Changed", graph, from: (await flows.get(ORG, id)).latestVersion });
    await flows.publish(ORG, null, id);
  };
  const runOf = async (orderId: string) => { const [r] = (await flows.runs(ORG, { orderId })).runs; return r ? flows.run(ORG, r.id) : null; };
  const path = async (orderId: string) => (await runOf(orderId))?.steps.map((s) => `${s.nodeId}:${s.exit ?? s.status}`).join(" ");
  const statusOf = async (id: string) => (await db.query("select status from orders where id = $1", [id])).rows[0].status as string;
  const taskOf = async (id: string) => (await db.query("select status from cod_tasks where order_id = $1", [id])).rows[0].status as string;
  const problems = async (id: string) => (await db.query("select reason_code from exceptions where order_id = $1 order by created_at", [id])).rows.map((r) => r.reason_code as string);
  const due = (orderId: string) => db.query("update flow_runs set resume_at = now() where order_id = $1", [orderId]);
  const got = (phone: string) => taken.filter((t) => t.to === phone);
  const choiceIds = (phone: string) => {
    const { action } = got(phone).at(-1)!.body.interactive;
    return ((action.buttons as { reply: { id: string } }[] | undefined)?.map((b) => b.reply) ?? action.sections[0].rows as { id: string }[]).map((x) => x.id);
  };
  const usual = () => confirmations.runFollowUps({ firstDelayMinutes: -1 });

  /** A customer's message or a report, as Meta sends it: signed, over the webhook. */
  const hook = async (value: unknown, secret = "sec") => {
    const payload = JSON.stringify({ entry: [{ changes: [{ value }] }] });
    const r = await web.inject({ method: "POST", url: `/v1/webhooks/connections/${connectionId}`, payload,
      headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(payload).digest("hex")}` } });
    await new Promise((res) => setTimeout(res, 20));
    await runner.runDue(ORG);
    // The webhook starts a pass of its own; an answer it has in hand is not ours to carry on.
    for (let i = 0; i < 40; i++) {
      const inHand = await db.query("select 1 from flow_runs where organization_id = $1 and status = 'running' and answer is not null", [ORG]);
      if (!inHand.rowCount) break;
      await new Promise((res) => setTimeout(res, 25));
    }
    return r.statusCode;
  };
  const says = (from: string, text: string, o: { id?: string; quotes?: string } = {}) =>
    hook({ messages: [{ from: from.slice(1), id: o.id ?? `in.${randomUUID()}`, type: "text", text: { body: text }, ...(o.quotes ? { context: { id: o.quotes } } : {}) }] });
  const taps = (from: string, choiceId: string, id = `in.${randomUUID()}`) =>
    hook({ messages: [{ from: from.slice(1), id, type: "interactive", interactive: { button_reply: { id: choiceId, title: "x" } } }] });

  const CONFIRM = node("q", "ask", {
    text: "طلبك {order}، نأكد؟", question: "choices", minutes: 60,
    choices: [{ id: "c1", title: "تأكيد", means: "confirm" }, { id: "c2", title: "إلغاء", means: "cancel" }, { id: "c3", title: "كلموني", means: "nothing" }],
  });
  const GIFT = node("q", "ask", { text: "نغلفه هدية؟", question: "choices", minutes: 60, choices: [{ id: "c1", title: "أيوه", means: "nothing" }, { id: "c2", title: "لأ", means: "nothing" }] });
  const offer = async (message = "Add {product} for {price}?") => {
    const variant = (await db.query("select id from variants where organization_id = $1 and sku = 'SOCKS'", [ORG])).rows[0].id;
    return (await offers.save(ORG, null, null, { name: "Socks", variantId: variant, priceMinor: 9900, message })).offer.id;
  };

  beforeAll(async () => {
    await db.connect();
    await db.query("delete from organizations where id = $1", [ORG]);
    await db.query("insert into organizations (id, slug, name) values ($1, 'fl-safety', 'FS')", [ORG]);
    meta = createServer((req, res) => void (async () => {
      const body = await read(req);
      if (mode === "limit") return json(res, 429, { error: { code: 130429, message: "slow down" } });
      if (mode === "refuse") return json(res, 400, { error: { code: 131026, message: "undeliverable" } });
      const id = `wamid.${randomUUID()}`;
      taken.push({ to: String(body.to ?? "team"), id, body });
      const work = during; during = null;
      await work?.();
      await answer(req, res, mode, { messages: [{ id }], ok: true });
    })());
    bosta = createServer((req, res) => void (async () => {
      const body = await read(req);
      if (req.url?.startsWith("/api/v2/deliveries/search")) return json(res, 200, { success: true, data: { deliveries: [] } });
      if (req.method !== "POST") return json(res, 400, { success: false, message: "Delivery not found." });
      bostaCalls++;
      if (bostaMode === "refuse") return json(res, 400, { success: false, message: "City Not Found" });
      const p = { _id: randomUUID(), trackingNumber: String(900000 + bostaCalls), businessReference: String(body.businessReference), createdAt: new Date().toISOString(), state: { code: 10, value: "x" } };
      parcels.push(p);
      await answer(req, res, bostaMode, { success: true, data: p });
    })());
    for (const s of [meta, bosta]) await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    [metaUrl, bostaUrl] = [meta, bosta].map((s) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`) as [string, string];
    connectionId = (await connections.create(ORG, null, { provider: "whatsapp_cloud", values: { phone_number_id: "111", access_token: "tok", app_secret: "sec" } })).id;
    await connections.create(ORG, null, { provider: "telegram", values: { bot_token: "1:A", chat_id: "-1" } });
    await db.query("insert into bosta_connections (organization_id, api_key, webhook_secret, active) values ($1, 'k', 's', true)", [ORG]);
    for (const sku of ["SHIRT", "SOCKS"]) {
      const p = (await db.query("insert into products (organization_id, name_ar, name_en, status) values ($1, $2, $2, 'active') returning id", [ORG, sku])).rows[0].id;
      await db.query("insert into variants (organization_id, product_id, sku, price_minor) values ($1, $2, $3, 20000)", [ORG, p, sku]);
    }
    web.addContentTypeParser("application/json", { parseAs: "string" }, (req, body, done) => { (req as { rawBody?: string }).rawBody = body as string; done(null, JSON.parse(body as string)); });
    const audit = { record: async () => undefined } as never;
    registerConnectionRoutes(web, {
      connections, gateway: new WhatsAppGateway({ connections }), requestAuth: { authenticate: async () => null } as never, audit,
      inbound: new WhatsAppInbound({ audit, connections, confirmations, messageLog, marketing, automationReply: flowReply(runner) }),
    });
    await web.ready();
  });
  beforeEach(async () => {
    await db.query("delete from flows where organization_id = $1", [ORG]);
    await db.query("delete from cod_tasks where organization_id = $1", [ORG]);
    await db.query("update organizations set access_policy = 'current' where id = $1", [ORG]);
    await recipes.saveSettings(ORG, { lang: "ar", recipes: {} });
    taken.length = 0; parcels = []; bostaCalls = 0; mode = "ok"; bostaMode = "ok"; during = null; shopify = () => null;
  });
  afterAll(async () => {
    await web.close();
    await removeTestMembers(db);
    await db.query("delete from organizations where id = $1", [ORG]);
    await db.end();
    await pool.end();
    meta.close(); bosta.close();
  });

  /* ── 0. Who may be written to, and what is still news ─────────────── */

  it.each(["الغاء الاشتراك", "مش عايز رسايل", "No more messages"])("'%s' to an open question: the order stays, and no offer reaches this number again", async (words) => {
    const o = await order({ sku: "SHIRT" });
    await usual();
    expect(await says(o.phone, words, { id: `stop.${words}` })).toBe(200);
    expect(await says(o.phone, words, { id: `stop.${words}` })).toBe(200);
    expect([await statusOf(o.id), await taskOf(o.id)]).toEqual(["validated", "needs_agent"]);
    expect((await db.query("select count(*)::int as n from marketing_opt_outs where organization_id = $1 and phone = $2", [ORG, o.phone])).rows[0].n).toBe(1);
    await live([node("m", "message", { text: "20% off", marketing: true }), node("u", "upsell", { offerId: await offer(), minutes: 60 }), node("n", "message", { text: "Your order is ready" })],
      [["t", "next", "m"], ["m", "failed", "u"], ["u", "not_eligible", "n"]]);
    await event(o.id);
    await runner.runFor(ORG);
    expect(await path(o.id)).toBe("t:next m:failed u:not_eligible n:sent");
    expect(got(o.phone).slice(1).map((m) => m.body.text?.body)).toEqual(["Your order is ready"]);
    // Asked again by the customer: a person wrote it down, and the latest word counts.
    await db.query("insert into consents (organization_id, customer_id, channel, purpose, granted, source) values ($1, $2, 'whatsapp', 'marketing', true, 'call')", [ORG, o.customer]);
    expect(await marketing.take(ORG, o.phone, "test")).toHaveProperty("id");
  });

  it("two offers in a day are one too many, also at the same moment; one that failed for certain does not count", async () => {
    const phone = "+201112223344";
    mode = "refuse";
    await expect(messenger.send(ORG, { to: phone, body: "Sale", purpose: "marketing" })).rejects.toMatchObject({ providerCode: "131026" });
    mode = "ok";
    const all = await Promise.allSettled([1, 2, 3].map(() => messenger.send(ORG, { to: phone, body: "Sale", purpose: "marketing" })));
    expect(all.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(all.flatMap((r) => (r.status === "rejected" ? [(r.reason as { providerCode: string }).providerCode] : []))).toEqual(["marketing_limit", "marketing_limit"]);
    expect(got(phone)).toHaveLength(1);
  });

  it("news that is over is not told in the morning, but what was drawn for later is", async () => {
    await live([node("m", "message", { text: "Arriving today" })], [["t", "next", "m"]], { type: "order_status", is: "out_for_delivery" });
    await live([node("w", "wait", { minutes: 60 }), node("m", "message", { text: "How was it?" })], [["t", "next", "w"], ["w", "next", "m"]], { type: "order_status", is: "shipped" });
    const o = await order({ status: "delivered", task: false });
    await event(o.id, "out_for_delivery");
    await event(o.id, "shipped");
    await runner.runFor(ORG);
    await due(o.id);
    await runner.runDue(ORG);
    expect(got(o.phone).map((m) => m.body.text.body)).toEqual(["How was it?"]);
    expect((await flows.runs(ORG, { orderId: o.id })).runs.map((r) => r.errorCode ?? "").sort()).toEqual(["", "order_moved"]);
  });

  it("what starts a parcel's or a return's flow: only what is really new and asked for", async () => {
    await live([node("m", "message", { text: "created" })], [["t", "next", "m"]], { type: "shipment_created", is: "" });
    await live([node("m", "message", { text: "moving" })], [["t", "next", "m"]], { type: "shipment_status", is: "in_transit", oncePerOrder: false });
    await live([node("m", "message", { text: "return" })], [["t", "next", "m"]], { type: "return_requested" });
    await live([node("m", "message", { text: "new" })], [["t", "next", "m"]], { type: "order_created", is: "" });
    const parcel = async (o: { id: string }, method: string, events: [string, string][]) => {
      const id = (await db.query("insert into shipments (organization_id, order_id, carrier, tracking_number, status, link_method) values ($1, $2, 'bosta', $3, 'in_transit', $4) returning id", [ORG, o.id, randomUUID().slice(0, 12), method])).rows[0].id;
      for (const [status, ago] of events) await db.query("insert into shipment_events (organization_id, shipment_id, carrier_status, status, occurred_at) values ($1, $2, 'x', $3, now() - $4::interval)", [ORG, id, status, ago]);
    };
    const make = () => order({ status: "shipped", task: false });
    const [fresh, late, byHand, back, asked, gone] = [await make(), await make(), await make(), await make(), await make(), await order({ status: "cancelled", task: false })];
    await parcel(fresh, "reference", [["label_created", "3 hours"], ["in_transit", "2 hours"], ["in_transit", "1 hour"]]);
    await parcel(late, "reference", [["label_created", "6 days"], ["in_transit", "5 days"]]);
    await parcel(byHand, "manual", []);
    await db.query("insert into returns (organization_id, order_id, status, reason_code, kind) values ($1, $2, 'received', 'refused', 'refused')", [ORG, back.id]);
    await db.query("insert into returns (organization_id, order_id, status, reason_code) values ($1, $2, 'requested', 'size')", [ORG, asked.id]);
    await db.query("update flows set published_at = now() - interval '10 days' where organization_id = $1", [ORG]);
    await runner.runFor(ORG);
    const texts = (o: { phone: string }) => got(o.phone).map((m) => m.body.text.body).filter((t) => t !== "new").sort();
    expect([texts(fresh), texts(late), texts(byHand), texts(back), texts(asked)]).toEqual([["created", "moving"], [], [], [], ["return"]]);
    expect(got(gone.phone)).toEqual([]);
    expect(got(asked.phone).map((m) => m.body.text.body)).toContain("new");
  });

  it("no clear answer: a person is asked once, and what they found out decides", async () => {
    await live([node("m", "message", { text: "Hello" }), node("b", "message", { text: "Then" })], [["t", "next", "m"], ["m", "sent", "b"]]);
    const [came, lost] = [await order(), await order()];
    for (const o of [came, lost]) await event(o.id);
    mode = "cut-after";
    await runner.runFor(ORG);
    mode = "ok";
    for (const o of [came, lost]) expect(await problems(o.id)).toEqual(["FLOW_UNCLEAR"]);
    await expect(flows.settle(ORG, (await runOf(came.id))!.id, "perhaps")).rejects.toMatchObject({ code: "flow-settle" });
    await flows.settle(ORG, (await runOf(came.id))!.id, "arrived");
    await flows.settle(ORG, (await runOf(lost.id))!.id, "closed");
    await runner.runDue(ORG);
    expect(got(came.phone).map((m) => m.body.text.body)).toEqual(["Hello", "Then"]);
    expect(got(lost.phone)).toHaveLength(1);
    expect(await runOf(lost.id)).toMatchObject({ status: "failed", errorCode: "settled" });
    // "Close without repeating" is not undone by one careless click.
    await expect(flows.retry(ORG, (await runOf(lost.id))!.id, { version: "same" })).rejects.toThrow();
    expect((await db.query("select count(*)::int as n from exceptions where organization_id = $1 and reason_code = 'FLOW_UNCLEAR' and status = 'open' and order_id = any($2)", [ORG, [came.id, lost.id]])).rows[0].n).toBe(0);
    await expect(flows.settle(ORG, (await runOf(lost.id))!.id, "arrived")).rejects.toMatchObject({ code: "flow-run-state" });
  });

  it("a provider that stops answering is left alone after three, and the other orders wait unharmed", async () => {
    const other = runnerWith();
    await live([node("m", "message", { text: "Hello" })], [["t", "next", "m"]]);
    const all = [];
    for (let i = 0; i < 6; i++) { const o = await order(); await event(o.id); all.push(o); }
    mode = "cut-after";
    await other.runFor(ORG);
    await other.runFor(ORG);
    mode = "ok";
    expect(taken).toHaveLength(3);
    await runner.runFor(ORG);
    for (const o of all) expect(got(o.phone)).toHaveLength(1);
  });

  it("one flow that breaks down does not hold up the others", async () => {
    const broken = await live([node("m", "message", { text: "Bad" })], [["t", "next", "m"]]);
    await live([node("m", "message", { text: "Good" })], [["t", "next", "m"]]);
    await db.query("update flow_versions set graph = '{\"nodes\": 5}'::jsonb where flow_id = $1", [broken]);
    const o = await order();
    await event(o.id);
    const faults: unknown[] = [];
    await runner.runFor(ORG, (e) => faults.push(e));
    expect(faults).toHaveLength(1);
    expect(got(o.phone).map((m) => m.body.text.body)).toEqual(["Good"]);
  });

  it("resuming brings back the version that was live, and publishing only what the person has read", async () => {
    const id = await live([node("m", "message", { text: "One" })], [["t", "next", "m"]]);
    await flows.setStatus(ORG, id, "paused");
    await flows.save(ORG, null, id, { name: "Half", graph: drawing([node("m", "message", { text: "Two" })], [["t", "next", "m"]]), from: 1 });
    await expect(flows.publish(ORG, null, id, 1)).rejects.toMatchObject({ code: "flow-changed" });
    expect(await flows.resume(ORG, null, id)).toMatchObject({ status: "published", liveVersion: 1, latestVersion: 2 });
    await expect(flows.resume(ORG, null, id)).rejects.toMatchObject({ code: "flow-state" });
    const o = await order();
    await event(o.id);
    await runner.runFor(ORG);
    expect(got(o.phone).map((m) => m.body.text.body)).toEqual(["One"]);
    expect(await flows.publish(ORG, null, id, 2)).toMatchObject({ liveVersion: 2 });
  });

  /* ── 1. The provider took it, and its answer was lost ─────────────── */

  it.each<Mode>(["slow", "cut-after", "502-bare", "html-200", "no-id"])("a message taken by the provider with the answer lost (%s) is never sent again by itself", async (bad) => {
    await live([node("m", "message", { text: "Hello" }), node("b", "message", { text: "Plan B" })], [["t", "next", "m"], ["m", "failed", "b"]]);
    const o = await order();
    await event(o.id);
    mode = bad;
    await runner.runFor(ORG);
    mode = "ok";
    for (let i = 0; i < 3; i++) { await due(o.id); await runner.runFor(ORG); }
    expect(got(o.phone)).toHaveLength(1);
    const run = (await runOf(o.id))!;
    expect([run.status, run.errorCode]).toEqual(["failed", "no_answer"]);
    await expect(flows.retry(ORG, run.id, {})).rejects.toMatchObject({ code: "flow-may-repeat" });
  });

  it.each<Mode>(["slow", "cut-after", "502-bare"])("a question with the answer lost (%s): asked once, a person calls, and the customer's tap still counts", async (bad) => {
    await live([CONFIRM], [["t", "next", "q"]]);
    const o = await order();
    await event(o.id);
    mode = bad;
    await runner.runFor(ORG);
    mode = "ok";
    await usual();
    await runner.runFor(ORG);
    expect(got(o.phone)).toHaveLength(1);
    expect(await taskOf(o.id)).toBe("needs_agent");
    await taps(o.phone, choiceIds(o.phone)[0]!);
    expect(await statusOf(o.id)).toBe("confirmed");
  });

  it("a clear refusal is not 'perhaps asked': the usual question goes out", async () => {
    await live([CONFIRM], [["t", "next", "q"]]);
    const o = await order();
    await event(o.id);
    mode = "refuse";
    await runner.runFor(ORG);
    expect(await runOf(o.id)).toMatchObject({ status: "failed", errorCode: "131026" });
    mode = "ok";
    await usual();
    expect(got(o.phone)).toHaveLength(1);
    expect(got(o.phone)[0]!.body.interactive.action.buttons[0].reply.id).toMatch(/^cod_confirm:/);
  });

  it("the server dies, or a person stops the run, while the question is on its way: no second question, and a person is told", async () => {
    await live([CONFIRM], [["t", "next", "q"]]);
    const [died, stopped] = [await order(), await order()];
    await event(died.id);
    // Another server finds the run abandoned while this one still waits for the provider.
    during = () => db.query("update flow_runs set claimed_at = now() - interval '11 minutes' where order_id = $1", [died.id]);
    await runner.runFor(ORG);
    await runner.runFor(ORG);
    expect(await runOf(died.id)).toMatchObject({ status: "failed", errorCode: "cut_off" });
    await event(stopped.id);
    during = async () => flows.stop(ORG, { runId: (await runOf(stopped.id))!.id });
    await runner.runFor(ORG);
    await runner.runFor(ORG);
    expect(await runOf(stopped.id)).toMatchObject({ status: "cancelled", errorCode: "stopped" });
    await usual();
    for (const o of [died, stopped]) {
      expect(got(o.phone)).toHaveLength(1);
      expect(await taskOf(o.id)).toBe("needs_agent");
    }
  });

  it("a fault on our side after the offer went out doesn't send it again, nor the plan for a failure", async () => {
    const id = await offer();
    await live([node("u", "upsell", { offerId: id, minutes: 60 }), node("b", "message", { text: "Plan B" })], [["t", "next", "u"], ["u", "failed", "b"]]);
    const o = await order({ sku: "SHIRT" });
    await event(o.id);
    const broken = new OrgMessenger(connections, async (url, init) => fetch(url.replace(/^https:\/\/[^/]+/, metaUrl), init as RequestInit), { accepted: async () => undefined }, marketing);
    const send = broken.send.bind(broken);
    broken.send = async (...a) => { await send(...a); throw new TypeError("a bug of ours"); };
    await runnerWith({ messenger: broken }).runFor(ORG);
    expect(got(o.phone)).toHaveLength(1);
    const run = (await runOf(o.id))!;
    expect([run.errorCode, run.steps.at(-1)!.nodeId]).toEqual(["no_answer", "u"]);
    await expect(flows.retry(ORG, run.id, {})).rejects.toMatchObject({ code: "flow-may-repeat" });
    // It is in their hands: a "yes" reaches a person.
    await taps(o.phone, choiceIds(o.phone)[0]!);
    expect(await problems(o.id)).toEqual(["FLOW_UNCLEAR", "FLOW_OFFER_ACCEPTED"]);
    // Their answer shows that it arrived: nobody has to find that out any more.
    expect((await db.query("select status from exceptions where order_id = $1 and reason_code = 'FLOW_UNCLEAR'", [o.id])).rows).toEqual([{ status: "resolved" }]);
  });

  it("after a standstill of days nothing old is sent", async () => {
    await live([node("w", "wait", { minutes: 60 }), node("m", "message", { text: "Arriving today" })], [["t", "next", "w"], ["w", "next", "m"]]);
    const o = await order();
    await event(o.id);
    await runner.runFor(ORG);
    await db.query("update flow_runs set resume_at = now() - interval '4 days' where order_id = $1", [o.id]);
    await runner.runDue(ORG);
    expect(await runOf(o.id)).toMatchObject({ status: "failed", errorCode: "too_late" });
    expect(got(o.phone)).toHaveLength(0);
  });

  it("only a clear 'not now' is tried again, and gives up when it is old news", async () => {
    await live([node("m", "message", { text: "Arriving today" })], [["t", "next", "m"]]);
    const o = await order();
    await event(o.id);
    mode = "limit";
    await runner.runFor(ORG);
    expect(await runOf(o.id)).toMatchObject({ status: "waiting", waitingFor: "retry" });
    mode = "ok";
    await db.query("update flow_run_steps set started_at = now() - interval '25 hours' where status = 'waiting'");
    await due(o.id);
    await runner.runDue(ORG);
    expect(await runOf(o.id)).toMatchObject({ status: "failed", errorCode: "too_late" });
    expect(got(o.phone)).toHaveLength(0);
  });

  /* ── 2. Bosta ─────────────────────────────────────────────────────── */

  it("Bosta made the parcel but the order could not be moved on: not 'we could not ship'", async () => {
    await live([node("s", "ship"), node("m", "message", { text: "We could not ship" })], [["t", "next", "s"], ["s", "failed", "m"]], { type: "order_status", is: "confirmed" });
    const o = await order({ status: "confirmed", task: false });
    await event(o.id, "confirmed");
    const stuck = new BostaService(pool, new PgShipmentStore(pool), { transition: async () => { throw new Error("the order moved"); } } as never,
      (key) => new BostaClient(key, bostaUrl, fetch));
    await runnerWith({ ports: flowPorts({ ...portDeps, bosta: stuck }) }).runFor(ORG);
    expect([parcels.length, (await runOf(o.id))!.errorCode, got(o.phone).length]).toEqual([1, "ship_unclear", 0]);
  });

  it("without a Bosta account it is certain that nothing was made", async () => {
    await db.query("update bosta_connections set active = false where organization_id = $1", [ORG]);
    await live([node("s", "ship"), node("i", "issue", { title: "Ship by hand", hours: 4 })], [["t", "next", "s"], ["s", "failed", "i"]], { type: "order_status", is: "confirmed" });
    const o = await order({ status: "confirmed", task: false });
    await event(o.id, "confirmed");
    await runner.runFor(ORG);
    await db.query("update bosta_connections set active = true where organization_id = $1", [ORG]);
    expect(await path(o.id)).toBe("t:next s:failed i:next");
  });

  it.each<Mode>(["slow", "cut-after", "502-bare", "html-200", "no-id"])("Bosta made the parcel and its answer was lost (%s): never a second parcel, and nobody is told there is none", async (bad) => {
    await live([node("s", "ship"), node("m", "message", { text: "We could not ship" })], [["t", "next", "s"], ["s", "failed", "m"]], { type: "order_status", is: "confirmed" });
    const o = await order({ status: "confirmed", task: false });
    await event(o.id, "confirmed");
    bostaMode = bad;
    await runner.runFor(ORG);
    const run = (await runOf(o.id))!;
    expect([run.status, run.errorCode]).toEqual(["failed", "ship_unclear"]);
    bostaMode = "ok";
    await runner.runFor(ORG);
    // Even a person who tries again, twice, and hours later.
    await expect(flows.retry(ORG, run.id, {})).rejects.toMatchObject({ code: "flow-may-repeat" });
    for (const age of ["0", "3 hours"]) {
      await db.query("update shipment_requests set created_at = created_at - $2::interval where order_id = $1", [o.id, age]);
      await flows.retry(ORG, run.id, { mayRepeat: true }).catch(() => undefined);
      await runner.runDue(ORG);
    }
    expect([bostaCalls, parcels.length, got(o.phone).length]).toEqual([1, 1, 0]);
  });

  it("a clear no of Bosta goes by the 'failed' way; a good answer links the one parcel", async () => {
    await live([node("s", "ship"), node("i", "issue", { title: "Ship by hand", hours: 4 })], [["t", "next", "s"], ["s", "failed", "i"]], { type: "order_status", is: "confirmed" });
    const [no, yes] = [await order({ status: "confirmed", task: false }), await order({ status: "confirmed", task: false })];
    await event(no.id, "confirmed");
    bostaMode = "refuse";
    await runner.runFor(ORG);
    expect(await path(no.id)).toBe("t:next s:failed i:next");
    bostaMode = "ok";
    await event(yes.id, "confirmed");
    await Promise.all([runner.runFor(ORG), runnerWith().runFor(ORG)]);
    expect(await path(yes.id)).toBe("t:next s:created");
    expect(parcels).toHaveLength(1);
  });

  /* ── 3. Whose answer is it ────────────────────────────────────────── */

  it.each(["لا", "نعم", "1", "2", "الغاء", "cancel"])("typing %s to a harmless question never touches the order", async (words) => {
    await live([GIFT], [["t", "next", "q"]]);
    const o = await order();
    await event(o.id);
    await runner.runFor(ORG);
    expect(await says(o.phone, words)).toBe(200);
    expect(await statusOf(o.id)).toBe("validated");
    const answered = (await path(o.id)) === "t:next q:c2" || (await path(o.id)) === "t:next q:c1";
    // Either it was one of the answers offered, or a person reads it.
    expect(answered || (await problems(o.id)).includes("FLOW_CUSTOMER_ANSWER")).toBe(true);
  });

  it("a typed 'no' to an offer or to 'send us your address' changes no order", async () => {
    await live([node("u", "upsell", { offerId: await offer(), minutes: 60 })], [["t", "next", "u"]]);
    const a = await order({ sku: "SHIRT" });
    await event(a.id);
    await runner.runFor(ORG);
    await says(a.phone, "لا شكرا");
    expect(await statusOf(a.id)).toBe("validated");
    await db.query("delete from flows where organization_id = $1", [ORG]);
    await live([node("q", "ask", { text: "ابعت العنوان", question: "address", minutes: 60 })], [["t", "next", "q"]]);
    const b = await order();
    await event(b.id);
    await runner.runFor(ORG);
    await says(b.phone, "لا");
    expect(await statusOf(b.id)).toBe("validated");
    expect([await problems(a.id), await problems(b.id)]).toEqual([["FLOW_CUSTOMER_ANSWER"], ["FLOW_CUSTOMER_ANSWER"]]);
  });

  it("a 'no' about one order never reaches the customer's other order, also after the question is closed", async () => {
    await live([node("q", "ask", { text: "نوصله تاني؟", question: "choices", minutes: 60, choices: [{ id: "c1", title: "وصّلوه تاني", means: "nothing" }, { id: "c2", title: "كلموني", means: "nothing" }] })],
      [["t", "next", "q"]], { type: "order_status", is: "out_for_delivery" });
    const a = await order({ status: "out_for_delivery", task: false });
    await event(a.id, "out_for_delivery");
    await runner.runFor(ORG);
    const b = await order({ phone: a.phone });
    await says(a.phone, "مش عايز");
    await due(a.id);
    await runner.runDue(ORG);
    await says(a.phone, "الغاء");
    expect([await statusOf(a.id), await statusOf(b.id)]).toEqual(["out_for_delivery", "validated"]);
    expect(await problems(a.id)).toContain("FLOW_CUSTOMER_ANSWER");
  });

  it("a message Meta delivers twice counts once, also when another question is open by then", async () => {
    await live([CONFIRM], [["t", "next", "q"]]);
    const a = await order({ task: false });
    await event(a.id);
    await runner.runFor(ORG);
    await says(a.phone, "1", { id: "in.same" });
    const b = await order({ phone: a.phone });
    await event(b.id);
    await runner.runFor(ORG);
    await says(a.phone, "1", { id: "in.same" });
    expect([await statusOf(a.id), await statusOf(b.id)]).toEqual(["confirmed", "validated"]);
    const c = await order({ task: false });
    const d = await order({ phone: c.phone });
    await event(c.id);
    await runner.runFor(ORG);
    await says(c.phone, "2", { id: "in.two" });
    await says(c.phone, "2", { id: "in.two" });
    expect([await statusOf(c.id), await statusOf(d.id)]).toEqual(["cancelled", "validated"]);
  });

  it("a reading that breaks down is not lost and not taken for something else: Meta is asked to bring it again", async () => {
    await live([GIFT], [["t", "next", "q"]]);
    const o = await order();
    await event(o.id);
    await runner.runFor(ORG);
    const real = runner.reply.bind(runner);
    runner.reply = async () => { throw new Error("the database is away"); };
    try {
      expect(await says(o.phone, "لا", { id: "in.broken" })).toBe(503);
      expect(await statusOf(o.id)).toBe("validated");
    } finally {
      runner.reply = real;
    }
    expect(await says(o.phone, "لا", { id: "in.broken" })).toBe(200);
    expect(await statusOf(o.id)).toBe("validated");
    expect(await path(o.id)).toBe("t:next q:c2");
    // Never for ever.
    runner.reply = async () => { throw new Error("a bug of ours"); };
    try {
      const codes = [];
      for (let i = 0; i < 6; i++) codes.push(await says(o.phone, "لا", { id: "in.bug" }));
      expect(codes).toEqual([503, 503, 503, 503, 200, 200]);
    } finally {
      runner.reply = real;
    }
  });

  it("the server dies while reading an answer to the usual question: the copy is asked for until it is read", async () => {
    const o = await order();
    await usual();
    await db.query("insert into inbound_messages (organization_id, message_id) values ($1, 'in.died')", [ORG]);
    expect(await says(o.phone, "1", { id: "in.died" })).toBe(503);
    await db.query("update inbound_messages set taken_at = now() - interval '3 minutes' where message_id = 'in.died'");
    expect(await says(o.phone, "1", { id: "in.died" })).toBe(200);
    expect(await statusOf(o.id)).toBe("confirmed");
  });

  it.each([["2", "cancelled"], ["1", "confirmed"]])("a fault after the order moved (%s): the copy never reaches the customer's other order", async (words, moved) => {
    const a = await order();
    await usual();
    const b = await order({ phone: a.phone });
    const real = lifecycle.transition.bind(lifecycle);
    lifecycle.transition = async (...x: Parameters<typeof real>) => { await real(...x); throw new Error("the stock could not be released"); };
    try {
      expect(await says(a.phone, words, { id: `in.half.${words}` })).toBe(503);
    } finally {
      lifecycle.transition = real;
    }
    expect(await statusOf(a.id)).toBe(moved);
    expect(await says(a.phone, words, { id: `in.half.${words}` })).toBe(200);
    expect(await statusOf(b.id)).toBe("validated");
  });

  it.each([["2", "cancelled", "current"], ["1", "confirmed", "current"], ["2", "cancelled", "approved"], ["1", "confirmed", "approved"]])("a fault before the order moved (%s, %s, %s rules): the copy carries it out, on that order only", async (words, moved, policy) => {
    await db.query("update organizations set access_policy = $2 where id = $1", [ORG, policy]);
    const a = await order();
    await usual();
    const b = await order({ phone: a.phone });
    const id = `in.before.${words}.${policy}`;
    const real = lifecycle.transition.bind(lifecycle);
    lifecycle.transition = async () => { throw new Error("the database went away"); };
    try {
      expect(await says(a.phone, words, { id })).toBe(503);
    } finally {
      lifecycle.transition = real;
    }
    expect(await statusOf(a.id)).toBe("validated");
    expect(await says(a.phone, words, { id })).toBe(200);
    expect([await statusOf(a.id), await statusOf(b.id)]).toEqual([moved, "validated"]);
  });

  it("an answer that could not be saved, and the question closed before the copy came: a person reads it", async () => {
    await live([CONFIRM], [["t", "next", "q"]]);
    const o = await order();
    await event(o.id);
    await runner.runFor(ORG);
    const inside = runner as unknown as { save: () => Promise<boolean> };
    const real = inside.save;
    inside.save = async () => { throw new Error("the database went away"); };
    try {
      expect(await says(o.phone, "2", { id: "in.lost" })).toBe(503);
    } finally {
      inside.save = real;
    }
    await db.query("update flow_runs set status = 'completed', waiting_for = null, finished_at = now() where order_id = $1", [o.id]);
    expect(await says(o.phone, "2", { id: "in.lost" })).toBe(200);
    expect(await statusOf(o.id)).toBe("validated");
    expect(await problems(o.id)).toContain("FLOW_CUSTOMER_ANSWER");
  });

  it("the server dies after a flow's answer was saved: the copy is not taken for an answer to another question", async () => {
    await live([CONFIRM], [["t", "next", "q"]]);
    const a = await order({ task: false });
    await event(a.id);
    await runner.runFor(ORG);
    await says(a.phone, "1", { id: "in.saved" });
    const b = await order({ phone: a.phone });
    await usual();
    await db.query("update inbound_messages set done_at = null, taken_at = now() - interval '5 minutes' where message_id = 'in.saved'");
    expect(await says(a.phone, "1", { id: "in.saved" })).toBe(200);
    expect([await statusOf(a.id), await statusOf(b.id)]).toEqual(["confirmed", "validated"]);
  });

  it("words quoting a flow's news reach a person", async () => {
    await live([node("m", "message", { text: "Your order is ready" })], [["t", "next", "m"]]);
    const o = await order({ task: false });
    await event(o.id);
    await runner.runFor(ORG);
    await says(o.phone, "غيروا العنوان", { quotes: got(o.phone)[0]!.id });
    expect(await problems(o.id)).toEqual(["FLOW_CUSTOMER_ANSWER"]);
  });

  it("two customers with one phone: nobody guesses whose answer it is", async () => {
    await live([CONFIRM], [["t", "next", "q"]]);
    const [p, q] = [await order(), await order()];
    await db.query("insert into customer_phones (organization_id, customer_id, phone) values ($1, $2, $3)", [ORG, p.customer, q.phone]);
    await event(p.id);
    await runner.runFor(ORG);
    await db.query("update cod_tasks set sends = 1, last_sent_at = now() where order_id = $1", [q.id]);
    await says(q.phone, "2");
    expect([await statusOf(p.id), await statusOf(q.id)]).toEqual(["validated", "validated"]);
    expect([await taskOf(p.id), await taskOf(q.id)]).toEqual(["needs_agent", "needs_agent"]);
  });

  it("a button counts only from that customer's phone, only as we offered it, and only with Meta's signature", async () => {
    await live([CONFIRM], [["t", "next", "q"]]);
    const [mine, other] = [await order(), await order()];
    await event(mine.id);
    await runner.runFor(ORG);
    const [yes, no] = choiceIds(mine.phone);
    await taps(other.phone, no!);
    await taps(mine.phone, no!.replace(/c2$/, "c9"));
    await taps(mine.phone, `flow:${randomUUID()}:q:c2`);
    // The usual question's button of another order is no answer to this one.
    await hook({ messages: [{ from: mine.phone.slice(1), id: "in.cod", type: "interactive", interactive: { button_reply: { id: `cod_cancel:${randomUUID()}`, title: "x" } } }] });
    expect(await hook({ messages: [{ from: mine.phone.slice(1), id: "in.forged", type: "interactive", interactive: { button_reply: { id: no, title: "x" } } }] }, "wrong")).toBe(401);
    expect([await statusOf(mine.id), await statusOf(other.id), (await runOf(mine.id))!.status]).toEqual(["validated", "validated", "waiting"]);
    await taps(mine.phone, yes!);
    expect(await statusOf(mine.id)).toBe("confirmed");
  });

  it("an answer faster than our own bookkeeping is kept", async () => {
    await live([CONFIRM, node("m", "message", { text: "We could not reach you" })], [["t", "next", "q"], ["q", "no_response", "m"]]);
    const o = await order();
    await event(o.id);
    during = () => taps(o.phone, choiceIds(o.phone)[0]!);
    mode = "slow";
    await runner.runFor(ORG);
    mode = "ok";
    await runner.runDue(ORG);
    expect(await statusOf(o.id)).toBe("confirmed");
    expect(await path(o.id)).toContain("q:c1");
    expect(got(o.phone)).toHaveLength(1);
  });

  it("'why?' only writes the reason down: it never cancels a living order", async () => {
    await live([node("q", "ask", { text: "ليه؟", question: "cancel_reason", minutes: 60 })], [["t", "next", "q"]]);
    const o = await order();
    await event(o.id);
    await runner.runFor(ORG);
    await taps(o.phone, choiceIds(o.phone)[1]!);
    expect(await statusOf(o.id)).toBe("validated");
    expect(await problems(o.id)).toEqual(["FLOW_CUSTOMER_ANSWER"]);
  });

  it("late answers leave a trace: a stopped offer, 'call me', an old button", async () => {
    const id = await offer();
    await live([node("u", "upsell", { offerId: id, minutes: 60 })], [["t", "next", "u"]]);
    const a = await order({ sku: "SHIRT" });
    await event(a.id);
    await runner.runFor(ORG);
    await flows.stop(ORG, { runId: (await runOf(a.id))!.id });
    await taps(a.phone, choiceIds(a.phone)[0]!);
    expect(await problems(a.id)).toEqual(["FLOW_OFFER_TOO_LATE"]);
    await db.query("delete from flows where organization_id = $1", [ORG]);
    await live([CONFIRM], [["t", "next", "q"]]);
    const [call, old] = [await order(), await order()];
    for (const o of [call, old]) await event(o.id);
    await runner.runFor(ORG);
    for (const o of [call, old]) await due(o.id);
    await runner.runDue(ORG);
    await taps(call.phone, choiceIds(call.phone)[2]!);
    await db.query("update flow_run_steps set started_at = now() - interval '8 days' where run_id = $1", [(await runOf(old.id))!.id]);
    await taps(old.phone, choiceIds(old.phone)[1]!);
    expect(await statusOf(old.id)).toBe("validated");
    expect([await problems(call.id), await problems(old.id)]).toEqual([["FLOW_CUSTOMER_ANSWER"], ["FLOW_CUSTOMER_ANSWER"]]);
  });

  /* ── 4. Cancelling ────────────────────────────────────────────────── */

  const imported = (id: string, status: string) => db.query(
    "insert into shopify_order_imports (organization_id, shopify_order_id, status, order_id, payload, shopify_status, financial_status) values ($1, $2, 'imported', $3, '{}', $4, 'pending')", [ORG, randomUUID(), id, status]);
  const AGAINST: Record<string, (id: string) => Promise<unknown>> = {
    "paid in advance": (id) => db.query("update payments set method = 'card' where order_id = $1", [id]),
    "cash collected": (id) => db.query("update payments set collected_minor = 35000 where order_id = $1", [id]),
    "a live parcel": (id) => db.query("insert into shipments (organization_id, order_id, sequence, carrier, status) values ($1, $2, 1, 'bosta', 'label_created')", [ORG, id]),
    "a parcel being asked for": (id) => db.query("insert into shipment_requests (organization_id, idempotency_key, order_id, status) values ($1, $2, $3, 'pending')", [ORG, randomUUID(), id]),
    "a parcel that perhaps exists": (id) => db.query("insert into shipment_requests (organization_id, idempotency_key, order_id, status) values ($1, $2, $3, 'unknown')", [ORG, randomUUID(), id]),
    "sent by Shopify": (id) => imported(id, "fulfilled"),
    "Shopify not answering": async () => { shopify = () => { throw new Error("down"); }; },
    "paid in Shopify just now": async () => { shopify = () => ({ cancelled: false, fulfilled: false, paid: true, settled: false }); },
    "being packed": (id) => db.query("update orders set status = 'allocated' where id = $1", [id]),
  };
  describe.each(["current", "approved"])("under the %s rules", (policy) => {
    it.each(Object.keys(AGAINST))("a customer's 'cancel' waits for a person: %s", async (what) => {
      await db.query("update organizations set access_policy = $2 where id = $1", [ORG, policy]);
      await live([CONFIRM, node("m", "message", { text: "اتلغى" })], [["t", "next", "q"], ["q", "c2", "m"]]);
      const o = await order();
      await event(o.id);
      await runner.runFor(ORG);
      const no = choiceIds(o.phone)[1]!;
      await AGAINST[what]!(o.id);
      await taps(o.phone, no);
      expect(await statusOf(o.id)).toBe(what === "being packed" ? "allocated" : "validated");
      // Nobody tells them it is cancelled, and somebody here knows.
      expect(got(o.phone)).toHaveLength(1);
      const waiting = (await db.query("select 1 from order_cancellations where order_id = $1 and status = 'blocked'", [o.id])).rowCount;
      expect((await problems(o.id)).includes("FLOW_CUSTOMER_ANSWER") || waiting === 1).toBe(true);
    });

    it("nothing against it: the order is cancelled", async () => {
      await db.query("update organizations set access_policy = $2 where id = $1", [ORG, policy]);
      await live([CONFIRM], [["t", "next", "q"]]);
      const o = await order();
      await event(o.id);
      await runner.runFor(ORG);
      await taps(o.phone, choiceIds(o.phone)[1]!);
      expect(await statusOf(o.id)).toBe("cancelled");
    });
  });

  it.each([true, false])("a parcel that is asked for between the look and the cancellation stops it (open question: %s)", async (task) => {
    const o = await order({ task, status: task ? "validated" : "confirmed" });
    const late = { transition: async (...a: Parameters<typeof lifecycle.transition>) => { await AGAINST["a parcel being asked for"]!(o.id); return lifecycle.transition(...a); } } as unknown as OrderLifecycleService;
    const ports = flowPorts({ ...portDeps, lifecycle: late, confirmations: new ConfirmationService({ releaseStock: async () => 0, pool, cod: new CodService({ pool, clock }), lifecycle: late, cancellations, exceptions, messenger, clock }) });
    expect(await ports.customerSaid(ORG, o.id, "cancelled", "in.race", null)).toBe("refused");
    expect(await statusOf(o.id)).not.toBe("cancelled");
  });

  it("a 'yes' after a cancellation that waits doesn't confirm the order", async () => {
    await db.query("update organizations set access_policy = 'approved' where id = $1", [ORG]);
    await live([CONFIRM], [["t", "next", "q"]]);
    const o = await order({ method: "card" });
    await event(o.id);
    await runner.runFor(ORG);
    const [yes, no] = choiceIds(o.phone);
    await taps(o.phone, no!);
    await taps(o.phone, yes!);
    expect(await statusOf(o.id)).toBe("validated");
    expect((await db.query("select status from order_cancellations where order_id = $1", [o.id])).rows).toEqual([{ status: "blocked" }]);
    expect(await problems(o.id)).toContain("FLOW_CUSTOMER_ANSWER");
  });

  /* ── 5. One voice per event ───────────────────────────────────────── */

  const BOTH = [["order_confirmed", "confirmed"], ["order_shipped", "shipped"], ["cash_reminder", "out_for_delivery"], ["refused_alert", "returned_to_sender"]] as const;
  it.each(BOTH.flatMap(([key, status]) => (["flow first", "recipe first", "at once"] as const).map((who) => [key, status, who] as const)))("%s (%s), %s: told once", async (key, status, who) => {
    await recipes.saveSettings(ORG, { lang: "ar", recipes: { [key]: { enabled: true, ar: "", en: "" } } });
    const team = key === "refused_alert";
    await live([node("m", team ? "notify_team" : "message", { text: "From the flow" })], [["t", "next", "m"]], { type: "order_status", is: status });
    const o = await order({ status, task: false });
    await event(o.id, status);
    if (who === "flow first") { await runner.runFor(ORG); await recipes.runFor(ORG); }
    if (who === "recipe first") { await recipes.runFor(ORG); await runner.runFor(ORG); }
    if (who === "at once") await Promise.all([recipes.runFor(ORG), runner.runFor(ORG)]);
    const heard = () => taken.filter((t) => (team ? t.to === "team" : t.to === o.phone));
    expect(heard()).toHaveLength(1);
    // It looked while the automatic message was on its way: it waits to see how that ended.
    if (who === "at once" && (await runOf(o.id))!.status === "waiting") {
      await due(o.id);
      await runner.runDue(ORG);
      expect(heard()).toHaveLength(1);
    }
    expect((await runOf(o.id))!.status).toBe("completed");
    const recipe = (await db.query("select status, error_code from recipe_runs where order_id = $1", [o.id])).rows[0];
    if (who === "flow first") expect(recipe).toEqual({ status: "skipped", error_code: "flow" });
    if (who === "recipe first") expect((await runOf(o.id))!.steps.at(-1)!.output).toEqual({ left: "recipe" });
  });

  it.each(["flow first", "recipe first"])("a flow that confirms the order itself and says so, and the automatic message (%s): told once", async (who) => {
    await recipes.saveSettings(ORG, { lang: "ar", recipes: { order_confirmed: { enabled: true, ar: "", en: "" } } });
    const mark = (await new OrderTagService(pool).create(ORG, `Told ${randomUUID().slice(0, 4)}`, "info", null)).id;
    await live([node("s", "set_status", { to: "confirmed" }), node("w", "tag", { add: [mark], remove: [] }), node("m", "message", { text: "From the flow" })], [["t", "next", "s"], ["s", "updated", "w"], ["w", "next", "m"]], { type: "order_status", is: "validated" });
    const o = await order();
    await event(o.id);
    if (who === "recipe first") {
      const tag = vi.spyOn(OrderTagService.prototype, "list").mockImplementationOnce(async () => { await recipes.runFor(ORG); return []; });
      await runner.runFor(ORG);
      tag.mockRestore();
    } else await runner.runFor(ORG);
    await recipes.runFor(ORG);
    expect(taken.filter((t) => t.to === o.phone)).toHaveLength(1);
  });

  it("but another message after a wait is something else, and goes out", async () => {
    await recipes.saveSettings(ORG, { lang: "ar", recipes: { order_confirmed: { enabled: true, ar: "", en: "" } } });
    await live([node("s", "set_status", { to: "confirmed" }), node("w", "wait", { minutes: 120 }), node("m", "message", { text: "Send us your location" })], [["t", "next", "s"], ["s", "updated", "w"], ["w", "next", "m"]], { type: "order_status", is: "validated" });
    const o = await order();
    await event(o.id);
    await runner.runFor(ORG);
    await recipes.runFor(ORG);
    await due(o.id);
    await runner.runDue(ORG);
    expect(taken.filter((t) => t.to === o.phone)).toHaveLength(2);
  });

  it("also when the customer confirmed, or the flow began with news the automatic message told", async () => {
    await recipes.saveSettings(ORG, { lang: "ar", recipes: { order_confirmed: { enabled: true, ar: "", en: "" }, order_shipped: { enabled: true, ar: "", en: "" } } });
    await live([node("w", "wait", { minutes: 120 }), node("m", "message", { text: "Send us your location" })], [["t", "next", "w"], ["w", "next", "m"]], { type: "order_status", is: "shipped" });
    const o = await order({ status: "shipped", task: false });
    await event(o.id, "shipped");
    await runner.runFor(ORG);
    await recipes.runFor(ORG);
    await due(o.id);
    await runner.runDue(ORG);
    expect(taken.filter((t) => t.to === o.phone)).toHaveLength(2);

    await live([node("a", "ask", { question: "choices", text: "Shall we?", minutes: 60, choices: [{ id: "c1", title: "Yes", means: "confirm" }] }), node("w", "wait", { minutes: 120 }), node("m", "message", { text: "Send us your location" }), node("c", "assign")],
      [["t", "next", "a"], ["a", "c1", "w"], ["w", "next", "m"], ["a", "no_response", "c"], ["a", "failed", "c"]], { type: "order_status", is: "validated" });
    const asked = await order();
    await event(asked.id);
    await runner.runFor(ORG);
    await runner.reply(ORG, { from: asked.phone, text: "Yes", messageId: `wamid.${randomUUID()}`, choiceId: `flow:${(await runOf(asked.id))!.id}:a:c1` });
    await runner.runDue(ORG);
    await recipes.runFor(ORG);
    await due(asked.id);
    await runner.runDue(ORG);
    // The question, the automatic "confirmed", and what the flow says two hours later.
    expect(taken.filter((t) => t.to === asked.phone)).toHaveLength(3);
  });

  it.each(["they say yes", "the flow confirms"])("a confirmation after a wait is told once: %s", async (how) => {
    await recipes.saveSettings(ORG, { lang: "ar", recipes: { order_confirmed: { enabled: true, ar: "", en: "" } } });
    const asks = how === "they say yes";
    await live([node("w", "wait", { minutes: 120 }),
      asks ? node("a", "ask", { question: "choices", text: "Shall we?", minutes: 60, choices: [{ id: "c1", title: "Yes", means: "confirm" }] }) : node("a", "set_status", { to: "confirmed" }),
      node("m", "message", { text: "Confirmed, thank you" }), node("c", "assign")],
    [["t", "next", "w"], ["w", "next", "a"], ["a", asks ? "c1" : "updated", "m"], ...(asks ? [["a", "no_response", "c"], ["a", "failed", "c"]] : [["a", "not_updated", "c"]]) as [string, string, string][]], { type: "order_status", is: "validated" });
    const o = await order();
    await event(o.id);
    await runner.runFor(ORG);
    await due(o.id);
    await runner.runDue(ORG);
    if (asks) await runner.reply(ORG, { from: o.phone, text: "Yes", messageId: `wamid.${randomUUID()}`, choiceId: `flow:${(await runOf(o.id))!.id}:a:c1` });
    await runner.runDue(ORG);
    await recipes.runFor(ORG);
    await runner.runDue(ORG);
    expect((await db.query("select status from orders where id = $1", [o.id])).rows[0].status).toBe("confirmed");
    // The question, if any, and the news once.
    expect(taken.filter((t) => t.to === o.phone)).toHaveLength(asks ? 2 : 1);
  });

  const shippedBoth = async () => {
    await recipes.saveSettings(ORG, { lang: "ar", recipes: { order_shipped: { enabled: true, ar: "", en: "" } } });
    await live([node("m", "message", { text: "From the flow" })], [["t", "next", "m"]], { type: "order_status", is: "shipped" });
    const o = await order({ status: "shipped", task: false });
    await event(o.id, "shipped");
    return o;
  };
  it("a flow whose message is refused doesn't silence the automatic one", async () => {
    const o = await shippedBoth();
    mode = "limit";
    await runner.runFor(ORG);
    mode = "ok";
    await recipes.runFor(ORG);
    expect(got(o.phone)).toHaveLength(0); // the flow is still trying
    mode = "refuse";
    await due(o.id);
    await runner.runDue(ORG);
    expect((await runOf(o.id))!.status).toBe("failed");
    mode = "ok";
    await recipes.runFor(ORG);
    await recipes.runFor(ORG);
    expect(got(o.phone).map((t) => t.body.text.body)).toEqual([expect.not.stringContaining("From the flow")]);
  });

  it("an automatic message that is refused doesn't silence the flow, which waits while the other still tries", async () => {
    const o = await shippedBoth();
    mode = "limit";
    await recipes.runFor(ORG);
    mode = "ok";
    await runner.runFor(ORG);
    expect(got(o.phone)).toHaveLength(0);
    expect(await runOf(o.id)).toMatchObject({ status: "waiting", waitingFor: "retry" });
    mode = "refuse";
    await db.query("update recipe_runs set next_attempt_at = now() where order_id = $1", [o.id]);
    await recipes.runFor(ORG);
    mode = "ok";
    await due(o.id);
    await runner.runDue(ORG);
    expect(got(o.phone).map((t) => t.body.text.body)).toEqual(["From the flow"]);
  });

  it("a flow stopped while it still tries leaves the news to the automatic message; one that perhaps sent it does not", async () => {
    const [stopped, perhaps] = [await shippedBoth(), await order({ status: "shipped", task: false })];
    mode = "limit";
    await runner.runFor(ORG);
    mode = "ok";
    await recipes.runFor(ORG);
    await flows.stop(ORG, { runId: (await runOf(stopped.id))!.id });
    mode = "502-bare";
    await event(perhaps.id, "shipped");
    await runner.runFor(ORG);
    mode = "ok";
    await recipes.runFor(ORG);
    expect([got(stopped.phone).length, got(perhaps.phone).length]).toEqual([1, 1]);
  });

  it.each(["ok", "limit"] as const)("a run stopped while its second try is on its way (%s): told once", async (how) => {
    const o = await shippedBoth();
    mode = "limit";
    await runner.runFor(ORG);
    await recipes.runFor(ORG); // keeps quiet for the flow
    mode = how;
    const id = (await runOf(o.id))!.id;
    const realSend = messenger.send.bind(messenger);
    messenger.send = async (...x) => { await flows.stop(ORG, { runId: id }); return realSend(...x); };
    try {
      await due(o.id);
      await runner.runDue(ORG);
    } finally {
      messenger.send = realSend;
    }
    mode = "ok";
    await recipes.runFor(ORG);
    expect(got(o.phone)).toHaveLength(1);
  });

  it("two flows about one event, one refused while the other sends: the automatic message stays quiet", async () => {
    const o = await shippedBoth();
    const claim = async (holder: string) => { const c = await pool.connect(); try { return await mayTell(c, ORG, o.id, "order_shipped", "flow", holder); } finally { c.release(); } };
    const [a, b] = [randomUUID(), randomUUID()];
    await runAsServer(async () => {
      expect([await claim(a), await claim(b)]).toEqual([true, true]);
      const c = await pool.connect();
      try {
        await notTold(c, ORG, o.id, "order_shipped", "flow", b);
        expect(await mayTell(c, ORG, o.id, "order_shipped", "recipe", randomUUID())).toBe(false);
        await notTold(c, ORG, o.id, "order_shipped", "flow", a);
        expect(await mayTell(c, ORG, o.id, "order_shipped", "recipe", randomUUID())).toBe(true);
      } finally {
        c.release();
      }
    });
  });

  const withClient = async <T>(work: (c: PoolClient) => Promise<T>) => runAsServer(async () => { const c = await pool.connect(); try { return await work(c); } finally { c.release(); } });

  it("two flows refused at the very same moment: the automatic message gets its turn, every time", async () => {
    const o = await shippedBoth();
    for (let i = 0; i < 40; i++) {
      const [a, b] = [randomUUID(), randomUUID()];
      for (const x of [a, b]) await withClient((c) => mayTell(c, ORG, o.id, "order_shipped", "flow", x));
      await Promise.all([a, b].map((x) => withClient((c) => notTold(c, ORG, o.id, "order_shipped", "flow", x))));
      expect((await db.query("select 1 from event_messages where order_id = $1", [o.id])).rowCount).toBe(0);
    }
  });

  it("a flow that died yesterday doesn't keep the automatic message quiet today", async () => {
    const o = await shippedBoth();
    await withClient((c) => mayTell(c, ORG, o.id, "order_shipped", "flow", randomUUID()));
    await db.query("update event_messages set claimed_at = now() - interval '21 hours' where order_id = $1", [o.id]);
    const today = randomUUID();
    await withClient((c) => mayTell(c, ORG, o.id, "order_shipped", "flow", today));
    await withClient((c) => notTold(c, ORG, o.id, "order_shipped", "flow", today));
    expect((await db.query("select 1 from event_messages where order_id = $1", [o.id])).rowCount).toBe(0);
  });

  it("the server stops right after the automatic message went out: the flow doesn't tell it again", async () => {
    const o = await shippedBoth();
    await recipes.runFor(ORG);
    await db.query("update event_messages set told_at = null where order_id = $1", [o.id]);
    await runner.runFor(ORG);
    expect((await runOf(o.id))!.steps.at(-1)!.output).toEqual({ left: "recipe" });
    expect(got(o.phone)).toHaveLength(1);
  });

  it("'thanks for confirming' from a flow and the automatic 'confirmed' message: one of them", async () => {
    await recipes.saveSettings(ORG, { lang: "ar", recipes: { order_confirmed: { enabled: true, ar: "", en: "" } } });
    await live([CONFIRM, node("m", "message", { text: "شكراً" })], [["t", "next", "q"], ["q", "c1", "m"]]);
    const o = await order();
    await event(o.id);
    await runner.runFor(ORG);
    await taps(o.phone, choiceIds(o.phone)[0]!);
    await recipes.runFor(ORG);
    expect(got(o.phone)).toHaveLength(2);
  });

  it("one confirmation question per order: the usual one, a second flow, a person's click, or a caller already on it", async () => {
    const first = await order();
    await usual();
    await live([CONFIRM], [["t", "next", "q"]]);
    await live([CONFIRM], [["t", "next", "q"]]);
    await event(first.id);
    const fresh = await order();
    await event(fresh.id);
    const called = await order();
    await db.query("update cod_tasks set assigned_to = $2 where order_id = $1", [called.id, await addTestMember(db, ORG, "owner")]);
    await event(called.id);
    await runner.runFor(ORG);
    expect([got(first.phone).length, got(fresh.phone).length, got(called.phone).length]).toEqual([1, 1, 0]);
    const task = (await db.query("select id from cod_tasks where order_id = $1", [fresh.id])).rows[0].id;
    await expect(confirmations.send(ORG, task)).rejects.toMatchObject({ statusCode: 409 });
    expect(got(fresh.phone)).toHaveLength(1);
  });

  it("the usual question and a flow at the same moment: one question, twenty times over", async () => {
    await live([CONFIRM], [["t", "next", "q"]]);
    const all = [];
    for (let i = 0; i < 20; i++) all.push(await order());
    for (const o of all) await event(o.id);
    await Promise.all([runner.runFor(ORG), usual(), runnerWith().runFor(ORG), usual()]);
    expect(all.map((o) => got(o.phone).length)).toEqual(all.map(() => 1));
  });

  /* ── 6. Publishing ────────────────────────────────────────────────── */

  it("publishing never acts on what already happened: a new flow, a changed start, a wider start", async () => {
    const past = [await order({ status: "delivered", task: false }), await order({ status: "delivered", task: false })];
    for (const o of past) await event(o.id, "delivered", "20 hours");
    const M = node("m", "message", { text: "Hi" });
    const f = await live([M], [["t", "next", "m"]], { type: "order_status", is: "confirmed" });
    await db.query("update flows set published_at = now() - interval '3 days' where id = $1", [f]);
    await change(f, drawing([M], [["t", "next", "m"]], { type: "order_status", is: "delivered" }));
    expect((await runner.runFor(ORG)).started).toBe(0);
    await db.query("update flows set published_at = now() - interval '3 days' where id = $1", [f]);
    await change(f, drawing([M], [["t", "next", "m"]], { type: "order_status", is: "delivered", oncePerOrder: false }));
    expect((await runner.runFor(ORG)).started).toBe(0);
    // Only the words changed: nothing in between is lost.
    const now = await order({ status: "delivered", task: false });
    await event(now.id, "delivered");
    await change(f, drawing([node("m", "message", { text: "Hello" })], [["t", "next", "m"]], { type: "order_status", is: "delivered", oncePerOrder: false }));
    expect((await runner.runFor(ORG)).started).toBe(1);
    expect(taken.map((t) => t.to)).toEqual([now.phone]);
  });

  it("an old order that moves today is not written to", async () => {
    await live([CONFIRM], [["t", "next", "q"]]);
    const o = await order({ age: "90 days" });
    await event(o.id);
    expect((await runner.runFor(ORG)).started).toBe(0);
  });

  it("five runs of an order a day; what was too many never comes later", async () => {
    await live([node("m", "message", { text: "Hi" })], [["t", "next", "m"]], { type: "order_status", is: "validated", oncePerOrder: false });
    const o = await order();
    for (let i = 0; i < 7; i++) { await event(o.id); await runner.runFor(ORG); }
    expect(got(o.phone)).toHaveLength(5);
    await db.query("update flow_runs set started_at = started_at - interval '1 day' where order_id = $1", [o.id]);
    expect((await runner.runFor(ORG)).started).toBe(0);
    expect((await flows.runs(ORG, { orderId: o.id })).runs.filter((r) => r.errorCode === "too_many")).toHaveLength(2);
  });

  /* ── 7. Stopping, retrying, switching off ─────────────────────────── */

  it("a stopped run sends nothing more, even when it was about to", async () => {
    await live([node("m", "message", { text: "One" }), node("w", "message", { text: "Two" })], [["t", "next", "m"], ["m", "sent", "w"]]);
    const o = await order();
    await event(o.id);
    during = async () => flows.stop(ORG, { runId: (await runOf(o.id))!.id });
    await runner.runFor(ORG);
    await runner.runFor(ORG);
    expect(got(o.phone)).toHaveLength(1);
    expect((await runOf(o.id))!.steps.every((s) => s.status !== "waiting" && s.status !== "running")).toBe(true);
    await expect(flows.retry(ORG, (await runOf(o.id))!.id, { mayRepeat: true })).rejects.toMatchObject({ code: "flow-run-state" });
  });

  it("trying again on the live version looks at everything anew: the usual question stays quiet, and one already asked is not repeated", async () => {
    const f = await live([{ ...GIFT, id: "q" }], [["t", "next", "q"]]);
    const [a, b] = [await order(), await order()];
    for (const o of [a, b]) await event(o.id);
    mode = "refuse";
    await runner.runFor(ORG);
    mode = "ok";
    await change(f, drawing([CONFIRM], [["t", "next", "q"]]));
    await flows.retry(ORG, (await runOf(a.id))!.id, { version: "live" });
    await db.query("update cod_tasks set sends = 1, last_sent_at = now() where order_id = $1", [b.id]);
    await flows.retry(ORG, (await runOf(b.id))!.id, { version: "live" });
    await db.query("update cod_tasks set sends = 0, last_sent_at = null, status = 'needs_agent' where order_id = $1", [b.id]);
    await db.query("update cod_tasks set sends = 1 where order_id = $1", [b.id]);
    await usual();
    await runner.runDue(ORG);
    await usual();
    expect([got(a.phone).length, got(b.phone).length]).toEqual([1, 0]);
  });

  it("switched off on the server: nothing starts or goes on, the usual question works, and answers go to a person", async () => {
    await live([CONFIRM], [["t", "next", "q"]]);
    const asked = await order();
    await event(asked.id);
    await runner.runFor(ORG);
    const off = runnerWith({ off: true });
    const waiting = await order();
    await event(waiting.id);
    expect(await off.runFor(ORG)).toEqual({ started: 0, handled: 0 });
    await db.query("insert into flow_runs (organization_id, flow_id, version, order_id, source_id, node_id, asks_confirmation) select organization_id, flow_id, version, $2, gen_random_uuid(), 't', true from flow_runs where order_id = $1", [asked.id, waiting.id]);
    const quiet = new ConfirmationService({ releaseStock: async () => 0, pool, cod: new CodService({ pool, clock }), lifecycle, cancellations, exceptions, messenger, clock, flowsOff: true });
    await quiet.runFollowUps({ firstDelayMinutes: -1 });
    expect([got(asked.phone).length, got(waiting.phone).length]).toEqual([1, 1]);
    await off.reply(ORG, { from: asked.phone, text: "x", messageId: "in.off", choiceId: choiceIds(asked.phone)[1]! });
    expect(await off.runDue(ORG)).toBe(0);
    expect(await statusOf(asked.id)).toBe("validated");
    expect(await problems(asked.id)).toEqual(["FLOW_CUSTOMER_ANSWER"]);
  });

  it("a server that stops lets the message in its hands end, and another goes on from there", async () => {
    await live([node("m", "message", { text: "One" }), node("w", "message", { text: "Two" })], [["t", "next", "m"], ["m", "sent", "w"]]);
    const o = await order();
    await event(o.id);
    const old = runnerWith();
    let closed: Promise<void> | undefined;
    during = async () => { closed = old.close(); await new Promise((r) => setTimeout(r, 100)); };
    const pass = old.runFor(ORG);
    await pass;
    await closed;
    expect(await runOf(o.id)).toMatchObject({ status: "pending", nodeId: "w" });
    await runner.runFor(ORG);
    expect(got(o.phone).map((t) => t.body.text.body)).toEqual(["One", "Two"]);
  });

  /* ── 8. What Meta says later, consent, many changes ───────────────── */

  it("Meta reports later that it never arrived: a question ends at once, a message becomes a problem", async () => {
    await live([CONFIRM, node("i", "issue", { title: "Call", hours: 4 })], [["t", "next", "q"], ["q", "failed", "i"]]);
    await live([node("m", "message", { text: "Hi" })], [["t", "next", "m"]], { type: "order_status", is: "shipped" });
    const [asked, told] = [await order(), await order({ status: "shipped", task: false })];
    await event(asked.id);
    await event(told.id, "shipped");
    await runner.runFor(ORG);
    for (const o of [asked, told]) await hook({ statuses: [{ id: got(o.phone)[0]!.id, status: "failed", errors: [{ code: 131026, title: "x" }] }] });
    await runner.runFor(ORG);
    await runner.runFor(ORG);
    expect(await path(asked.id)).toBe("t:next q:failed i:next");
    expect(await taskOf(asked.id)).toBe("needs_agent");
    expect(await problems(told.id)).toEqual(["FLOW_NOT_DELIVERED"]);
  });

  it("no offers to who refused them, nor from a product that is gone", async () => {
    const id = await offer();
    await live([node("u", "upsell", { offerId: id, minutes: 60 })], [["t", "next", "u"]]);
    const no = await order({ sku: "SHIRT" });
    await db.query("insert into consents (organization_id, customer_id, channel, purpose, granted, source) values ($1, $2, 'whatsapp', 'marketing', false, 'customer')", [ORG, no.customer]);
    await event(no.id);
    await runner.runFor(ORG);
    expect(await path(no.id)).toBe("t:next u:not_eligible");
    const p = (await db.query("insert into products (organization_id, name_ar, name_en, status) values ($1, 'HAT', 'HAT', 'active') returning id", [ORG])).rows[0].id;
    const only = (await offers.save(ORG, null, null, { name: "For hats", triggerProductId: p, variantId: (await offers.list(ORG)).find((x) => x.id === id)!.variantId, priceMinor: 1, message: "x" })).offer.id;
    await db.query("delete from products where id = $1", [p]);
    expect((await offers.list(ORG)).find((x) => x.id === only)).toMatchObject({ triggerGone: true });
    await live([node("u", "upsell", { offerId: only, minutes: 60 })], [["t", "next", "u"]]);
    const any = await order({ sku: "SHIRT" });
    await db.query("insert into consents (organization_id, customer_id, channel, purpose, granted, source) values ($1, $2, 'whatsapp', 'marketing', true, 'customer')", [ORG, any.customer]);
    await event(any.id);
    await runner.runFor(ORG);
    const runs = (await flows.runs(ORG, { orderId: any.id })).runs;
    const ends = await Promise.all(runs.map(async (r) => (await flows.run(ORG, r.id)).steps.at(-1)!.exit));
    expect(ends.sort()).toEqual([null, "not_eligible"].sort());
  });

  it("tag rules keep up when more orders change at once than one page holds", async () => {
    const rules = new TagRuleService({ pool, settings });
    const tag = await new OrderTagService(pool).create(ORG, `Many ${randomUUID().slice(0, 4)}`, "info", null);
    await db.query("insert into tag_rule_state (organization_id, checked_to) values ($1, now()) on conflict (organization_id) do update set checked_to = now()", [ORG]);
    const { rule } = await rules.save(ORG, null, null, { name: "All", tagId: tag.id, rules: [{ field: "total", op: "gte", value: "7000" }], enabled: true });
    const { customer } = await order();
    await db.query("insert into orders (organization_id, order_number, customer_id, status, subtotal_minor, total_minor) select $1, 'MANY-' || i, $2, 'validated', 700000, 700000 from generate_series(1, 1200) i", [ORG, customer]);
    await rules.runFor(ORG);
    const tagged = async () => (await db.query("select count(*)::int as n from order_tags where tag_id = $1", [tag.id])).rows[0].n;
    expect(await tagged()).toBe(1200);
    await db.query("insert into orders (organization_id, order_number, customer_id, status, subtotal_minor, total_minor) values ($1, 'MANY-LAST', $2, 'validated', 700000, 700000)", [ORG, customer]);
    await rules.runFor(ORG);
    expect(await tagged()).toBe(1201);
    await rules.remove(ORG, rule.id);
    await db.query("delete from orders where organization_id = $1 and order_number like 'MANY-%'", [ORG]);
  }, 60_000);

  it("a caller's account that is deleted, or a task whose order is gone, starts nothing and breaks nothing", async () => {
    await live([node("m", "message", { text: "Hi" })], [["t", "next", "m"]], { type: "call_released" });
    const o = await order();
    const caller = await addTestMember(db, ORG, "owner");
    await db.query("update cod_tasks set assigned_to = $2 where order_id = $1", [o.id, caller]);
    await db.query("delete from users where id = $1", [caller]);
    expect((await runner.runFor(ORG)).started).toBe(0);
    const other = await addTestMember(db, ORG, "owner");
    await db.query("insert into cod_tasks (organization_id, order_id, channel, status, due_at, assigned_to) values ($1, $2, 'whatsapp', 'pending', now(), $3)", [ORG, randomUUID(), other]);
    await db.query("update cod_tasks set assigned_to = null where assigned_to = $1", [other]);
    expect((await runner.runFor(ORG)).started).toBe(0);
  });

  it("typed words that moved the order and then broke off are completed when the message comes again", async () => {
    for (const [said, status] of [["1", "confirmed"], ["cancel", "cancelled"]] as const) {
      const o = await order();
      const task = (await db.query("select id from cod_tasks where order_id = $1", [o.id])).rows[0].id as string;
      await db.query("update cod_tasks set sends = 1, first_sent_at = now(), last_sent_at = now() where id = $1", [task]);
      const messageId = `in.half-${status}`;
      await db.query("insert into inbound_messages (organization_id, message_id) values ($1, $2)", [ORG, messageId]);
      await db.query(`create or replace function zz_half() returns trigger language plpgsql as $$ begin if new.task_id = '${task}' then raise exception 'cut'; end if; return new; end $$`);
      await db.query("create trigger zz_half before insert on cod_attempts for each row execute function zz_half()");
      try {
        await expect(confirmations.replyFromPhone(ORG, o.phone, said, { messageId })).rejects.toThrow(/cut/);
      } finally {
        await db.query("drop trigger zz_half on cod_attempts");
        await db.query("drop function zz_half()");
      }
      expect(await confirmations.replyFromPhone(ORG, o.phone, said, { messageId })).toMatchObject({ taskId: task, understood: true, outcome: status });
      expect((await db.query("select o.status, t.outcome, t.source, t.attempts from orders o join cod_tasks t on t.order_id = o.id where o.id = $1", [o.id])).rows)
        .toEqual([{ status, outcome: status, source: "customer_reply", attempts: 1 }]);
      expect((await db.query("select 1 from order_events where order_id = $1 and note like '%did not change%'", [o.id])).rowCount).toBe(0);
    }
  });

  it("an answer to an automation that moved the order and then broke off is completed when it is read again", async () => {
    const o = await order();
    const task = (await db.query("select id from cod_tasks where order_id = $1", [o.id])).rows[0].id as string;
    await db.query(`create or replace function zz_half() returns trigger language plpgsql as $$ begin if new.task_id = '${task}' then raise exception 'cut'; end if; return new; end $$`);
    await db.query("create trigger zz_half before insert on cod_attempts for each row execute function zz_half()");
    const ports = flowPorts(portDeps);
    try {
      await expect(ports.customerSaid(ORG, o.id, "confirmed", "in.flow-half", null)).rejects.toThrow(/cut/);
    } finally {
      await db.query("drop trigger zz_half on cod_attempts");
      await db.query("drop function zz_half()");
    }
    for (let i = 0; i < 2; i++) expect(await ports.customerSaid(ORG, o.id, "confirmed", "in.flow-half", null)).toBe("done");
    expect((await db.query("select outcome, source, attempts from cod_tasks where id = $1", [task])).rows).toEqual([{ outcome: "confirmed", source: "customer_reply", attempts: 1 }]);
  });
});
