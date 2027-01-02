import { createHmac, randomBytes, randomUUID } from "node:crypto";

import Redis from "ioredis";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { argon2Hasher } from "../src/contexts/platform/auth/passwords";
import { ConfirmationService } from "../src/contexts/sales/confirmations/service";
import { MessageLog } from "../src/contexts/integration/connections/message-log";
import { inboundWhatsAppTexts, OrgMessenger } from "../src/contexts/integration/connections/messaging";
import { systemClock } from "@saturn/shared";
import { CodService } from "../src/contexts/sales/risk/service";
import { ConnectionService } from "../src/contexts/integration/connections/service";
import { SecretVault } from "../src/contexts/integration/connections/vault";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { runWithUser } from "../src/infrastructure/supabase/request-context";
import { buildFullApp } from "../src/wiring";

/**
 * The credentials center end to end: the owner connects WhatsApp from the
 * dashboard, secrets are stored encrypted and never returned, other roles
 * can't see the vault, and a signed WhatsApp reply confirms the order.
 */
const databaseUrl =
  process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-0000000c0e01";
const PASSWORD = "correct-horse-battery";
const SECRETS_KEY = randomBytes(32).toString("base64");

describe.skipIf(!runDbTests)("credentials center", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  let app: ReturnType<typeof buildFullApp>;
  let redis: Redis;
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}` });
  const sku = `CC-${randomUUID().slice(0, 6)}`;
  let previousKey: string | undefined;

  async function member(who: string, role: string) {
    const id = randomUUID();
    ids[who] = id;
    const email = `${who}-${id}@cc.test`;
    await client.query("insert into users (id, email, password_hash, full_name) values ($1, $2, $3, $4)",
      [id, email, await argon2Hasher.hash(PASSWORD), who]);
    await client.query("insert into memberships (organization_id, user_id, role) values ($1, $2, $3)", [ORG, id, role]);
    const login = await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email, password: PASSWORD } });
    tokens[who] = login.json<{ token: string }>().token;
  }

  beforeAll(async () => {
    previousKey = process.env.OPERIX_SECRETS_KEY;
    process.env.OPERIX_SECRETS_KEY = SECRETS_KEY;
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'cc-test', 'CC')", [ORG]);
    redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 1 });
    app = buildFullApp(pool, redis, { logger: false });
    await app.ready();
    await member("owner", "owner");
    await member("sales", "sales_agent");
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("delete from users where email like '%@cc.test'");
    await client.end();
    await pool.end();
    redis?.disconnect();
    if (previousKey === undefined) delete process.env.OPERIX_SECRETS_KEY;
    else process.env.OPERIX_SECRETS_KEY = previousKey;
  });

  it("lists the providers to the owner only", async () => {
    const owner = await app.inject({ method: "GET", url: "/v1/connections/providers", headers: as("owner") });
    expect(owner.json()).toMatchObject({ vaultConfigured: true });
    expect(owner.json<{ providers: { id: string }[] }>().providers.map((p) => p.id)).toContain("whatsapp_cloud");
    const sales = await app.inject({ method: "GET", url: "/v1/connections", headers: as("sales") });
    expect(sales.statusCode).toBe(403);
  });

  it("connects WhatsApp: secrets are encrypted at rest and never returned", async () => {
    const res = await app.inject({
      method: "POST", url: "/v1/connections", headers: as("owner"),
      payload: {
        provider: "whatsapp_cloud",
        values: { phone_number_id: "1098765", access_token: "EAAG-very-secret-token", app_secret: "meta-app-secret" },
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.body).not.toContain("very-secret");
    expect(res.body).not.toContain("meta-app-secret");
    const created = res.json<{
      id: string; webhookPath: string; config: Record<string, string>;
      secrets: Record<string, { set: boolean; hint: string | null }>;
    }>();
    ids.connection = created.id;
    expect(created.config).toMatchObject({ phone_number_id: "1098765", template_language: "ar" });
    expect(created.secrets.access_token).toEqual({ set: true, hint: "••••oken" });
    expect(created.secrets.verify_token!.set).toBe(true); // generated
    expect(created.webhookPath).toBe(`/v1/webhooks/connections/${created.id}`);

    const { rows } = await client.query<{ secrets_enc: string }>(
      "select secrets_enc from provider_connections where id = $1", [created.id]);
    expect(rows[0]!.secrets_enc.startsWith("v1.")).toBe(true);
    expect(rows[0]!.secrets_enc).not.toContain("very-secret");

    const audit = await client.query<{ after: unknown }>(
      "select after from audit_log where organization_id = $1 and action = 'connection.created'", [ORG]);
    expect(JSON.stringify(audit.rows)).not.toContain("very-secret");
  });

  it("an empty secret keeps the stored one; a duplicate label is refused", async () => {
    const patched = await app.inject({
      method: "PATCH", url: `/v1/connections/${ids.connection}`, headers: as("owner"),
      payload: { values: { access_token: "", business_account_id: "555" } },
    });
    expect(patched.statusCode, patched.body).toBe(200);
    expect(patched.json<{ secrets: Record<string, { hint: string }> }>().secrets.access_token!.hint).toBe("••••oken");
    const dup = await app.inject({
      method: "POST", url: "/v1/connections", headers: as("owner"),
      payload: { provider: "whatsapp_cloud", values: { phone_number_id: "1", access_token: "x", app_secret: "y" } },
    });
    expect(dup.statusCode).toBe(409);
    const missing = await app.inject({
      method: "POST", url: "/v1/connections", headers: as("owner"),
      payload: { provider: "twilio_sms", values: { account_sid: "AC1" } },
    });
    expect(missing.statusCode).toBe(422);
    expect(missing.body).toContain("Auth token");
  });

  it("the vault is invisible to a sales agent, but sending on the business's behalf works", async () => {
    const seen = await client.query("begin").then(async () => {
      await client.query("set local role ops_app");
      await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: ids.sales })]);
      const r = await client.query<{ n: number }>("select count(*)::int as n from provider_connections");
      await client.query("rollback");
      return r.rows[0]!.n;
    });
    expect(seen).toBe(0);

    const vault = new SecretVault({ key: SECRETS_KEY });
    const service = new ConnectionService({ pool, vault });
    const creds = await runWithUser(ids.sales!, () => service.credentialsFor(ORG, "whatsapp_cloud"));
    expect(creds?.secrets.access_token).toBe("EAAG-very-secret-token");

    const sent: { url: string; body: unknown }[] = [];
    const messenger = new OrgMessenger(service, async (url, init) => {
      sent.push({ url, body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ messages: [{ id: "wamid.1" }] }));
    });
    const result = await runWithUser(ids.sales!, () =>
      messenger.send(ORG, { to: "+201011112222", body: "hello", purpose: "transactional" }));
    expect(result).toEqual({ channel: "whatsapp", providerMessageId: "wamid.1" });
    expect(sent[0]!.url).toBe("https://graph.facebook.com/v25.0/1098765/messages");
    expect(sent[0]!.body).toMatchObject({ to: "+201011112222", type: "text", text: { body: "hello" } });
  });

  it("testing a custom API on a private network is refused", async () => {
    const created = await app.inject({
      method: "POST", url: "/v1/connections", headers: as("owner"),
      payload: { provider: "custom_http", label: "internal", values: { base_url: "https://169.254.169.254", auth_value: "x" } },
    });
    expect(created.statusCode, created.body).toBe(201);
    const tested = await app.inject({
      method: "POST", url: `/v1/connections/${created.json<{ id: string }>().id}/test`, headers: as("owner") });
    expect(tested.json()).toMatchObject({ ok: false, status: "failed" });
    expect(tested.body).toContain("private network");
  });

  it("Meta's verification handshake echoes the challenge only with the right token", async () => {
    const vault = new SecretVault({ key: SECRETS_KEY });
    const { rows } = await client.query<{ secrets_enc: string }>(
      "select secrets_enc from provider_connections where id = $1", [ids.connection]);
    const verify = vault.decrypt(rows[0]!.secrets_enc).verify_token!;
    const ok = await app.inject({ method: "GET",
      url: `/v1/webhooks/connections/${ids.connection}?hub.mode=subscribe&hub.verify_token=${verify}&hub.challenge=4242` });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toBe("4242");
    const bad = await app.inject({ method: "GET",
      url: `/v1/webhooks/connections/${ids.connection}?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1` });
    const twice = await app.inject({ method: "GET",
      url: `/v1/webhooks/connections/${ids.connection}?hub.mode=subscribe&hub.verify_token=${verify}&hub.verify_token=x&hub.challenge=1` });
    expect(twice.statusCode).toBe(403);
    expect(bad.statusCode).toBe(403);
  });

  it("a signed WhatsApp reply «أيوه» confirms the customer's order; an unsigned one is rejected", async () => {
    const loc = await app.inject({ method: "POST", url: "/v1/locations", headers: as("owner"),
      payload: { type: "warehouse", name: "WH", code: `CC-${randomUUID().slice(0, 4)}` } });
    const locationId = loc.json<{ id: string }>().id;
    const product = await app.inject({ method: "POST", url: "/v1/products", headers: as("owner"),
      payload: { nameAr: "كوب", nameEn: "Mug" } });
    const productId = product.json<{ id: string }>().id;
    await app.inject({ method: "PATCH", url: `/v1/products/${productId}`, headers: as("owner"), payload: { status: "active" } });
    const variant = await app.inject({ method: "POST", url: "/v1/variants", headers: as("owner"), payload: { productId, sku, priceMinor: 12000 } });
    await app.inject({ method: "POST", url: "/v1/inventory/adjustments", headers: as("owner"),
      payload: { variantId: variant.json<{ id: string }>().id, locationId, bucket: "on_hand", delta: 5, reason: "FOUND" } });
    const order = await app.inject({ method: "POST", url: "/v1/orders",
      headers: { ...as("owner"), "idempotency-key": randomUUID() },
      payload: {
        customer: { phone: "01055443322", fullName: "هبة" },
        address: { line1: "1 Street", city: "Cairo", governorate: "Cairo" },
        lines: [{ sku, quantity: 1, unitPriceMinor: 12000 }],
        payment: { method: "cod" },
      } });
    expect(order.statusCode, order.body).toBe(201);
    const orderId = order.json<{ order: { id: string } }>().order.id;
    const validated = await app.inject({ method: "POST", url: `/v1/orders/${orderId}/validate`,
      headers: as("owner"), payload: { locationId } });
    expect(validated.json<{ status: string }>().status, validated.body).toBe("validated");

    const says = (id: string, body: string, at = Date.now()) => JSON.stringify({ entry: [{ changes: [{ value: { messages: [
      { from: "201055443322", id, type: "text", timestamp: String(Math.floor(at / 1000)), text: { body } }] } }] }] });
    const send = (body: string) => app.inject({ method: "POST", url: `/v1/webhooks/connections/${ids.connection}`,
      headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${createHmac("sha256", "meta-app-secret").update(body).digest("hex")}` }, payload: body });
    const orderStatus = async () => (await client.query<{ status: string }>("select status from orders where id = $1", [orderId])).rows[0]!.status;
    // Nobody asked about this order yet: no word of the customer's may confirm or cancel it.
    for (const [i, word] of ["2", "لا", "no", "أيوه"].entries()) expect((await send(says(`wamid.early.${i}`, word))).statusCode).toBe(200);
    expect(await orderStatus()).toBe("validated");
    const taskStatus = async () => (await client.query<{ status: string }>("select status from cod_tasks where order_id = $1", [orderId])).rows[0]!.status;
    expect(await taskStatus()).toBe("pending");
    // A wish to cancel in so many words is read by a person, asked or not.
    await send(says("wamid.wish", "عايز الغي الاوردر لو سمحت"));
    expect([await orderStatus(), await taskStatus()]).toEqual(["validated", "needs_agent"]);
    await client.query("update cod_tasks set status = 'pending' where order_id = $1", [orderId]);
    await client.query("update cod_tasks set sends = 1, first_sent_at = now() - interval '1 hour', last_sent_at = now() - interval '1 hour' where order_id = $1", [orderId]);
    // Written before the question, and read only now.
    await send(says("wamid.old", "لا", Date.now() - 3 * 3_600_000));
    expect(await orderStatus()).toBe("validated");
    // A colleague asked something else in between: the answer is for them.
    const thread = (await client.query<{ id: string }>("select id from conversations where organization_id = $1 and contact_phone = '+201055443322'", [ORG])).rows[0]!.id;
    const person = (await client.query<{ id: string }>(
      `insert into conversation_messages (organization_id, conversation_id, direction, channel, kind, body, sender, status, occurred_at)
       values ($1, $2, 'out', 'whatsapp', 'text', '1 or 2 pieces?', 'person', 'accepted', now() - interval '1 minute') returning id`, [ORG, thread])).rows[0]!.id;
    await send(says("wamid.pieces", "2"));
    expect(await orderStatus()).toBe("validated");
    expect((await client.query("select handled from conversation_messages where provider_message_id = 'wamid.pieces'")).rows).toEqual([{ handled: "needs_person" }]);
    await client.query("update conversation_messages set occurred_at = now() - interval '2 hours' where id = $1", [person]);

    const payload = says("wamid.in.1", "أيوه");
    const unsigned = await app.inject({ method: "POST", url: `/v1/webhooks/connections/${ids.connection}`,
      headers: { "content-type": "application/json" }, payload });
    expect(unsigned.statusCode).toBe(401);

    const signature = `sha256=${createHmac("sha256", "meta-app-secret").update(payload).digest("hex")}`;
    const signed = await app.inject({ method: "POST", url: `/v1/webhooks/connections/${ids.connection}`,
      headers: { "content-type": "application/json", "x-hub-signature-256": signature }, payload });
    expect(signed.json(), signed.body).toEqual({ ok: true, processed: 1 });
    expect(await orderStatus()).toBe("confirmed");
  });

  it("follow-ups: first request with buttons, resend after the gap, then hand to a person", async () => {
    const vault = new SecretVault({ key: SECRETS_KEY });
    const service = new ConnectionService({ pool, vault });
    const sent: { body: Record<string, unknown> }[] = [];
    const messenger = new OrgMessenger(service, async (_url, init) => {
      sent.push({ body: JSON.parse(String(init?.body)) });
      return new Response(JSON.stringify({ messages: [{ id: `wamid.${sent.length}` }] }));
    });
    const confirmations = new ConfirmationService({
      releaseStock: async () => 0,
      pool,
      cod: new CodService({ pool, clock: systemClock }),
      lifecycle: {} as never,
      exceptions: {} as never,
      messenger,
      clock: systemClock,
    });
    const orderId = (await client.query<{ id: string }>(
      "update orders set status = 'validated' where id = (select id from orders where organization_id = $1 order by created_at desc limit 1) returning id", [ORG])).rows[0]!.id;
    const task = (await client.query<{ id: string }>(
      `insert into cod_tasks (organization_id, order_id, status, channel, due_at, created_at)
       values ($1, $2, 'pending', 'whatsapp', now() + interval '1 day', now() - interval '10 minutes') returning id`,
      [ORG, orderId])).rows[0]!.id;
    const age = (hours: number) => client.query(
      "update cod_tasks set last_sent_at = now() - make_interval(hours => $2), sending_at = null where id = $1", [task, hours]);
    const state = async () => (await client.query<{ sends: number; status: string; last_channel: string }>(
      "select sends, status, last_channel from cod_tasks where id = $1", [task])).rows[0]!;

    await confirmations.runFollowUps();
    expect(await state()).toMatchObject({ sends: 1, status: "pending", last_channel: "whatsapp" });
    expect(sent.at(-1)!.body).toMatchObject({ type: "interactive", interactive: { type: "button" } });

    await confirmations.runFollowUps(); // too soon: nothing
    expect((await state()).sends).toBe(1);
    await age(5); await confirmations.runFollowUps();
    await age(5); await confirmations.runFollowUps();
    expect((await state()).sends).toBe(3);
    await age(5); await confirmations.runFollowUps();
    expect(await state()).toMatchObject({ sends: 3, status: "needs_agent" });
    await client.query("delete from cod_tasks where id = $1", [task]);
  });

  it("follow-ups: an outage waits and tries again; a refusal or an undelivered message goes to a person", async () => {
    const service = new ConnectionService({ pool, vault: new SecretVault({ key: SECRETS_KEY }) });
    let answer = () => new Response(JSON.stringify({ error: { message: "down", code: 131016 } }), { status: 503 });
    let calls = 0;
    const log = new MessageLog(pool);
    const messenger = new OrgMessenger(service, async () => { calls++; return answer(); }, log);
    const confirmations = new ConfirmationService({
      releaseStock: async () => 0,
      pool, cod: new CodService({ pool, clock: systemClock }), lifecycle: {} as never, exceptions: {} as never, messenger, clock: systemClock,
    });
    const orderId = (await client.query<{ id: string }>(
      "update orders set status = 'validated' where id = (select id from orders where organization_id = $1 order by created_at desc limit 1) returning id", [ORG])).rows[0]!.id;
    const open = async () => (await client.query<{ id: string }>(
      `insert into cod_tasks (organization_id, order_id, status, channel, due_at, created_at)
       values ($1, $2, 'pending', 'whatsapp', now() + interval '1 day', now() - interval '10 minutes') returning id`, [ORG, orderId])).rows[0]!.id;
    const state = async (id: string) => (await client.query("select sends, status, send_failures, last_send_error, next_send_at > now() as waits from cod_tasks where id = $1", [id])).rows[0]!;
    const close = (id: string) => client.query("delete from cod_tasks where id = $1", [id]);

    let task = await open();
    await confirmations.runFollowUps();
    await confirmations.runFollowUps(); // the wait is respected
    expect(calls).toBe(1);
    expect(await state(task)).toMatchObject({ sends: 0, status: "pending", send_failures: 1, waits: true, last_send_error: expect.stringContaining("down") });
    for (let i = 0; i < 6; i++) {
      await client.query("update cod_tasks set next_send_at = now() where id = $1", [task]);
      await confirmations.runFollowUps();
    }
    expect(calls).toBe(5);
    expect((await state(task)).status).toBe("needs_agent");
    await close(task);

    // Perhaps it arrived: a program doesn't ask a second time, a person calls.
    task = await open();
    answer = () => new Response("bad gateway", { status: 502 });
    await confirmations.runFollowUps();
    await confirmations.runFollowUps();
    expect(calls).toBe(6);
    expect(await state(task)).toMatchObject({ sends: 1, status: "needs_agent" });
    await close(task);

    task = await open();
    answer = () => new Response(JSON.stringify({ error: { message: "not a WhatsApp number", code: 131026 } }), { status: 400 });
    await confirmations.runFollowUps();
    expect(await state(task)).toMatchObject({ sends: 0, status: "needs_agent" });
    await close(task);

    task = await open();
    answer = () => new Response(JSON.stringify({ messages: [{ id: "wamid.lost" }] }));
    await confirmations.runFollowUps();
    expect(await state(task)).toMatchObject({ sends: 1, status: "pending", last_send_error: null });
    await log.report(ORG, [{ messageId: "wamid.lost", status: "failed", errorCode: "131026", errorDetail: "Undeliverable" }]);
    await confirmations.runFollowUps();
    expect(await state(task)).toMatchObject({ sends: 1, status: "needs_agent" });
    await close(task);
  });

  it("by message: a tap answers its own order, another day plans a call, and the reason is asked once", async () => {
    const service = new ConnectionService({ pool, vault: new SecretVault({ key: SECRETS_KEY }) });
    const sent: { interactive?: { type: string; body: { text: string }; action: { buttons?: { reply: { id: string } }[]; sections?: { rows: { id: string }[] }[] } } }[] = [];
    const messenger = new OrgMessenger(service, async (_url, init) => {
      sent.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ messages: [{ id: `wamid.tap${sent.length}` }] }));
    });
    const now = new Date("2026-12-30T12:00:00Z");
    // Only the order's step is replaced; the rest is the real service on the real database.
    const lifecycle = {
      transition: async (_org: string, id: string, to: string, _a: unknown, _n: unknown, o: { cancelReason?: string }) => {
        await client.query("update orders set status = $2, cancel_reason = $3 where id = $1", [id, to, o.cancelReason ?? null]);
        return { to };
      },
    };
    const confirmations = new ConfirmationService({
      releaseStock: async () => 0,
      pool, cod: new CodService({ pool, clock: systemClock }), lifecycle: lifecycle as never, exceptions: {} as never, messenger,
      clock: { now: () => now }, asksByMessage: async () => true,
    });
    const base = (await client.query("select customer_id, phone from orders o join customers c on c.id = o.customer_id where o.organization_id = $1 order by o.created_at desc limit 1", [ORG])).rows[0]!;
    const make = async (number: string) => {
      const order = (await client.query("insert into orders (organization_id, order_number, customer_id, status, subtotal_minor, total_minor) values ($1, $2, $3, 'validated', 100, 100) returning id", [ORG, number, base.customer_id])).rows[0]!.id as string;
      const task = (await client.query("insert into cod_tasks (organization_id, order_id, status, channel, due_at) values ($1, $2, 'pending', 'whatsapp', now()) returning id", [ORG, order])).rows[0]!.id as string;
      return { order, task };
    };
    const older = await make("TAP-1");
    const newer = await make("TAP-2");
    let n = 0;
    const tap = (choiceId: string, messageId = `in.${++n}`, from = base.phone) => confirmations.replyFromPhone(ORG, from, "x", { choiceId, messageId });
    const order = async (id: string) => (await client.query("select status, cancel_reason from orders where id = $1", [id])).rows[0]!;
    const ids = () => { const a = sent.at(-1)!.interactive!.action; return a.buttons?.map((b) => b.reply.id) ?? a.sections![0]!.rows.map((r) => r.id); };

    await confirmations.send(ORG, newer.task);
    expect(ids()).toEqual(["confirm", "cancel", "later"].map((k) => `cod_${k}:${newer.task}`));

    // Another day: three days are offered, and the chosen one plans a call at 10:00 in Cairo.
    await tap(`cod_later:${newer.task}`);
    expect(ids()).toEqual(["2026-12-31", "2027-01-01", "2027-01-02"].map((d) => `cod_day:${newer.task}:${d}`));
    expect(await tap(`cod_day:${newer.task}:2027-01-01`, "in.day")).toMatchObject({ understood: true, outcome: "call_back" });
    await tap(`cod_day:${newer.task}:2027-01-01`, "in.day"); // delivered twice
    const plan = (await client.query("select status, last_result, next_attempt_at, attempts from cod_tasks where id = $1", [newer.task])).rows[0]!;
    expect(plan).toMatchObject({ status: "needs_agent", last_result: "call_back", attempts: 1 });
    expect(plan.next_attempt_at.toISOString()).toBe("2027-01-01T08:00:00.000Z");
    expect((await order(newer.order)).status).toBe("validated");
    expect(await tap(`cod_day:${newer.task}:2026-12-01`)).toMatchObject({ understood: false }); // a day that has passed

    // The older order is still open, but the tap was on the newer one.
    expect(await tap(`cod_cancel:${newer.task}`, "in.cancel")).toMatchObject({ outcome: "cancelled", taskId: newer.task });
    expect(await order(newer.order)).toEqual({ status: "cancelled", cancel_reason: "customer_reply" });
    expect((await order(older.order)).status).toBe("validated");
    const asked = sent.length;
    expect(ids()).toContain(`cod_why:${newer.task}:price`);
    await tap(`cod_cancel:${newer.task}`, "in.cancel");
    expect(sent).toHaveLength(asked);

    // Not from another phone, not made up, and only the first reason counts.
    expect(await tap(`cod_why:${newer.task}:price`, "in.a", "+201055555555")).toBeNull();
    expect(await tap(`cod_why:${newer.task}:price`)).toMatchObject({ understood: true });
    expect(await tap(`cod_why:${newer.task}:other`)).toMatchObject({ understood: false });
    expect((await order(newer.order)).cancel_reason).toBe("price");

    // A typed answer goes to the message it answers.
    const third = await make("TAP-3");
    await confirmations.send(ORG, third.task);
    expect(await confirmations.replyFromPhone(ORG, base.phone, "1", { messageId: "in.typed", answersTo: `wamid.tap${sent.length}` })).toMatchObject({ taskId: third.task, outcome: "confirmed" });
    await confirmations.replyFromPhone(ORG, base.phone, "1", { messageId: "in.typed", answersTo: `wamid.tap${sent.length}` }); // delivered twice

    // An answer never slides to another order: not from an answered message, not from an older copy, not when two wait.
    const [fourth, fifth] = [await make("TAP-4"), await make("TAP-5")];
    await confirmations.send(ORG, fourth.task);
    const first = `wamid.tap${sent.length}`;
    // A double click sends one question; two minutes later a person may ask again.
    await expect(confirmations.send(ORG, fourth.task)).rejects.toMatchObject({ code: "just-sent" });
    await client.query("update cod_tasks set sending_at = now() - interval '121 seconds' where id = $1", [fourth.task]);
    // From a long list pressed twice it is not.
    await expect(confirmations.send(ORG, fourth.task, 60)).rejects.toMatchObject({ code: "just-sent" });
    await confirmations.send(ORG, fourth.task);
    const typed = (text: string, answersTo?: string) => confirmations.replyFromPhone(ORG, base.phone, text, { messageId: `in.${++n}`, ...(answersTo ? { answersTo } : {}) });
    const statuses = async () => Promise.all([fourth, fifth].map(async (x) => (await order(x.order)).status));
    expect(await typed("2", "wamid.unknown")).toBeNull();
    expect(await statuses()).toEqual(["validated", "validated"]);
    await confirmations.send(ORG, fifth.task);
    expect(await typed("2")).toBeNull();
    expect(await statuses()).toEqual(["validated", "validated"]);
    const notes = async (id: string) => (await client.query("select note from order_events where order_id = $1 and event_type = 'note'", [id])).rows.map((r) => r.note as string);
    expect(await notes(fourth.order)).toEqual([expect.stringContaining('Customer wrote "2"')]);
    expect((await client.query("select status from cod_tasks where id = $1", [fifth.task])).rows[0]!.status).toBe("needs_agent");
    // The first copy of a message that was sent twice still finds its order.
    expect(await typed("2", first)).toMatchObject({ taskId: fourth.task, outcome: "cancelled" });
    expect(await statuses()).toEqual(["cancelled", "validated"]);
    expect(await typed("2", first)).toBeNull();
    expect(await statuses()).toEqual(["cancelled", "validated"]);

    // The main number changed after the question went out: the old one is still theirs.
    await client.query("insert into customer_phones (organization_id, customer_id, phone, source) values ($1, $2, $3, 'person')", [ORG, base.customer_id, base.phone]);
    await client.query("update customers set phone = '+201099999777' where id = $1", [base.customer_id]);
    expect(await tap(`cod_later:${fifth.task}`, "in.later")).toMatchObject({ understood: true });
    const questions = sent.length;
    await tap(`cod_later:${fifth.task}`, "in.later"); // delivered twice
    expect(sent).toHaveLength(questions);
    expect(await notes(fifth.order)).toContain("Customer asked by message for a call on another day.");
    expect(await tap(`cod_confirm:${fifth.task}`)).toMatchObject({ outcome: "confirmed" });

    // "Stop" to an open question: the order stays, and a person hears of it.
    const halt = await make("TAP-S");
    await confirmations.send(ORG, halt.task);
    await confirmations.leaveWithAll(ORG, base.phone, "no, stop", `in.${++n}`);
    expect((await order(halt.order)).status).toBe("validated");
    expect(await notes(halt.order)).toEqual([expect.stringContaining("no, stop")]);
    expect((await client.query("select status from cod_tasks where id = $1", [halt.task])).rows[0]!.status).toBe("needs_agent");
    await client.query("delete from orders where id = $1", [halt.order]);

    // Nobody asked this customer anything: a wish to cancel is still read by a person, small talk is not a task.
    const quiet = await make("TAP-Q");
    await typed("صباح الخير");
    expect(await notes(quiet.order)).toEqual([]);
    await typed("كنسل الاوردر لو سمحت");
    expect((await order(quiet.order)).status).toBe("validated");
    expect(await notes(quiet.order)).toEqual([expect.stringContaining("كنسل")]);
    expect((await client.query("select status from cod_tasks where id = $1", [quiet.task])).rows[0]!.status).toBe("needs_agent");
    await client.query("delete from orders where id = $1", [quiet.order]);

    // Two orders nobody asked about: a "no" is noted on both, and both keep their turn to be asked.
    const fresh = [await make("TAP-N1"), await make("TAP-N2")];
    expect(await typed("لا")).toBeNull();
    for (const x of fresh) {
      expect(await notes(x.order)).toEqual([expect.stringContaining("had not asked")]);
      expect((await client.query("select status from cod_tasks where id = $1", [x.task])).rows[0]!.status).toBe("pending");
    }
    await client.query("delete from orders where id = any($1::uuid[])", [fresh.map((x) => x.order)]);

    // Two open questions and words that fit neither: both are read by a person.
    const pair = [await make("TAP-P1"), await make("TAP-P2")];
    for (const x of pair) await confirmations.send(ORG, x.task);
    expect(await typed("please cancel both")).toBeNull();
    for (const x of pair) {
      expect(await notes(x.order)).toEqual([expect.stringContaining("please cancel both")]);
      expect((await client.query("select status from cod_tasks where id = $1", [x.task])).rows[0]!.status).toBe("needs_agent");
    }
    // Broken off after the note: the same message, brought again, still hands it over.
    await client.query("update cod_tasks set status = 'pending' where id = $1", [pair[0]!.task]);
    await confirmations.leaveWords(ORG, pair[0]!.order, "please cancel both", `in.${n}`);
    expect(await notes(pair[0]!.order)).toHaveLength(1);
    expect((await client.query("select status from cod_tasks where id = $1", [pair[0]!.task])).rows[0]!.status).toBe("needs_agent");
    await client.query("delete from orders where id = any($1::uuid[])", [pair.map((x) => x.order)]);

    // An answer nobody can read, though it begins like a "no": a person gets it, and nothing is cancelled.
    for (const [i, words] of ["الغي عشان مجاليش رسالة", "cancel it, I found better offers", "هو السعر كام؟"].entries()) {
      const one = await make(`TAP-W${i}`);
      await confirmations.send(ORG, one.task);
      expect(await confirmations.replyFromPhone(ORG, base.phone, words, { messageId: `in.${++n}`, answersTo: `wamid.tap${sent.length}` })).toMatchObject({ understood: false });
      expect((await order(one.order)).status).toBe("validated");
      expect(await notes(one.order)).toEqual([expect.stringContaining(words)]);
      expect((await client.query("select status from cod_tasks where id = $1", [one.task])).rows[0]!.status).toBe("needs_agent");
      await client.query("delete from orders where id = $1", [one.order]);
    }
    await client.query("delete from customer_phones where customer_id = $1", [base.customer_id]);
    await client.query("update customers set phone = $2 where id = $1", [base.customer_id, base.phone]);
    await client.query("delete from orders where id = any($1::uuid[])", [[older.order, newer.order, third.order, fourth.order, fifth.order]]);
  });

  it("a delivery report needs Meta's signature and is kept as the provider's word", async () => {
    const payload = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: "wamid.signed", status: "delivered" }] } }] }] });
    const send = (signature: string) => app.inject({ method: "POST", url: `/v1/webhooks/connections/${ids.connection}`,
      headers: { "content-type": "application/json", "x-hub-signature-256": signature }, payload });
    const kept = async () => (await client.query("select status from message_deliveries where organization_id = $1 and provider_message_id = 'wamid.signed'", [ORG])).rows;
    expect((await send("sha256=00")).statusCode).toBe(401);
    expect(await kept()).toEqual([]);
    expect((await send(`sha256=${createHmac("sha256", "meta-app-secret").update(payload).digest("hex")}`)).statusCode).toBe(200);
    expect(await kept()).toEqual([{ status: "delivered" }]);
  });

  it("a message without a phone number is written down once, and touches nobody", async () => {
    const id = `wamid.nonumber.${Date.now()}`;
    const payload = JSON.stringify({ entry: [{ changes: [{ value: {
      contacts: [{ profile: { name: "A", username: "someone" }, user_id: "EG.123" }],
      messages: [{ from_user_id: "EG.123", id, type: "text", text: { body: "stop" } }] } }] }] });
    const send = () => app.inject({ method: "POST", url: `/v1/webhooks/connections/${ids.connection}`,
      headers: { "content-type": "application/json", "x-hub-signature-256": `sha256=${createHmac("sha256", "meta-app-secret").update(payload).digest("hex")}` }, payload });
    const optOuts = async () => (await client.query<{ n: number }>("select count(*)::int as n from marketing_opt_outs where organization_id = $1", [ORG])).rows[0]!.n;
    const before = await optOuts();
    for (let i = 0; i < 2; i++) expect((await send()).statusCode).toBe(200);
    const audit = (await client.query<{ after: unknown }>("select after from audit_log where organization_id = $1 and action = 'connection.message_without_number' and after->>'messageId' = $2", [ORG, id])).rows;
    expect(audit).toEqual([{ after: { messageId: id, askedToStop: true } }]);
    expect(await optOuts()).toBe(before);
  });

  it("a tapped WhatsApp button is read as the answer", () => {
    const texts = inboundWhatsAppTexts({ entry: [{ changes: [{ value: { messages: [
      { from: "201", id: "x", type: "interactive", interactive: { button_reply: { id: "cod_cancel", title: "❌ إلغاء الطلب" } } }] } }] }] });
    expect(texts[0]!.text).toBe("2");
    const own = inboundWhatsAppTexts({ entry: [{ changes: [{ value: { messages: [
      { from: "201", id: "y", context: { id: "wamid.q" }, type: "interactive", interactive: { list_reply: { id: "cod_why:t:price", title: "Price" } } }] } }] }] });
    expect(own[0]).toEqual({ from: "201", messageId: "y", text: "Price", choiceId: "cod_why:t:price", answersTo: "wamid.q" });
  });

  it("removing a connection deletes its secrets", async () => {
    const del = await app.inject({ method: "DELETE", url: `/v1/connections/${ids.connection}`, headers: as("owner") });
    expect(del.statusCode).toBe(204);
    const { rows } = await client.query("select 1 from provider_connections where id = $1", [ids.connection]);
    expect(rows).toHaveLength(0);
  });
});
