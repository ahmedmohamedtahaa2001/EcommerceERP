import { createHmac, randomBytes, randomUUID } from "node:crypto";

import Redis from "ioredis";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { eventProblem } from "@saturn/contracts";
import { ThreadKeeper } from "../src/contexts/support/conversations/thread-keeper";
import { MessageRulesService } from "../src/operations/message-rules";
import { argon2Hasher } from "../src/contexts/platform/auth/passwords";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { buildFullApp } from "../src/wiring";
import { asUser } from "./helpers/act-as";

/** The Inbox from Meta's webhook to a person's answer, with the real services and an invented Meta. */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const ORG = "00000000-0000-4000-8000-0000000c1b01";
const OTHER = "00000000-0000-4000-8000-0000000c1b02";
const PASSWORD = "correct-horse-battery";
const APP_SECRET = "meta-app-secret";

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("the Inbox", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const db = new Client({ connectionString: databaseUrl });
  let app: ReturnType<typeof buildFullApp>;
  let redis: Redis;
  const [tokens, ids]: [Record<string, string>, Record<string, string>] = [{}, {}];
  let connection = "";
  let customer = "";
  let order = "";
  let previousKey: string | undefined;
  /** What Meta was asked to send, and how it answers next. */
  const asked: Record<string, unknown>[] = [];
  let meta: () => Response | Promise<Response>;
  let n = 0;
  const wamid = () => `wamid.in.${randomUUID()}`;
  const took = () => Response.json({ messages: [{ id: `wamid.out.${++n}` }] });
  const says = (status: number, code: number, message: string) => () => Response.json({ error: { code, message } }, { status });

  const call = (who: string, method: "GET" | "POST", url: string, payload?: object, headers: Record<string, string> = {}) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${tokens[who]}`, ...headers }, ...(payload ? { payload } : {}) });
  const webhook = (value: object, id = connection) => {
    const body = JSON.stringify({ entry: [{ changes: [{ value }] }] });
    return app.inject({
      method: "POST", url: `/v1/webhooks/connections/${id}`, payload: body,
      headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${createHmac("sha256", APP_SECRET).update(body).digest("hex")}` },
    });
  };
  const writes = (phone: string, text: string, id = wamid(), more: object = {}) =>
    webhook({ contacts: [{ wa_id: phone.slice(1), profile: { name: "Nada W" } }], messages: [{ id, from: phone.slice(1), type: "text", text: { body: text }, timestamp: String(Math.floor(Date.now() / 1000)), ...more }] });
  const report = (id: string, status: string, code?: number) => webhook({ statuses: [{ id, status, ...(code ? { errors: [{ code, title: "Undeliverable" }] } : {}) }] });
  const threadOf = async (phone: string) => (await db.query("select * from conversations where organization_id = $1 and contact_key = $2", [ORG, phone])).rows[0];
  const last = async (id: string) => Number((await db.query("select max(seq) as s from conversation_messages where conversation_id = $1", [id])).rows[0].s);
  const send = async (who: string, id: string, text: string, more: object = {}) =>
    call(who, "POST", `/v1/conversations/${id}/messages`, { requestId: randomUUID(), text, seen: await last(id), ...more });
  const events = async (id: string) => (await db.query<{ event_type: string; order_id: string | null; payload: Record<string, unknown> }>(
    "select event_type, order_id, payload from outbox_events where organization_id = $1 and aggregate_id = $2 order by created_at, event_type", [ORG, id])).rows;
  const phoneOf = () => `+2010${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;

  async function member(who: string, role: string, org = ORG) {
    const id = randomUUID();
    ids[who] = id;
    const email = `${who}-${id}@inbox.test`;
    await db.query("insert into users (id, email, password_hash, full_name) values ($1, $2, $3, $4)", [id, email, await argon2Hasher.hash(PASSWORD), who]);
    await db.query("insert into memberships (organization_id, user_id, role) values ($1, $2, $3)", [org, id, role]);
    tokens[who] = (await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email, password: PASSWORD } })).json<{ token: string }>().token;
  }

  beforeAll(async () => {
    previousKey = process.env.OPERIX_SECRETS_KEY;
    process.env.OPERIX_SECRETS_KEY = randomBytes(32).toString("base64");
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (!url.startsWith("https://graph.facebook.com/") || !url.endsWith("/messages")) throw new Error(`Not in this test: ${url}`);
      asked.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return meta();
    });
    await db.connect();
    await db.query("delete from organizations where id = any($1::uuid[])", [[ORG, OTHER]]);
    for (const [id, slug] of [[ORG, "inbox-a"], [OTHER, "inbox-b"]]) await db.query("insert into organizations (id, slug, name) values ($1, $2, $2)", [id, slug]);
    redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 1 });
    app = buildFullApp(pool, redis, { logger: false });
    await app.ready();
    await member("owner", "owner");
    await member("sara", "support");
    await member("omar", "support");
    await member("packer", "warehouse");
    await member("stranger", "owner", OTHER);
    const made = await call("owner", "POST", "/v1/connections", { provider: "whatsapp_cloud", values: { phone_number_id: "109", access_token: "EAAG", app_secret: APP_SECRET, business_account_id: "555" } });
    connection = made.json<{ id: string }>().id;
    customer = (await db.query("insert into customers (organization_id, phone, full_name) values ($1, '+201055500001', 'Nada Ali') returning id", [ORG])).rows[0].id;
    order = (await db.query("insert into orders (organization_id, order_number, customer_id, status, total_minor) values ($1, '#7001', $2, 'shipped', 50000) returning id", [ORG, customer])).rows[0].id;
    await db.query("insert into message_template_lists (organization_id, account_id, templates) values ($1, '555', $2)", [ORG, JSON.stringify([
      { name: "follow_up", language: "ar", status: "APPROVED", category: "UTILITY", body: "أهلا {{1}}، بخصوص طلبك", values: 1, needsMore: false },
      { name: "big_sale", language: "ar", status: "APPROVED", category: "MARKETING", body: "خصم", values: 0, needsMore: false },
      { name: "waiting_one", language: "ar", status: "PENDING", category: "UTILITY", body: "x", values: 0, needsMore: false },
    ])]);
  }, 60_000);

  beforeEach(() => {
    meta = took;
    asked.length = 0;
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await app?.close();
    await db.query("delete from organizations where id = any($1::uuid[])", [[ORG, OTHER]]);
    await db.query("delete from users where email like '%@inbox.test'");
    await db.end();
    await pool.end();
    redis?.disconnect();
    if (previousKey === undefined) delete process.env.OPERIX_SECRETS_KEY;
    else process.env.OPERIX_SECRETS_KEY = previousKey;
  });

  describe("a customer writes, a person answers", () => {
    it("the words are kept, the customer is found, and they wait until WhatsApp took the answer", async () => {
      const id = wamid();
      expect((await writes("+201055500001", "عندكم مقاس أكبر؟", id)).statusCode).toBe(200);
      // Meta brings it again.
      expect((await writes("+201055500001", "عندكم مقاس أكبر؟", id)).statusCode).toBe(200);
      const thread = await threadOf("+201055500001");
      expect(thread).toMatchObject({ customer_id: customer, status: "open", unread_count: 1, contact_name: "Nada W" });
      expect(thread.waiting_since).not.toBeNull();

      const list = (await call("sara", "GET", "/v1/conversations?view=waiting")).json<{ conversations: Record<string, unknown>[] }>();
      expect(list.conversations[0]).toMatchObject({ id: thread.id, customerName: "Nada Ali", unread: 1, last: { text: "عندكم مقاس أكبر؟" } });
      const detail = (await call("sara", "GET", `/v1/conversations/${thread.id}`)).json<Record<string, unknown>>();
      expect(detail).toMatchObject({ totals: { orders: 1, delivered: 0 }, whatsappConnected: true, noOffers: false, orders: [{ number: "#7001", status: "shipped" }] });
      expect(detail.freeUntil).not.toBeNull();

      await call("sara", "POST", `/v1/conversations/${thread.id}/read`, { upTo: await last(thread.id) });
      expect(await threadOf("+201055500001")).toMatchObject({ unread_count: 0 });
      expect((await threadOf("+201055500001")).waiting_since).not.toBeNull();

      const sent = await send("sara", thread.id, "أيوه، لحد 3XL");
      expect(sent.statusCode, sent.body).toBe(200);
      expect(sent.json()).toMatchObject({ state: "accepted", sender: "person", authorName: "sara", mine: true });
      expect(asked).toEqual([{ messaging_product: "whatsapp", to: "+201055500001", type: "text", text: { body: "أيوه، لحد 3XL", preview_url: false } }]);
      expect((await threadOf("+201055500001")).waiting_since).toBeNull();

      await report(`wamid.out.${n}`, "delivered");
      const messages = (await call("omar", "GET", `/v1/conversations/${thread.id}/messages`)).json<{ messages: Record<string, unknown>[] }>().messages;
      expect(messages.map((m) => [m.direction, m.state, m.mine])).toEqual([["in", null, false], ["out", "delivered", false]]);

      const told = await events(thread.id);
      expect(told.map((e) => e.event_type).sort()).toEqual(["conversation.answered", "conversation.waiting"]);
      for (const e of told) {
        expect(eventProblem({ type: e.event_type, version: 1, payload: e.payload })).toBeNull();
        expect(e.order_id).toBe(order);
        expect(JSON.stringify(e.payload)).not.toMatch(/2010|Nada|مقاس/);
      }
      const audit = await db.query("select after from audit_log where organization_id = $1 and action like 'conversation.%'", [ORG]);
      expect(audit.rowCount).toBeGreaterThan(0);
      expect(JSON.stringify(audit.rows)).not.toContain("3XL");
    });

    it("the same request again sends nothing; the same id with other words is refused", async () => {
      const phone = phoneOf();
      await writes(phone, "hello?");
      const { id } = await threadOf(phone);
      const payload = { requestId: randomUUID(), text: "hi", seen: await last(id) };
      const [a, b] = await Promise.all([call("sara", "POST", `/v1/conversations/${id}/messages`, payload), call("sara", "POST", `/v1/conversations/${id}/messages`, payload)]);
      expect(a.json<{ id: string }>().id).toBe(b.json<{ id: string }>().id);
      expect(asked).toHaveLength(1);
      expect((await call("sara", "POST", `/v1/conversations/${id}/messages`, { ...payload, text: "other" })).statusCode).toBe(409);
    });

    it("what came in while the answer was written keeps waiting", async () => {
      const phone = phoneOf();
      await writes(phone, "first?");
      const { id } = await threadOf(phone);
      const seen = await last(id);
      await writes(phone, "and second?");
      expect((await send("sara", id, "answer to the first", { seen })).statusCode).toBe(200);
      expect(await threadOf(phone)).toMatchObject({ unread_count: 1 });
      expect((await threadOf(phone)).waiting_since).not.toBeNull();
    });

    it("the second of two colleagues is told first, and may still send", async () => {
      const phone = phoneOf();
      await writes(phone, "question");
      const { id } = await threadOf(phone);
      const seen = await last(id);
      const both = await Promise.all([send("sara", id, "from sara", { seen }), send("omar", id, "from omar", { seen })]);
      expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
      expect(both.find((r) => r.statusCode === 409)!.body).toContain("answered-meanwhile");
      expect(asked).toHaveLength(1);
      const late = both[0].statusCode === 409 ? "sara" : "omar";
      expect((await send(late, id, "me too", { seen, anyway: true })).statusCode).toBe(200);
    });
  });

  describe("when it does not work", () => {
    it("refused by WhatsApp: failed, the customer still waits, and it can be tried again once", async () => {
      const phone = phoneOf();
      await writes(phone, "hi?");
      const { id } = await threadOf(phone);
      meta = says(400, 131026, "Message undeliverable");
      const failed = (await send("sara", id, "yes")).json<{ id: string; state: string; errorCode: string }>();
      expect(failed).toMatchObject({ state: "failed", errorCode: "131026" });
      expect((await threadOf(phone)).waiting_since).not.toBeNull();
      meta = took;
      const again = () => call("sara", "POST", `/v1/conversations/${id}/messages/${failed.id}/retry`, { requestId: randomUUID(), seen: 999_999_999 });
      const tries = await Promise.all([again(), again()]);
      expect(tries.map((r) => r.statusCode).sort()).toEqual([200, 409]);
      expect((await threadOf(phone)).waiting_since).toBeNull();
      expect((await events(id)).map((e) => e.event_type)).toContain("conversation.message_failed");
    });

    it("no clear answer: nobody sends it again until a person says it did not arrive", async () => {
      const phone = phoneOf();
      await writes(phone, "hi?");
      const { id } = await threadOf(phone);
      meta = () => Promise.reject(new Error("socket hang up"));
      const unclear = (await send("sara", id, "yes")).json<{ id: string; state: string }>();
      expect(unclear.state).toBe("uncertain");
      meta = took;
      const retry = (notArrived: boolean) => call("sara", "POST", `/v1/conversations/${id}/messages/${unclear.id}/retry`, { requestId: randomUUID(), seen: 999_999_999, notArrived });
      expect((await retry(false)).body).toContain("may-have-arrived");
      expect(asked).toHaveLength(1);
      expect((await retry(true)).json()).toMatchObject({ state: "accepted" });
    });

    it("a failure reported hours later makes the customer wait again, and is one event", async () => {
      const phone = phoneOf();
      await writes(phone, "hi?");
      const { id } = await threadOf(phone);
      await send("sara", id, "yes");
      const out = `wamid.out.${n}`;
      expect((await threadOf(phone)).waiting_since).toBeNull();
      await report(out, "failed", 131047);
      await report(out, "failed", 131047);
      expect((await threadOf(phone)).waiting_since).not.toBeNull();
      expect((await events(id)).filter((e) => e.event_type === "conversation.message_failed")).toHaveLength(1);
    });

    it("a failure after the chat was closed opens it again; arrived after all, nobody waits", async () => {
      const phone = phoneOf();
      await writes(phone, "where is it?");
      const { id } = await threadOf(phone);
      await send("sara", id, "on its way");
      const out = `wamid.out.${n}`;
      expect((await call("sara", "POST", `/v1/conversations/${id}/status`, { status: "closed", upTo: await last(id) })).statusCode).toBeLessThan(300);
      expect(await threadOf(phone)).toMatchObject({ status: "closed", waiting_since: null });
      await report(out, "failed", 131026);
      const again = await threadOf(phone);
      expect(again.status).toBe("open");
      expect(again.waiting_since).not.toBeNull();
      await report(out, "delivered");
      expect((await threadOf(phone)).waiting_since).toBeNull();
    });

    it("a real answer that got lost waits, though a short one before it arrived and the chat was closed", async () => {
      const phone = phoneOf();
      await writes(phone, "thanks");
      const { id } = await threadOf(phone);
      await call("sara", "POST", `/v1/conversations/${id}/settle`, { upTo: await last(id) });
      await db.query("update conversation_messages set occurred_at = now() - interval '60 days' where conversation_id = $1", [id]);
      await writes(phone, "price?");
      await send("sara", id, "one moment");
      await send("sara", id, "500");
      const out = `wamid.out.${n}`;
      await send("sara", id, "anything else?");
      await call("sara", "POST", `/v1/conversations/${id}/status`, { status: "closed", upTo: await last(id) });
      await report(out, "failed", 131026);
      const t = await threadOf(phone);
      expect(t).toMatchObject({ status: "open" });
      // Since this answer, not since an old "thanks".
      expect(Date.now() - t.waiting_since.getTime()).toBeLessThan(60_000);
      // No flow for "a customer writes" starts from that.
      expect((await events(id)).filter((e) => e.event_type === "conversation.waiting").at(-1)!.payload).toMatchObject({ why: "answer_failed" });
      await call("sara", "POST", `/v1/conversations/${id}/settle`, { upTo: await last(id) });
      await report(out, "failed", 131026);
      expect((await threadOf(phone)).waiting_since).toBeNull();
    });

    it("closed while the answer was on its way: refused, the chat is open again until it is sent", async () => {
      const phone = phoneOf();
      await writes(phone, "where?");
      const { id } = await threadOf(phone);
      let answer: (r: Response) => void = () => undefined;
      meta = () => new Promise<Response>((r) => { answer = r; });
      const sending = send("sara", id, "on its way");
      await vi.waitFor(() => expect(asked).toHaveLength(1));
      await call("sara", "POST", `/v1/conversations/${id}/status`, { status: "closed", upTo: await last(id) });
      expect((await threadOf(phone)).status).toBe("closed");
      answer(says(400, 131026, "Undeliverable")());
      const lost = (await sending).json<{ id: string }>();
      expect((await threadOf(phone)).status).toBe("open");
      expect((await threadOf(phone)).waiting_since).not.toBeNull();
      meta = took;
      expect((await call("sara", "POST", `/v1/conversations/${id}/messages/${lost.id}/retry`, { requestId: randomUUID(), seen: await last(id) })).json()).toMatchObject({ state: "accepted" });
      expect((await threadOf(phone)).waiting_since).toBeNull();
    });

    it("closing while something newer waits changes nothing and says nothing happened", async () => {
      const phone = phoneOf();
      await writes(phone, "one");
      const { id } = await threadOf(phone);
      const seen = await last(id);
      await writes(phone, "two");
      await call("sara", "POST", `/v1/conversations/${id}/status`, { status: "closed", upTo: seen });
      expect((await threadOf(phone)).status).toBe("open");
      expect((await events(id)).filter((e) => e.event_type === "conversation.status_changed")).toHaveLength(0);
    });

    it("a colleague's answer that perhaps arrived is told as well", async () => {
      const phone = phoneOf();
      await writes(phone, "hello?");
      const { id } = await threadOf(phone);
      const seen = await last(id);
      meta = () => { throw new Error("socket hang up"); };
      expect((await send("omar", id, "yes")).json()).toMatchObject({ state: "uncertain" });
      meta = took;
      expect((await call("sara", "POST", `/v1/conversations/${id}/messages`, { requestId: randomUUID(), text: "yes", seen })).body).toContain("answered-meanwhile");
    });

    it("after 24 hours only an approved template goes out, with all its values", async () => {
      const phone = phoneOf();
      await writes(phone, "hi?");
      const { id } = await threadOf(phone);
      await db.query("update conversations set last_inbound_at = now() - interval '25 hours' where id = $1", [id]);
      expect((await send("sara", id, "late")).body).toContain("window-closed");
      expect(asked).toHaveLength(0);
      expect((await call("sara", "GET", "/v1/conversations/templates")).json<{ templates: { name: string }[] }>().templates.map((t) => t.name)).toEqual(["follow_up", "big_sale"]);
      expect((await send("sara", id, "", { template: "waiting_one" })).body).toContain("template-not-ready");
      expect((await send("sara", id, "", { template: "follow_up", params: [] })).statusCode).toBe(422);
      const sent = (await send("sara", id, "", { template: "follow_up", params: ["Nada"] })).json();
      expect(sent).toMatchObject({ state: "accepted", kind: "template", text: "أهلا Nada، بخصوص طلبك" });
      expect(asked[0]).toMatchObject({ type: "template", template: { name: "follow_up" } });
    });

    it("an offer does not go to who asked for none", async () => {
      const phone = phoneOf();
      await writes(phone, "stop");
      const thread = await threadOf(phone);
      // "Stop" was read: nobody has to answer it.
      expect(thread.waiting_since).toBeNull();
      expect((await call("sara", "GET", `/v1/conversations/${thread.id}`)).json()).toMatchObject({ noOffers: true });
      expect((await send("sara", thread.id, "", { template: "big_sale" })).json()).toMatchObject({ state: "failed", errorCode: "opted_out" });
      expect(asked).toHaveLength(0);
    });

    it("what the server left half done is swept: unread to a person, unfinished to unclear", async () => {
      const phone = phoneOf();
      await writes(phone, "hi?");
      const { id } = await threadOf(phone);
      await db.query("update conversation_messages set handled = 'reading', created_at = now() - interval '11 minutes' where conversation_id = $1", [id]);
      await db.query("select conversation_refresh($1, $2)", [ORG, id]);
      expect((await threadOf(phone)).waiting_since).toBeNull();
      await db.query(`insert into conversation_messages (organization_id, conversation_id, direction, channel, kind, body, sender, status, created_at)
        values ($1, $2, 'out', 'whatsapp', 'text', 'cut off', 'person', 'sending', now() - interval '6 minutes')`, [ORG, id]);
      const keeper = new ThreadKeeper({ pool, clock: { now: () => new Date() }, changed: () => undefined });
      await keeper.sweep((_t, e) => { throw e; });
      expect((await threadOf(phone)).waiting_since).not.toBeNull();
      expect((await db.query("select status from conversation_messages where conversation_id = $1 and direction = 'out'", [id])).rows).toEqual([{ status: "uncertain" }]);
    });

    it("a thread that can't be written stops no answer, and Meta is asked to bring the message again", async () => {
      const phone = phoneOf();
      const id = wamid();
      await db.query("create or replace function inbox_test_break() returns trigger language plpgsql as $$ begin raise exception 'broken'; end $$");
      await db.query(`create trigger inbox_test_break before insert on conversation_messages for each row when (new.organization_id = '${ORG}') execute function inbox_test_break()`);
      try {
        expect((await writes(phone, "hi?", id)).statusCode).toBe(503);
        expect((await db.query("select done_at from inbound_messages where organization_id = $1 and message_id = $2", [ORG, id])).rows[0].done_at).not.toBeNull();
      } finally {
        await db.query("drop function inbox_test_break() cascade");
      }
      expect((await writes(phone, "hi?", id)).statusCode).toBe(200);
      expect((await threadOf(phone)).waiting_since).not.toBeNull();
    });
  });

  describe("with the rest of SATURN", () => {
    it("an answer to our question is not for a person, and shows in the thread with the question", async () => {
      const phone = "+201055500002";
      const buyer = (await db.query("insert into customers (organization_id, phone, full_name) values ($1, $2, 'Mona') returning id", [ORG, phone])).rows[0].id;
      const o = (await db.query("insert into orders (organization_id, order_number, customer_id, status, total_minor) values ($1, '#7002', $2, 'validated', 10000) returning id", [ORG, buyer])).rows[0].id;
      await db.query("insert into payments (organization_id, order_id, method, amount_minor, currency, status) values ($1, $2, 'cod', 10000, 'EGP', 'pending')", [ORG, o]);
      const task = (await db.query("insert into cod_tasks (organization_id, order_id, status, due_at) values ($1, $2, 'pending', now() + interval '1 day') returning id", [ORG, o])).rows[0].id;
      const asks = await call("owner", "POST", `/v1/confirmations/${task}/send`);
      expect(asks.statusCode, asks.body).toBeLessThan(300);
      await writes(phone, "1");
      expect((await db.query("select status from orders where id = $1", [o])).rows[0].status).toBe("confirmed");
      const thread = await threadOf(phone);
      expect(thread).toMatchObject({ waiting_since: null, unread_count: 0, customer_id: buyer });
      const rows = (await db.query("select direction, sender, handled, status from conversation_messages where conversation_id = $1 order by seq", [thread.id])).rows;
      expect(rows[0]).toMatchObject({ direction: "out", sender: "automation", status: "accepted" });
      expect(rows.find((r) => r.direction === "in")).toMatchObject({ handled: "confirmation" });
    });

    it("a ticket's reply goes out, and its clock stops only when WhatsApp took it", async () => {
      await writes("+201055500001", "again me");
      const t = (await call("sara", "POST", "/v1/tickets", { customerId: customer, type: "complaint", subject: "Late", body: "where?" })).json<{ id: string }>().id;
      meta = says(400, 131026, "Message undeliverable");
      const failed = (await call("sara", "POST", `/v1/tickets/${t}/reply`, { body: "today", internal: false })).json();
      expect(failed).toMatchObject({ sent: false, state: "failed" });
      expect((await call("sara", "GET", `/v1/support/tickets/${t}`)).json()).toMatchObject({ firstResponseAt: null });
      meta = took;
      expect((await call("sara", "POST", `/v1/tickets/${t}/reply`, { body: "today, sorry", internal: false })).json()).toMatchObject({ sent: true });
      const detail = (await call("sara", "GET", `/v1/support/tickets/${t}`)).json<{ firstResponseAt: string | null; messages: { state: string | null }[] }>();
      expect(detail.firstResponseAt).not.toBeNull();
      expect(detail.messages.map((m) => m.state)).toEqual([null, "failed", "accepted"]);
      expect((await call("sara", "POST", `/v1/tickets/${t}/reply`, { body: "only for us", internal: true })).json()).toMatchObject({ sent: false });
      expect(asked).toHaveLength(2);
    });

    it("a ticket shows what waits in the chat, its reply answers it, and a colleague's answer is told", async () => {
      const phone = phoneOf();
      const buyer = (await db.query("insert into customers (organization_id, phone) values ($1, $2) returning id", [ORG, phone])).rows[0].id;
      await writes(phone, "is it late?");
      const t = (await call("sara", "POST", "/v1/tickets", { customerId: buyer, type: "complaint", subject: "Late" })).json<{ id: string }>().id;
      const shown = (await call("sara", "GET", `/v1/support/tickets/${t}`)).json<{ canSend: boolean; chat: { id: string; seen: number; waiting: { text: string }[] } }>();
      expect(shown).toMatchObject({ canSend: true, chat: { waiting: [{ text: "is it late?" }] } });
      await send("omar", shown.chat.id, "no");
      const early = await call("sara", "POST", `/v1/tickets/${t}/reply`, { body: "no!", internal: false, seen: shown.chat.seen });
      expect(early.body).toContain("answered-meanwhile");
      await writes(phone, "and now?");
      const now = (await call("sara", "GET", `/v1/support/tickets/${t}`)).json<typeof shown>();
      expect((await call("sara", "POST", `/v1/tickets/${t}/reply`, { body: "today", internal: false, seen: now.chat.seen })).json()).toMatchObject({ sent: true });
      expect((await threadOf(phone)).waiting_since).toBeNull();
    });

    it("an answer given by phone is written down without sending, also after 24 hours", async () => {
      const phone = phoneOf();
      const buyer = (await db.query("insert into customers (organization_id, phone) values ($1, $2) returning id", [ORG, phone])).rows[0].id;
      await writes(phone, "call me");
      await db.query("update conversations set last_inbound_at = now() - interval '25 hours' where contact_key = $1", [phone]);
      const t = (await call("sara", "POST", "/v1/tickets", { customerId: buyer, type: "general", subject: "Call" })).json<{ id: string }>().id;
      expect((await call("sara", "POST", `/v1/tickets/${t}/reply`, { body: "x", internal: false })).body).toContain("window-closed");
      expect((await call("sara", "POST", `/v1/tickets/${t}/reply`, { body: "called\u0000 them", internal: false, recordOnly: true })).json()).toMatchObject({ sent: false });
      expect((await call("sara", "GET", `/v1/support/tickets/${t}`)).json<{ firstResponseAt: string | null }>().firstResponseAt).not.toBeNull();
      expect(asked).toHaveLength(0);
    });

    it("a customer's old number gets nothing of theirs once it is somebody else's", async () => {
      const [old, now] = [phoneOf(), phoneOf()];
      const ali = (await db.query("insert into customers (organization_id, phone, full_name) values ($1, $2, 'Ali') returning id", [ORG, old])).rows[0].id;
      await writes(old, "I am Ali");
      const first = await threadOf(old);
      await db.query("update customers set phone = $2 where id = $1", [ali, now]);
      const huda = (await db.query("insert into customers (organization_id, phone, full_name) values ($1, $2, 'Huda') returning id", [ORG, old])).rows[0].id;
      const opened = (await call("sara", "POST", "/v1/conversations/open", { customerId: ali })).json<{ id: string }>();
      expect(opened.id).not.toBe(first.id);
      expect((await threadOf(now)).id).toBe(opened.id);
      // Kept as Ali's extra number, it is still Huda's.
      await db.query("insert into customer_phones (organization_id, customer_id, phone) values ($1, $2, $3)", [ORG, ali, old]);
      await db.query("update conversations set last_message_at = now() + interval '1 minute' where id = $1", [first.id]);
      await db.query("delete from conversations where id = $1", [opened.id]);
      expect((await call("sara", "POST", "/v1/conversations/open", { customerId: ali })).json<{ id: string }>().id).not.toBe(first.id);
      await writes(old, "I am Huda");
      expect((await threadOf(old)).customer_id).toBe(huda);
    });

    it("a ticket's reply never goes to a number linked by hand that is not the customer's", async () => {
      const [stranger, own] = [phoneOf(), phoneOf()];
      const mona = (await db.query("insert into customers (organization_id, phone) values ($1, $2) returning id", [ORG, own])).rows[0].id;
      await writes(stranger, "hi");
      const linked = await call("sara", "POST", `/v1/conversations/${(await threadOf(stranger)).id}/customer`, { customerId: mona });
      expect(linked.statusCode, linked.body).toBeLessThan(300);
      await writes(own, "hi, Mona here");
      const t = (await call("sara", "POST", "/v1/tickets", { customerId: mona, type: "general", subject: "x" })).json<{ id: string }>().id;
      expect((await call("sara", "POST", `/v1/tickets/${t}/reply`, { body: "private", internal: false })).json()).toMatchObject({ sent: true });
      expect(asked).toHaveLength(1);
      expect(String(asked[0]!.to)).toContain(own.slice(1));
    });

    it("a confirmation whose thread failed to be written is no work for a person when Meta brings it again", async () => {
      const phone = phoneOf();
      const buyer = (await db.query("insert into customers (organization_id, phone) values ($1, $2) returning id", [ORG, phone])).rows[0].id;
      const o = (await db.query("insert into orders (organization_id, order_number, customer_id, status, total_minor) values ($1, $2, $3, 'validated', 10000) returning id", [ORG, `#${phone.slice(-6)}`, buyer])).rows[0].id;
      await db.query("insert into payments (organization_id, order_id, method, amount_minor, currency, status) values ($1, $2, 'cod', 10000, 'EGP', 'pending')", [ORG, o]);
      const task = (await db.query("insert into cod_tasks (organization_id, order_id, status, due_at) values ($1, $2, 'pending', now() + interval '1 day') returning id", [ORG, o])).rows[0].id;
      expect((await call("owner", "POST", `/v1/confirmations/${task}/send`)).statusCode).toBeLessThan(300);
      const id = wamid();
      const broken = vi.spyOn(ThreadKeeper.prototype, "received").mockRejectedValueOnce(new Error("no connection"));
      expect((await writes(phone, "1", id)).statusCode).toBe(503);
      broken.mockRestore();
      expect((await db.query("select status from orders where id = $1", [o])).rows[0].status).toBe("confirmed");
      expect((await writes(phone, "1", id)).statusCode).toBe(200);
      const thread = await threadOf(phone);
      expect(thread.waiting_since).toBeNull();
      expect((await db.query("select handled from conversation_messages where conversation_id = $1 and direction = 'in'", [thread.id])).rows).toEqual([{ handled: "confirmation" }]);
      expect((await events(thread.id)).filter((e) => e.event_type === "conversation.waiting")).toHaveLength(0);
    });

    it("a hand-over waits for a person, once, and a ticket can be made from the chat", async () => {
      const keeper = new ThreadKeeper({ pool, clock: { now: () => new Date() }, changed: () => undefined });
      const thread = await threadOf("+201055500001");
      await call("sara", "POST", `/v1/conversations/${thread.id}/settle`, { upTo: 999_999_999 });
      expect((await threadOf("+201055500001")).waiting_since).toBeNull();
      const ask = { key: "run node", userId: ids.omar!, why: "asks for a discount" };
      expect(await keeper.handOver(ORG, order, ask)).toMatchObject({ ok: true, already: false });
      expect(await keeper.handOver(ORG, order, ask)).toMatchObject({ ok: true, already: true });
      expect(await threadOf("+201055500001")).toMatchObject({ unread_count: 1, assigned_to: ids.omar });
      expect((await events(thread.id)).filter((e) => e.event_type === "conversation.waiting").at(-1)!.payload).toMatchObject({ why: "handed_over" });
      const silent = (await db.query("insert into customers (organization_id, phone) values ($1, '+201055500009') returning id", [ORG])).rows[0].id;
      const lone = (await db.query("insert into orders (organization_id, order_number, customer_id) values ($1, '#7009', $2) returning id", [ORG, silent])).rows[0].id;
      expect(await keeper.handOver(ORG, lone, { ...ask, key: "x" })).toEqual({ ok: false, reason: "no_conversation" });

      const body = { requestId: randomUUID(), type: "complaint", subject: "Discount" };
      const made = await call("omar", "POST", `/v1/conversations/${thread.id}/ticket`, body);
      expect(made.statusCode, made.body).toBe(201);
      expect((await call("omar", "POST", `/v1/conversations/${thread.id}/ticket`, body)).json()).toEqual(made.json());
      expect((await db.query("select customer_id, order_id from tickets where id = $1", [made.json<{ id: string }>().id])).rows[0]).toEqual({ customer_id: customer, order_id: order });
    });

    it("merging two customers brings the conversation along", async () => {
      const phone = phoneOf();
      const twin = (await db.query("insert into customers (organization_id, phone, full_name) values ($1, $2, 'Nada A') returning id", [ORG, phone])).rows[0].id;
      await writes(phone, "it is me");
      const merged = await call("owner", "POST", "/v1/customers-merge", { sourceId: twin, targetId: customer });
      expect(merged.statusCode, merged.body).toBeLessThan(300);
      expect(await threadOf(phone)).toMatchObject({ customer_id: customer });
    });
  });

  describe("taking care of a conversation", () => {
    it("closing keeps what is new open; a new question opens it again, an answer to a question does not", async () => {
      const phone = phoneOf();
      await writes(phone, "one?");
      const { id } = await threadOf(phone);
      const seen = await last(id);
      await writes(phone, "two?");
      expect((await call("sara", "POST", `/v1/conversations/${id}/status`, { status: "closed", upTo: seen })).json()).toEqual({ status: "open" });
      expect((await call("sara", "POST", `/v1/conversations/${id}/status`, { status: "closed", upTo: await last(id) })).json()).toEqual({ status: "closed" });
      await writes(phone, "stop");
      expect(await threadOf(phone)).toMatchObject({ status: "closed" });
      await writes(phone, "three?");
      expect(await threadOf(phone)).toMatchObject({ status: "open", unread_count: 1 });
    });

    it("two people can't take one conversation, and only who may answer can have it", async () => {
      const phone = phoneOf();
      await writes(phone, "hi?");
      const { id } = await threadOf(phone);
      const take = (who: string) => call(who, "POST", `/v1/conversations/${id}/assign`, { userId: ids[who], from: null });
      expect((await Promise.all([take("sara"), take("omar")])).map((r) => r.statusCode).sort()).toEqual([200, 409]);
      const now = (await threadOf(phone)).assigned_to;
      for (const bad of [ids.packer, ids.stranger, randomUUID()]) expect((await call("owner", "POST", `/v1/conversations/${id}/assign`, { userId: bad, from: now })).statusCode).toBe(422);
      expect((await call("owner", "POST", `/v1/conversations/${id}/assign`, { userId: null, from: now })).json()).toEqual({ assignedTo: null });
    });

    it("a person's choice of customer stays when the number writes again", async () => {
      const phone = phoneOf();
      await writes(phone, "hi?");
      const { id } = await threadOf(phone);
      expect((await call("sara", "POST", `/v1/conversations/${id}/customer`, { customerId: customer })).statusCode).toBe(200);
      const foreign = (await db.query("insert into customers (organization_id, phone) values ($1, '+201055500077') returning id", [OTHER])).rows[0].id;
      expect((await call("sara", "POST", `/v1/conversations/${id}/customer`, { customerId: foreign })).statusCode).toBe(404);
      await call("sara", "POST", `/v1/conversations/${id}/customer`, { customerId: null });
      await db.query("insert into customers (organization_id, phone) values ($1, $2)", [ORG, phone]);
      await writes(phone, "me again");
      expect(await threadOf(phone)).toMatchObject({ customer_id: null, linked_by_hand: true });
    });

    it("pages through many conversations without losing or repeating one", async () => {
      await db.query(
        `insert into conversations (organization_id, contact_key, contact_phone, contact_name, last_message_at)
         select $1, '+2012' || lpad(g::text, 8, '0'), '+2012' || lpad(g::text, 8, '0'), 'Many ' || g, date_trunc('milliseconds', now()) - make_interval(secs => g / 3) from generate_series(1, 120) g`, [ORG]);
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const page: { conversations: { id: string }[]; nextCursor: string | null } = (await call("sara", "GET", `/v1/conversations?limit=17${cursor ? `&cursor=${cursor}` : ""}`)).json();
        seen.push(...page.conversations.map((x) => x.id));
        cursor = page.nextCursor;
      } while (cursor);
      const all = Number((await db.query("select count(*) from conversations where organization_id = $1 and status = 'open'", [ORG])).rows[0].count);
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen).toHaveLength(all);
      const found = async (q: string) => (await call("sara", "GET", `/v1/conversations?search=${encodeURIComponent(q)}`)).json<{ conversations: { customerName: string | null }[] }>().conversations.length;
      expect(await found("#7001")).toBeGreaterThan(0);
      expect(await found("01055500001")).toBe(1);
      expect(await found("100%")).toBe(0);
    });
  });

  describe("who may", () => {
    it("another business sees and reaches nothing", async () => {
      const { id } = await threadOf("+201055500001");
      expect((await call("stranger", "GET", "/v1/conversations")).json()).toMatchObject({ conversations: [] });
      expect((await call("stranger", "GET", `/v1/conversations/${id}`)).statusCode).toBe(404);
      expect((await call("stranger", "GET", `/v1/conversations/${id}/messages`)).statusCode).toBe(404);
      for (const [path, body] of [["messages", { requestId: randomUUID(), text: "x", seen: 1 }], ["notes", { requestId: randomUUID(), text: "x" }], ["settle", { upTo: 1 }], ["status", { status: "closed", upTo: 1 }],
        ["assign", { userId: null }], ["customer", { customerId: null }], ["ticket", { requestId: randomUUID(), type: "general", subject: "x" }], ["read", { upTo: 1 }]] as const) {
        expect((await call("stranger", "POST", `/v1/conversations/${id}/${path}`, body)).statusCode, path).toBe(404);
      }
      expect(asked).toHaveLength(0);
    });

    it("the database itself lets people add only their own notes and unsent answers", async () => {
      const { id } = await threadOf("+201055500001");
      const insert = (more: string, values: string) => asUser(db, ids.sara!, () => db.query(`insert into conversation_messages (organization_id, conversation_id, kind, body, ${more}) values ('${ORG}', '${id}', 'text', 'forged', ${values})`));
      await expect(insert("direction, sender, handled", "'in', 'customer', 'none'")).rejects.toThrow(/row-level security/);
      await expect(insert("direction, sender, author_id, status", `'out', 'person', '${ids.omar}', 'sending'`)).rejects.toThrow(/row-level security/);
      await expect(insert("direction, sender, author_id, status", `'out', 'person', '${ids.sara}', 'accepted'`)).rejects.toThrow(/row-level security/);
      await expect(asUser(db, ids.sara!, () => db.query("update conversation_messages set body = 'changed'"))).rejects.toThrow(/permission denied/);
      await expect(asUser(db, ids.sara!, () => db.query("delete from conversation_messages"))).rejects.toThrow(/permission denied/);
      const foreign = await asUser(db, ids.stranger!, () => db.query("select 1 from conversation_messages where organization_id = $1", [ORG]));
      expect(foreign.rowCount).toBe(0);
    });

    it("phones are hidden from who may not see them, and can't be found by searching", async () => {
      await db.query("update organizations set access_policy = 'approved' where id = $1", [ORG]);
      try {
        await member("masked", "finance");
        const list = await call("masked", "GET", "/v1/conversations?search=Nada");
        expect(list.statusCode, list.body).toBe(200);
        expect(list.json<{ conversations: unknown[] }>().conversations.length).toBeGreaterThan(0);
        expect(list.body).not.toContain("1055500001");
        expect((await call("masked", "GET", "/v1/conversations?search=01055500001")).json()).toMatchObject({ conversations: [] });
        // A number in the words, cut where the list cuts, in a name, and as a file's name.
        const phone = phoneOf();
        await webhook({ contacts: [{ wa_id: phone.slice(1), profile: { name: "Zizi 01234567891" } }], messages: [
          { id: wamid(), from: phone.slice(1), type: "document", document: { id: "f", mime_type: "application/pdf", filename: "01234567891.pdf" } },
          { id: wamid(), from: phone.slice(1), type: "text", text: { body: `${"a".repeat(151)} 01234567891 please` } }] });
        const { id } = await threadOf(phone);
        const seen = await call("masked", "GET", "/v1/conversations?search=Zizi");
        expect(seen.json<{ conversations: unknown[] }>().conversations).toHaveLength(1);
        for (const body of [seen.body, (await call("masked", "GET", `/v1/conversations/${id}`)).body, (await call("masked", "GET", `/v1/conversations/${id}/messages`)).body]) expect(body).not.toMatch(/0123456/);
        expect((await call("masked", "GET", "/v1/conversations?search=Zizi%200123")).json<{ conversations: unknown[] }>().conversations).toHaveLength(1);
        expect((await call("masked", "GET", "/v1/conversations?search=0123456")).json()).toMatchObject({ conversations: [] });
        expect((await call("sara", "GET", "/v1/conversations?search=a&search=b")).statusCode).toBeLessThan(500);
        expect((await call("sara", "GET", "/v1/conversations?search=a%00b")).statusCode).toBe(200);
      } finally {
        await db.query("update organizations set access_policy = 'current' where id = $1", [ORG]);
      }
    });

    it("who may only read can't change, who may neither sees nothing, and a program can't write to customers", async () => {
      const { id } = await threadOf("+201055500001");
      expect((await call("packer", "POST", `/v1/conversations/${id}/messages`, { requestId: randomUUID(), text: "x", seen: 1 })).statusCode).toBe(403);
      const key = await call("owner", "POST", "/v1/api-keys", { name: "bot", scopes: ["customers:read", "customers:write"] });
      expect(key.statusCode, key.body).toBeLessThan(300);
      const secret = Object.values(key.json<Record<string, unknown>>()).concat(Object.values((key.json<{ apiKey?: object }>().apiKey ?? {}) as object)).find((v) => typeof v === "string" && v.startsWith("ohk_") && v.length > 30) as string;
      const bot = (method: "GET" | "POST", url: string, payload?: object) => app.inject({ method, url, headers: { "x-api-key": secret }, ...(payload ? { payload } : {}) });
      for (const path of ["", "/counts", "/people", "/templates", `/${id}`, `/${id}/messages`]) expect((await bot("GET", `/v1/conversations${path}`)).body, path).toContain("people-only");
      expect((await bot("POST", `/v1/conversations/${id}/messages`, { requestId: randomUUID(), text: "x", seen: 1 })).body).toContain("people-only");
      expect(asked).toHaveLength(0);
    });
  });

  it("old words are emptied only after the owner's period, and never while the customer waits", async () => {
    const [done, waits] = [phoneOf(), phoneOf()];
    for (const p of [done, waits]) await writes(p, "old words");
    const [a, b] = [await threadOf(done), await threadOf(waits)];
    await call("sara", "POST", `/v1/conversations/${a.id}/settle`, { upTo: 999_999_999 });
    await db.query("update conversation_messages set created_at = now() - interval '60 days' where conversation_id = any($1::uuid[])", [[a.id, b.id]]);
    const rules = new MessageRulesService({ pool, settings: { get: async (_t, _k, f) => f, set: async (_t, _k, v) => v } });
    const words = async (id: string) => (await db.query("select body from conversation_messages where conversation_id = $1", [id])).rows[0].body;
    await rules.clean((_t, e) => { throw e; });
    expect(await words(a.id)).toBe("old words");
    await db.query("insert into tenant_settings (organization_id, key, value) values ($1, 'automation.keep_days', '{\"days\": 30}')", [ORG]);
    await rules.clean((_t, e) => { throw e; });
    expect(await words(a.id)).toBeNull();
    expect(await words(b.id)).toBe("old words");
  });

  it("without WhatsApp nothing is sent and nothing says so", async () => {
    const { id } = await threadOf("+201055500001");
    await db.query("update provider_connections set active = false where organization_id = $1", [ORG]);
    expect((await send("sara", id, "hello")).body).toContain("not-connected");
    expect(asked).toHaveLength(0);
    const before = (await db.query("select count(*) from conversation_messages where conversation_id = $1 and body = 'hello'", [id])).rows[0].count;
    expect(before).toBe("0");
  });
});
