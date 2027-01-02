import { createHmac, randomBytes, randomUUID } from "node:crypto";

import { systemClock } from "@saturn/shared";
import Redis from "ioredis";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { FlowRunner } from "../src/contexts/automation/flows/runner";
import { AlertWatchService } from "../src/contexts/analytics/kpis/watch-service";
import { MarketingGate } from "../src/contexts/integration/connections/marketing-gate";
import { MessageLog } from "../src/contexts/integration/connections/message-log";
import { MessagingError, OrgMessenger } from "../src/contexts/integration/connections/messaging";
import type { ProviderFetch } from "../src/contexts/integration/connections/providers";
import { ConnectionService } from "../src/contexts/integration/connections/service";
import { SecretVault } from "../src/contexts/integration/connections/vault";
import { InboxService } from "../src/contexts/integration/webhook-inbox/service";
import { InboxWorker } from "../src/contexts/integration/webhook-inbox/worker";
import { PROVIDER_KEY, WhatsAppGateway } from "../src/contexts/integration/whatsapp/gateway";
import { storedWebhook, WhatsAppInbound } from "../src/contexts/integration/whatsapp/inbound";
import { metaAdapter } from "../src/contexts/integration/whatsapp/meta/adapter";
import { WhatsAppMonitor } from "../src/contexts/integration/whatsapp/monitor";
import { openWaAdapter } from "../src/contexts/integration/whatsapp/openwa/adapter";
import { MessageOutbox } from "../src/contexts/integration/whatsapp/outbox";
import { TypedChoices } from "../src/contexts/integration/whatsapp/typed-choices";
import { backgroundJobs } from "../src/operations/background-jobs";
import { argon2Hasher } from "../src/contexts/platform/auth/passwords";
import { TenantSettingsService } from "../src/contexts/platform/settings/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { withOrg } from "../src/infrastructure/supabase/with-org";
import { ThreadKeeper } from "../src/contexts/support/conversations/thread-keeper";
import { buildFullApp } from "../src/wiring";
import { customerMessage, fakeOpenWa, storedMessage } from "./helpers/fake-openwa";

/**
 * The whole WhatsApp chain with a local database and two invented providers:
 * the same calling code through both, the shared queue, answers coming back,
 * and how a connection's state is kept. Nothing leaves this computer.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const ORG = "00000000-0000-4000-8000-0000000c0e77";
const SESSION = "0a941dac-a965-45e7-b318-74ae8be134f0";
const BASE = "http://openwa.test.internal:2785";
const CUSTOMER = "+201055512345";

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("WhatsApp through either provider", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const db = new Client({ connectionString: databaseUrl });
  const vault = new SecretVault({ key: randomBytes(32).toString("base64") });
  let time = new Date();
  const clock = { now: () => time };
  const later = (minutes: number) => { time = new Date(time.getTime() + minutes * 60_000); };

  let gateway = fakeOpenWa({ baseUrl: BASE, apiKey: "owa_key_1234", sessionId: SESSION, webhookSecret: "s".repeat(20) });
  let meta: { body: Record<string, unknown>; url: string }[] = [];
  let metaNext: (() => Response | Promise<Response>)[] = [];
  let looks: Record<string, unknown> = {};
  const net: ProviderFetch = async (url, init, timeoutMs) => {
    if (url.startsWith(BASE)) return gateway.fetch(url, init, timeoutMs);
    if (!url.startsWith("https://graph.facebook.com/")) throw new Error(`no network in tests: ${url}`);
    if (init?.method !== "POST") return new Response(JSON.stringify(url.includes("subscribed_apps") ? { data: [{}] } : url.includes("primary_funding_id") ? { primary_funding_id: "1" } : looks));
    const next = metaNext.shift();
    if (next) return next();
    meta.push({ url, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    return new Response(JSON.stringify({ messages: [{ id: `wamid.${randomUUID()}` }] }));
  };
  const connections = new ConnectionService({ pool, vault });
  const settings = new TenantSettingsService(pool);
  const whatsapp = new WhatsAppGateway({ connections, settings, adapters: [metaAdapter(net), openWaAdapter({ fetch: net, internal: [BASE], sleep: async () => undefined })] });
  const log = new MessageLog(pool);
  const choices = new TypedChoices(pool);
  const threads = new ThreadKeeper({ pool, clock: systemClock, changed: () => undefined });
  const marketing = new MarketingGate(pool);
  const naps: number[] = [];
  const messenger = new OrgMessenger(connections, net, log, marketing, threads, { gateway: whatsapp, choices, sleep: async (ms) => void naps.push(ms) });
  const outbox = new MessageOutbox({ pool, messenger, clock });
  const audited: { action: string; after?: unknown }[] = [];
  const audit = { record: async (e: { action: string; after?: unknown }) => void audited.push(e) } as never;
  const heard: { text: string; choiceId?: string }[] = [];
  const inbound = new WhatsAppInbound({
    audit, connections, messageLog: log, marketing, threads, outbox, choices,
    automationReply: async (_tenant, m) => { heard.push(m); return m.choiceId ? { orderId: null } : null; },
  });
  const monitor = new WhatsAppMonitor({ pool, gateway: whatsapp, inbound, audit, clock });

  const connect = {
    meta: () => connections.create(ORG, null, { provider: "whatsapp_cloud", values: { phone_number_id: "111", business_account_id: "222", access_token: "meta-token-abc", app_secret: "app-secret" } }),
    openwa: () => connections.create(ORG, null, { provider: "whatsapp_openwa", values: { base_url: BASE, session_id: SESSION, api_key: "owa_key_1234", webhook_secret: "s".repeat(20) } }),
  };
  const choose = (provider: string | null) => settings.set(ORG, PROVIDER_KEY, { provider });
  const row = async (key: string) => (await db.query("select * from message_outbox where organization_id = $1 and dedupe_key = $2", [ORG, key])).rows[0];
  const thread = async () => (await db.query("select direction, body, status, provider_message_id, handled from conversation_messages where organization_id = $1 order by seq", [ORG])).rows;
  const say = (key: string, more: object = {}) => outbox.enqueue(ORG, { key, source: "orders", message: { to: "01055512345", body: `news ${key}`, purpose: "notice" as never, ...more } });

  beforeAll(async () => {
    process.env.OPENWA_INTERNAL_ORIGINS = BASE;
    await db.connect();
    await db.query("delete from organizations where id = $1", [ORG]);
    await db.query("insert into organizations (id, slug, name) values ($1, 'wa-two', 'WA')", [ORG]);
  });
  beforeEach(async () => {
    for (const t of ["message_outbox", "message_choices", "message_deliveries", "inbound_messages", "conversations", "marketing_opt_outs", "marketing_sends", "provider_connections", "integration_inbox"]) await db.query(`delete from ${t} where organization_id = $1`, [ORG]);
    await choose(null);
    gateway = fakeOpenWa({ baseUrl: BASE, apiKey: "owa_key_1234", sessionId: SESSION, webhookSecret: "s".repeat(20) });
    [meta, metaNext, looks] = [[], [], { display_phone_number: "+20 100", verified_name: "Shop", status: "CONNECTED", quality_rating: "GREEN" }];
    audited.length = 0; heard.length = 0;
    time = new Date();
  });
  afterAll(async () => {
    delete process.env.OPENWA_INTERNAL_ORIGINS;
    await db.query("delete from organizations where id = $1", [ORG]);
    await db.end();
    await pool.end();
  });

  it("the same calling code sends through whichever provider the business chose", async () => {
    await connect.meta(); await connect.openwa();
    // What a module does. It never learns who carries it.
    const tell = () => messenger.send(ORG, { to: CUSTOMER, body: "Your order left.", purpose: "notice" as never });
    expect((await tell()).providerMessageId).toMatch(/^wamid/);
    await choose("whatsapp_openwa");
    expect((await tell()).providerMessageId).toMatch(/^true_201055512345@c\.us_/);
    await choose("whatsapp_cloud");
    await tell();
    expect([meta.length, gateway.sent.length]).toEqual([2, 1]);
    expect(meta[0]!.body).toMatchObject({ to: CUSTOMER, text: { body: "Your order left." } });
    expect((await db.query("select provider, count(*)::int as n from message_deliveries where organization_id = $1 group by 1 order by 1", [ORG])).rows)
      .toEqual([{ provider: "whatsapp_cloud", n: 2 }, { provider: "whatsapp_openwa", n: 1 }]);
  });

  it("never falls over to the other provider: a chosen one that is gone sends nothing", async () => {
    await connect.meta();
    const owa = await connect.openwa();
    await choose("whatsapp_openwa");
    gateway.setStatus("disconnected", { engineLoaded: false });
    await expect(messenger.send(ORG, { to: CUSTOMER, body: "x", purpose: "reply" })).rejects.toMatchObject({ failure: "account" });
    await connections.remove(ORG, owa.id);
    expect(await messenger.hasWhatsApp(ORG)).toBe(false);
    expect(meta).toHaveLength(0);
  });

  it("a template becomes plain words where none exist, and is used where they do", async () => {
    await connect.meta(); await connect.openwa();
    const m = { to: CUSTOMER, body: "Hello Mona, order 7", purpose: "notice" as never, templateName: "order_news", templateParams: ["Mona", "7"] };
    await messenger.send(ORG, m);
    await choose("whatsapp_openwa");
    await messenger.send(ORG, m);
    expect(meta[0]!.body).toMatchObject({ type: "template", template: { name: "order_news" } });
    expect(gateway.sent[0]!.body.text).toBe("Hello Mona, order 7");
  });

  it("buttons go out as numbered lines, and a typed number comes back as the tap", async () => {
    await connect.openwa();
    const ids = ["flow:run:node:yes", "flow:run:node:no"];
    await messenger.send(ORG, { to: CUSTOMER, body: "Still want it?", purpose: "notice" as never, only: "whatsapp", buttons: [{ id: ids[0]!, title: "Yes" }, { id: ids[1]!, title: "No" }] });
    expect(gateway.sent[0]!.body.text).toBe("Still want it?\n\n1. Yes\n2. No\nReply with the number of your choice.");
    const at = { tenantId: ORG, connectionId: randomUUID(), provider: "whatsapp_openwa" as const, numbered: true };
    const account = (await whatsapp.active(ORG))!;
    const answer = JSON.parse(gateway.signed("message.received", customerMessage(CUSTOMER, "٢")).payload) as unknown;
    const news = account.adapter.read(answer, account.account, new Date());
    await inbound.process(at, news);
    expect(heard).toEqual([expect.objectContaining({ choiceId: ids[1], text: "No" })]);
    // The same webhook again changes nothing. A second "2" belongs to no question any more: read as words it would cancel an order.
    await inbound.process(at, news);
    await inbound.process(at, account.adapter.read(JSON.parse(gateway.signed("message.received", customerMessage(CUSTOMER, "2")).payload), account.account, new Date()));
    await inbound.process(at, account.adapter.read(JSON.parse(gateway.signed("message.received", customerMessage(CUSTOMER, "I have 2 questions")).payload), account.account, new Date()));
    expect(heard.map((m) => m.text)).toEqual(["No", "I have 2 questions"]);
    expect((await thread()).map((m) => [m.direction, m.handled])).toEqual([["out", null], ["in", "flow"], ["in", "needs_person"], ["in", "needs_person"]]);
  });

  it("two open questions: the number alone is not guessed, a quoted one is understood", async () => {
    await connect.openwa();
    const ask = (q: string) => messenger.send(ORG, { to: CUSTOMER, body: q, purpose: "notice" as never, only: "whatsapp", buttons: [{ id: `${q}:1`, title: "Yes" }, { id: `${q}:2`, title: "No" }] });
    const first = await ask("first"); await ask("second");
    const base = { from: CUSTOMER.slice(1), text: "1" };
    expect(await choices.read(ORG, { ...base, messageId: "a" })).toBeNull();
    expect((await choices.read(ORG, { ...base, messageId: "b", answersTo: first.providerMessageId! }))?.choiceId).toBe("first:1");
    await db.query("update message_choices set asked_at = now() - interval '80 hours' where organization_id = $1", [ORG]);
    expect(await choices.read(ORG, { ...base, text: "٢", messageId: "c" })).toBeNull();
    // Nobody ever asked this one with numbers: as before.
    expect(await choices.read(ORG, { ...base, from: "201099999999", messageId: "d" })).toMatchObject({ text: "1" });
  });

  it("the queue sends once for one key, in the caller's transaction", async () => {
    await connect.openwa();
    await withOrg(pool, ORG, async (c) => { await outbox.enqueue(ORG, { key: "k", source: "orders", message: { to: CUSTOMER, body: "gone", purpose: "reply" } }, c); throw new Error("the change failed"); }).catch(() => undefined);
    expect(await row("k")).toBeUndefined();
    expect(await say("a")).toMatchObject({ duplicate: false });
    expect(await say("a")).toMatchObject({ duplicate: true });
    await Promise.all([outbox.runAll(), outbox.runAll()]);
    await outbox.runAll();
    expect(gateway.sent).toHaveLength(1);
    const sent = await row("a");
    expect(sent).toMatchObject({ status: "accepted", provider: "whatsapp_openwa", next_attempt_at: null, recipient: CUSTOMER });
    expect(gateway.sent[0]!.key).toBe(sent.id);
  });

  it("refuses at once what can never be sent", async () => {
    await expect(say("bad", { to: "12" })).rejects.toBeInstanceOf(MessagingError);
    await expect(say("bad", { body: "x".repeat(5000) })).rejects.toMatchObject({ providerCode: "too-long" });
    await expect(say("bad", { media: { kind: "image", url: "http://x.test/a.png" } })).rejects.toMatchObject({ providerCode: "bad-media-address" });
    expect(await row("bad")).toBeUndefined();
  });

  it("OpenWA: an answer that got lost is repeated with the same name and never sent twice", async () => {
    await connect.openwa();
    await say("lost");
    gateway.failNext("timeout-after-sending");
    await outbox.runAll();
    expect(await row("lost")).toMatchObject({ status: "uncertain", attempts: 1 });
    expect(await thread()).toEqual([]);
    later(2);
    await outbox.runAll();
    expect(await row("lost")).toMatchObject({ status: "accepted", attempts: 2 });
    expect(gateway.sent).toHaveLength(1);
    expect(await thread()).toMatchObject([{ status: "accepted", provider_message_id: gateway.sent[0]!.messageId }]);
  });

  it("OpenWA: not repeated from a changed connection, nor when the gateway itself does not know", async () => {
    const owa = await connect.openwa();
    await say("changed");
    gateway.failNext("timeout-after-sending");
    await outbox.runAll();
    await connections.update(ORG, null, owa.id, { values: { webhook_secret: "t".repeat(20) } });
    later(2);
    await outbox.runAll();
    expect(await row("changed")).toMatchObject({ status: "uncertain", next_attempt_at: null });
    await say("unknown");
    gateway.failNext("error-after-sending");
    await outbox.runAll(); later(2); await outbox.runAll(); later(60); await outbox.runAll();
    expect(await row("unknown")).toMatchObject({ status: "uncertain", next_attempt_at: null, error_code: "IDEMPOTENCY_OUTCOME_UNKNOWN" });
    expect(gateway.sent).toHaveLength(2);
    expect((await thread()).map((m) => m.status)).toEqual(["uncertain", "uncertain"]);
  });

  it("Meta: an unclear send is never repeated, and its own report settles it", async () => {
    const c = await connect.meta();
    await say("m1");
    metaNext = [() => { throw new DOMException("timeout", "TimeoutError"); }];
    await outbox.runAll(); later(120); await outbox.runAll();
    const sent = await row("m1");
    expect(sent).toMatchObject({ status: "uncertain", next_attempt_at: null, attempts: 1 });
    expect(meta).toHaveLength(0);
    const report = { entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "111" }, statuses: [{ id: "wamid.late", status: "delivered", recipient_id: "201055512345", biz_opaque_callback_data: sent.id }] } }] }] };
    await inbound.process({ tenantId: ORG, connectionId: c.id, provider: "whatsapp_cloud", numbered: false }, whatsapp.adapter("whatsapp_cloud")!.read(report, (await whatsapp.active(ORG))!.account, new Date()));
    expect(await row("m1")).toMatchObject({ status: "accepted", provider_message_id: "wamid.late" });
    expect((await outbox.list(ORG, { limit: 10 }))[0]).toMatchObject({ key: "m1", delivery: "delivered" });
  });

  it("tries again after an outage, waits for a broken account, and gives up on a refusal", async () => {
    const c = await connect.meta();
    const no = (status: number, code: number) => () => new Response(JSON.stringify({ error: { code, message: "no" } }), { status });
    await say("outage"); metaNext = [no(400, 130429)];
    await outbox.runAll();
    expect(await row("outage")).toMatchObject({ status: "queued", attempts: 1 });
    later(1); await outbox.runAll();
    expect(await row("outage")).toMatchObject({ status: "accepted", attempts: 2 });
    await say("expired-token"); metaNext = [no(401, 190)];
    await outbox.runAll();
    expect(await row("expired-token")).toMatchObject({ status: "queued", attempts: 0, error_code: "190" });
    expect((await connections.get(ORG, c.id)).status).toBe("failed");
    await outbox.runAll();
    expect(meta).toHaveLength(1);
    later(61); await outbox.runAll();
    expect(await row("expired-token")).toMatchObject({ status: "accepted" });
    await say("not-there"); metaNext = [no(400, 131026)];
    await outbox.runAll();
    expect(await row("not-there")).toMatchObject({ status: "failed", next_attempt_at: null });
    await say("always-down"); metaNext = Array.from({ length: 9 }, () => no(400, 131016));
    for (let i = 0; i < 9; i++) { await outbox.runAll(); later(61); }
    expect(await row("always-down")).toMatchObject({ status: "failed", error_code: "tries_used", attempts: 5 });
  });

  it("waits while nothing is connected, and old news is not sent", async () => {
    await say("wait"); await say("old", { body: "old" });
    await outbox.runAll();
    expect(await row("wait")).toMatchObject({ status: "queued", attempts: 0, error_code: "not_connected" });
    expect(messenger.simulated).toHaveLength(0);
    await db.query("update message_outbox set expires_at = $2 where organization_id = $1 and dedupe_key = 'old'", [ORG, new Date(time.getTime() + 60_000)]);
    await connect.openwa();
    later(61); await outbox.runAll();
    expect(await row("wait")).toMatchObject({ status: "accepted" });
    expect(await row("old")).toMatchObject({ status: "expired" });
    await say("no-longer");
    expect(await outbox.withdraw(ORG, "no-longer")).toBe(true);
    await outbox.runAll();
    expect(gateway.sent).toHaveLength(1);
    expect(await outbox.withdraw(ORG, "wait")).toBe(false);
  });

  it("a server that stopped in the middle leaves nothing in the air", async () => {
    await connect.openwa();
    await say("cut");
    const sender = (await whatsapp.active(ORG))!.sender;
    await db.query("update message_outbox set status = 'sending', claimed_at = $2, sender = $3, attempts = 1 where organization_id = $1", [ORG, new Date(time.getTime() - 10 * 60_000), sender]);
    await outbox.runAll();
    expect(await row("cut")).toMatchObject({ status: "accepted", attempts: 2 });
  });

  it("offers keep to the customer's limits and are not repeated by themselves", async () => {
    await connect.openwa();
    await say("offer", { purpose: "marketing" });
    gateway.failNext("timeout-after-sending");
    await outbox.runAll(); later(5); await outbox.runAll();
    expect(await row("offer")).toMatchObject({ status: "uncertain", next_attempt_at: null, attempts: 1 });
    await marketing.optOut(ORG, CUSTOMER, "test", null);
    await say("offer2", { purpose: "marketing" });
    await outbox.runAll();
    expect(await row("offer2")).toMatchObject({ status: "failed", error_code: "opted_out" });
  });

  it("keeps how each connection stands, tells when it changes, and raises one alert", async () => {
    const owa = await connect.openwa();
    expect(await monitor.check(ORG, "whatsapp_openwa")).toMatchObject({ state: "limited", problems: ["no_webhook"] });
    gateway.state.webhooks.push({ url: `https://api.test/v1/webhooks/connections/${owa.id}`, active: true, events: ["*"] });
    await monitor.runAll();
    expect((await monitor.view(ORG))[0]!.live).toMatchObject({ state: "ready", identity: expect.stringContaining("Shop") });
    gateway.setStatus("qr_ready", {});
    await monitor.runAll();
    expect(await connections.get(ORG, owa.id)).toMatchObject({ status: "failed" });
    const alerts = new AlertWatchService({ pool, settings });
    const count = async () => { await alerts.check(ORG); return (await db.query("select count(*)::int as n from alerts where organization_id = $1 and kind = 'WHATSAPP_DOWN' and resolved_at is null", [ORG])).rows[0].n; };
    expect(await count()).toBe(0);
    await db.query("update provider_connections set live_since = now() - interval '20 minutes' where id = $1", [owa.id]);
    expect(await count()).toBe(1);
    // An older connection of the same provider, in a bad state for ever, is no alarm.
    await db.query("insert into provider_connections (organization_id, provider, label, config, active, live_state, live_since, updated_at) values ($1, 'whatsapp_openwa', 'old', '{}', true, 'stopped', now() - interval '9 days', now() - interval '9 days')", [ORG]);
    gateway.setStatus("ready");
    await monitor.runAll();
    expect(await count()).toBe(0);
    expect(await connections.get(ORG, owa.id)).toMatchObject({ status: "ok", lastError: null });
    expect(audited.filter((a) => a.action === "whatsapp.state_changed").map((a) => (a.after as { state: string }).state)).toEqual(["limited", "ready", "needs_login", "ready"]);
  });

  it("a number written before a question is no answer to it", async () => {
    await connect.openwa();
    await messenger.send(ORG, { to: CUSTOMER, body: "And socks?", purpose: "notice" as never, only: "whatsapp", buttons: [{ id: "up:1", title: "Yes" }, { id: "up:2", title: "No" }] });
    const typed = { from: CUSTOMER.slice(1), text: "1", messageId: "late" };
    expect(await choices.read(ORG, { ...typed, writtenAt: new Date(Date.now() - 60_000) })).toBeNull();
    // A colleague wrote after the question: the number is for them, unless it quotes ours.
    const person = { ...typed, writtenAt: new Date(), personWroteAt: new Date(Date.now() + 500) };
    expect(await choices.read(ORG, person)).toBeNull();
    expect(await choices.read(ORG, { ...typed, text: "1?" })).toBeNull();
    // The whole way: fetched late, it reaches nobody as an answer.
    const now = (await whatsapp.active(ORG))!;
    const late = JSON.parse(gateway.signed("message.received", customerMessage(CUSTOMER, "1", { timestamp: Math.floor(Date.now() / 1000) - 3600 })).payload) as unknown;
    await inbound.process({ tenantId: ORG, connectionId: now.account.connectionId, provider: "whatsapp_openwa", numbered: true }, now.adapter.read(late, now.account, new Date()));
    expect(heard).toEqual([]);
    expect(await choices.read(ORG, typed)).toMatchObject({ choiceId: "up:1" });
  });

  it("a healthy look does not wipe what sending found out", async () => {
    const c = await connect.meta();
    await monitor.check(ORG, "whatsapp_cloud");
    await connections.reportFailure(ORG, c.id, "Template is paused");
    await monitor.check(ORG, "whatsapp_cloud");
    expect(await connections.get(ORG, c.id)).toMatchObject({ status: "failed", lastError: "Template is paused" });
    await messenger.send(ORG, { to: CUSTOMER, body: "x", purpose: "reply" });
    await monitor.check(ORG, "whatsapp_cloud");
    expect(await connections.get(ORG, c.id)).toMatchObject({ status: "ok", lastError: null });
    looks = { ...looks, status: "FLAGGED" };
    expect(await monitor.check(ORG, "whatsapp_cloud")).toMatchObject({ state: "misconfigured" });
    looks = { ...looks, health_status: { can_send_message: "AVAILABLE" } };
    expect(await monitor.check(ORG, "whatsapp_cloud")).toMatchObject({ state: "limited", problems: expect.arrayContaining(["number_not_connected"]) });
  });

  it("after one unclear answer the others wait for the next pass, and old news is not repeated", async () => {
    await connect.openwa();
    await say("one"); later(0.01); await say("two");
    gateway.failNext("timeout-after-sending");
    await outbox.runAll();
    expect([(await row("one")).status, (await row("two")).status]).toEqual(["uncertain", "queued"]);
    await db.query("update message_outbox set expires_at = $2 where organization_id = $1 and dedupe_key = 'one'", [ORG, new Date(time.getTime() + 60_000)]);
    later(3); await outbox.runAll(); await outbox.runAll();
    expect(await row("one")).toMatchObject({ status: "uncertain", next_attempt_at: null, attempts: 2 });
    expect(await row("two")).toMatchObject({ status: "accepted" });
  });

  it("messages that can't go for a reason of their own hold up nobody", async () => {
    await connect.openwa();
    for (let i = 0; i < 5; i++) await say(`sms${i}`, { only: "sms" });
    later(0.01); await say("behind");
    await outbox.runAll();
    expect(await row("behind")).toMatchObject({ status: "accepted" });
  });

  it("an unplaced number is handed to the order's people", async () => {
    await connect.openwa();
    await db.query("insert into message_choices (organization_id, phone, choices, answered_by) values ($1, $2, '[]', 'x')", [ORG, CUSTOMER]);
    const told: unknown[] = [];
    const reader = new WhatsAppInbound({ audit, connections, messageLog: log, marketing, threads, outbox, choices, automationReply: async () => { throw new Error("not for an automation"); },
      confirmations: { leaveWithAll: async (...a: unknown[]) => void told.push(a), replyFromPhone: async () => { throw new Error("not an answer"); } } as never });
    const account = (await whatsapp.active(ORG))!;
    const news = account.adapter.read(JSON.parse(gateway.signed("message.received", customerMessage(CUSTOMER, "2")).payload), account.account, new Date());
    await reader.process({ tenantId: ORG, connectionId: account.account.connectionId, provider: "whatsapp_openwa", numbered: true }, news);
    expect(told).toEqual([[ORG, expect.any(String), "2", expect.any(String)]]);
  });

  it("whoever sends through an ordinary number, they go one after another", async () => {
    await connect.openwa();
    naps.length = 0;
    await Promise.all([1, 2, 3, 4].map((n) => messenger.send(ORG, { to: CUSTOMER, body: `n${n}`, purpose: "reply" })));
    expect(naps.map((ms) => Math.round(ms / 1000))).toEqual([2, 4, 6]);
    await choose("whatsapp_cloud"); await connect.meta(); naps.length = 0;
    await Promise.all([1, 2].map((n) => messenger.send(ORG, { to: CUSTOMER, body: `m${n}`, purpose: "reply" })));
    expect(naps).toEqual([]);
  });

  it("a gateway known to be down is not asked: orders wait instead of going to people", async () => {
    await connect.openwa();
    gateway.setStatus("qr_ready");
    await monitor.check(ORG, "whatsapp_openwa");
    const before = gateway.requests.length;
    await expect(messenger.send(ORG, { to: CUSTOMER, body: "x", purpose: "notice" as never })).rejects.toMatchObject({ failure: "account", providerCode: "gateway-down" });
    expect(gateway.requests.length).toBe(before);
    // A person's own message is tried, and an old look counts for nothing.
    await expect(messenger.send(ORG, { to: CUSTOMER, body: "x", purpose: "reply", inThread: true })).rejects.toMatchObject({ failure: "account" });
    expect(gateway.requests.length).toBeGreaterThan(before);
    gateway.setStatus("ready");
    await db.query("update provider_connections set live_checked_at = now() - interval '20 minutes' where organization_id = $1", [ORG]);
    await messenger.send(ORG, { to: CUSTOMER, body: "x", purpose: "notice" as never });
    expect(gateway.sent).toHaveLength(1);
  });

  it("Meta: cut off in the middle is never sent again", async () => {
    await connect.meta();
    await say("cut");
    const sender = (await whatsapp.active(ORG))!.sender;
    await db.query("update message_outbox set status = 'sending', claimed_at = $2, sender = $3, attempts = 1 where organization_id = $1", [ORG, new Date(time.getTime() - 10 * 60_000), sender]);
    await outbox.runAll(); later(90); await outbox.runAll();
    expect(await row("cut")).toMatchObject({ status: "uncertain", next_attempt_at: null });
    expect(meta).toHaveLength(0);
  });

  it("with SMS connected: after an unclear try no SMS follows, and after a cut-off nothing does", async () => {
    await connect.openwa();
    await connections.create(ORG, null, { provider: "twilio_sms", values: { account_sid: "AC" + "0".repeat(32), auth_token: "tok", from_number: "+15550001111" } });
    await say("unclear");
    gateway.failNext("timeout-after-sending"); await outbox.runAll(); later(2);
    const asked: (string | undefined)[] = [];
    const watching = Object.assign(Object.create(messenger) as OrgMessenger, { send: (...a: Parameters<OrgMessenger["send"]>) => { asked.push(a[1].only); return messenger.send(...a); } });
    await new MessageOutbox({ pool, messenger: watching, clock }).runAll();
    expect(asked).toEqual(["whatsapp"]);
    expect(await row("unclear")).toMatchObject({ status: "accepted", channel: "whatsapp" });
    await say("cut-sms");
    const sender = (await whatsapp.active(ORG))!.sender;
    await db.query("update message_outbox set status = 'sending', claimed_at = $2, sender = $3, attempts = 1 where organization_id = $1 and dedupe_key = 'cut-sms'", [ORG, new Date(time.getTime() - 10 * 60_000), sender]);
    const sent = gateway.sent.length;
    await outbox.runAll();
    expect(await row("cut-sms")).toMatchObject({ status: "uncertain", next_attempt_at: null });
    expect(gateway.sent).toHaveLength(sent);
  });

  it("sent, but not written down: it ends as unclear and is not sent a second time", async () => {
    await connect.openwa();
    await say("lost-note");
    // The database fails once, just when the result is to be kept.
    let broken = true;
    const flaky = new Proxy(pool, { get: (target, key) => key !== "query" ? Reflect.get(target, key, target) : async (...a: unknown[]) => {
      if (broken && (a[1] as unknown[] | undefined)?.[1] === "accepted") { broken = false; throw new Error("no database"); }
      return (target.query as (...x: unknown[]) => unknown)(...a);
    } });
    const problems: unknown[] = [];
    await new MessageOutbox({ pool: flaky, messenger, clock }).runAll((_org, error) => void problems.push(error));
    expect(problems).toHaveLength(1);
    expect(gateway.sent).toHaveLength(1);
    expect(await row("lost-note")).toMatchObject({ status: "sending" });
  });

  it("a person's message counts also to the customer's other number, and in the same second", async () => {
    const customer = (await db.query("insert into customers (organization_id, full_name, phone) values ($1, 'Two Phones', '+201055577701') returning id", [ORG])).rows[0].id as string;
    await db.query("insert into customer_phones (organization_id, customer_id, phone, source) values ($1, $2, '+201055577702', 'person')", [ORG, customer]);
    const v = (await db.query("insert into conversations (organization_id, contact_key, contact_phone, customer_id) values ($1, '+201055577701', '+201055577701', $2) returning id", [ORG, customer])).rows[0].id as string;
    const at = new Date();
    await db.query("insert into conversation_messages (organization_id, conversation_id, direction, channel, kind, body, sender, status, occurred_at) values ($1, $2, 'out', 'whatsapp', 'text', '1 or 2?', 'person', 'accepted', $3)", [ORG, v, at]);
    const secondBefore = new Date(Math.floor(at.getTime() / 1000) * 1000);
    for (const phone of ["201055577701", "+201055577702"]) expect((await threads.personWroteAt(ORG, phone, secondBefore))?.getTime(), phone).toBe(at.getTime());
    expect(await threads.personWroteAt(ORG, "201055577703", at)).toBeNull();
    expect(await threads.personWroteAt(ORG, "201055577701", new Date(at.getTime() - 60_000))).toBeNull();
    await db.query("delete from conversations where id = $1", [v]);
    await db.query("delete from customers where id = $1", [customer]);
  });

  it("a send planned for next week lives until then, and one paused template stops nobody else", async () => {
    await connect.meta();
    await outbox.enqueue(ORG, { key: "week", source: "orders", notBefore: new Date(time.getTime() + 7 * 86_400_000), message: { to: CUSTOMER, body: "w", purpose: "notice" as never } });
    const r = await row("week");
    expect(r.expires_at.getTime()).toBeGreaterThan(r.next_attempt_at.getTime());
    await say("paused"); later(0.01); await say("next");
    metaNext = [() => new Response(JSON.stringify({ error: { code: 132015, message: "paused" } }), { status: 400 })];
    await outbox.runAll();
    expect(await row("next")).toMatchObject({ status: "accepted" });
  });

  it("queued messages go through the provider chosen when they leave", async () => {
    await connect.meta(); await connect.openwa();
    await say("switch");
    await choose("whatsapp_openwa");
    await outbox.runAll();
    expect(await row("switch")).toMatchObject({ status: "accepted", provider: "whatsapp_openwa" });
    expect(meta).toHaveLength(0);
  });

  it("what could not be written down is brought again, by webhook and by catching up", async () => {
    const c = await connect.openwa();
    const broken = new WhatsAppInbound({ audit, connections, messageLog: log, outbox, choices, threads: { ...threads, received: async () => { throw new Error("no database"); }, readBy: async () => undefined, readBefore: async () => undefined, reported: async () => undefined, sent: async () => undefined, personWroteAt: async () => null } });
    const read = storedWebhook({ connections, gateway: whatsapp, inbound: broken });
    const body = JSON.parse(gateway.signed("message.received", customerMessage(CUSTOMER, "hello")).payload) as unknown;
    await expect(read({ organizationId: ORG, payload: { connectionId: c.id, body }, receivedAt: new Date().toISOString() })).rejects.toThrow("Not everything");
    // A delivery kept for another business is nobody's.
    await read({ organizationId: randomUUID(), payload: { connectionId: c.id, body }, receivedAt: new Date().toISOString() });
    const poor = new WhatsAppMonitor({ pool, gateway: whatsapp, inbound: broken, audit, clock });
    await poor.check(ORG, "whatsapp_openwa");
    const reached = async () => (await db.query("select caught_up_to as t from provider_connections where id = $1", [c.id])).rows[0].t.getTime();
    const before = await reached();
    gateway.state.messages.push(storedMessage("false_201055512345@c.us_AGAIN", { chatId: "201055512345@c.us", from: "201055512345@c.us", timestamp: Math.floor(time.getTime() / 1000) + 30 }));
    later(5); await poor.check(ORG, "whatsapp_openwa");
    expect(await reached()).toBe(before);
    await monitor.check(ORG, "whatsapp_openwa");
    expect(await reached()).toBeGreaterThan(before);
  });

  it("the timetable carries out the queue and looks at the connections", async () => {
    const ran: string[] = [];
    const jobs = backgroundJobs({ outbox: { runAll: async () => { ran.push("outbox"); } }, whatsapp: { runAll: async () => { ran.push("look"); } } } as never, async () => 0, {});
    for (const key of ["message-outbox", "whatsapp-health"]) await jobs.find((j) => j.key === key)!.run({ problem: () => undefined, stopping: () => false } as never);
    expect(ran).toEqual(["outbox", "look"]);
  });

  it("an SMS goes out as an SMS, whatever WhatsApp does", async () => {
    await connect.openwa();
    await connections.create(ORG, null, { provider: "twilio_sms", values: { account_sid: "AC" + "0".repeat(32), auth_token: "tok", from_number: "+15550001111" } });
    const texted: string[] = [];
    const withSms: ProviderFetch = async (url, init, ms) => url.includes("twilio") ? (texted.push(url), new Response(JSON.stringify({ sid: "SM1" }), { status: 201 })) : net(url, init, ms);
    const box = new MessageOutbox({ pool, messenger: new OrgMessenger(connections, withSms, log, marketing, threads, { gateway: whatsapp, choices }), clock });
    await say("sms", { only: "sms" });
    await box.runAll();
    expect(await row("sms")).toMatchObject({ status: "accepted", channel: "sms" });
    expect([texted.length, gateway.sent.length]).toEqual([1, 0]);
  });

  it("warns when the chosen provider was taken away", async () => {
    await connect.meta();
    await choose("whatsapp_openwa");
    const alerts = new AlertWatchService({ pool, settings });
    await db.query("update tenant_settings set updated_at = now() - interval '20 minutes' where organization_id = $1 and key = $2", [ORG, PROVIDER_KEY]);
    await alerts.check(ORG);
    expect((await db.query("select 1 from alerts where organization_id = $1 and kind = 'WHATSAPP_DOWN' and resolved_at is null", [ORG])).rowCount).toBe(1);
    await choose(null);
    await alerts.check(ORG);
  });

  it("fetches what came in while webhooks could not reach us, once, and never old chats", async () => {
    await connect.openwa();
    gateway.state.messages.push(storedMessage("false_before", { body: "before SATURN" }));
    await monitor.runAll();
    expect(await thread()).toEqual([]);
    const id = "false_201055512345@c.us_MISSED";
    gateway.state.messages.push(storedMessage(id, { chatId: "201055512345@c.us", from: "201055512345@c.us", body: "are you there?", timestamp: Math.floor(time.getTime() / 1000) + 30 }));
    gateway.state.messages.shift();
    later(10);
    await monitor.runAll();
    later(3);
    await monitor.runAll();
    expect(await thread()).toMatchObject([{ direction: "in", body: "are you there?", handled: "needs_person" }]);
    expect(heard).toHaveLength(1);
  });

  it("a customer who stops offers in WhatsApp itself gets none from SATURN", async () => {
    const c = await connect.meta();
    const body = { entry: [{ changes: [{ field: "user_preferences", value: { metadata: { phone_number_id: "111" }, user_preferences: [{ wa_id: "201055512345", category: "marketing_messages", value: "stop", timestamp: 1 }] } }] }] };
    await inbound.process({ tenantId: ORG, connectionId: c.id, provider: "whatsapp_cloud", numbered: false }, whatsapp.adapter("whatsapp_cloud")!.read(body, (await whatsapp.active(ORG))!.account, new Date()));
    await expect(messenger.send(ORG, { to: CUSTOMER, body: "offer", purpose: "marketing" })).rejects.toMatchObject({ providerCode: "opted_out" });
  });

  it("nobody but the owner reads the queue, and nobody reads its words", async () => {
    await say("secret");
    const c = await pool.connect();
    try {
      await c.query("begin"); await c.query("set local role ops_app");
      await expect(c.query("select message from message_outbox")).rejects.toThrow(/permission denied/);
      await c.query("rollback"); await c.query("begin"); await c.query("set local role ops_app");
      await expect(c.query("insert into message_outbox (organization_id, source, dedupe_key, message, expires_at) values ($1, 'x1', 'x', '{}', now())", [ORG])).rejects.toThrow(/permission denied/);
    } finally { await c.query("rollback"); c.release(); }
  });

  describe("over HTTP", () => {
    let app: ReturnType<typeof buildFullApp>;
    let redis: Redis;
    let key: string | undefined;
    const tokens: Record<string, string> = {};
    const call = (who: string, method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
      app.inject({ method, url, headers: { authorization: `Bearer ${tokens[who]}` }, ...(payload ? { payload } : {}) });

    beforeAll(async () => {
      key = process.env.OPERIX_SECRETS_KEY;
      process.env.OPERIX_SECRETS_KEY = randomBytes(32).toString("base64");
      vi.stubGlobal("fetch", ((url: string, init?: RequestInit) => net(String(url), init)) as typeof fetch);
      redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 1 });
      app = buildFullApp(pool, redis, { logger: false });
      for (const role of ["owner", "sales_agent"]) {
        const id = randomUUID(), email = `${role}-${id}@wa.test`;
        await db.query("insert into users (id, email, password_hash, full_name) values ($1, $2, $3, $4)", [id, email, await argon2Hasher.hash("correct-horse-battery"), role]);
        await db.query("insert into memberships (organization_id, user_id, role) values ($1, $2, $3)", [ORG, id, role]);
        tokens[role] = (await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email, password: "correct-horse-battery" } })).json<{ token: string }>().token;
      }
    });
    afterAll(async () => {
      vi.unstubAllGlobals();
      if (key === undefined) delete process.env.OPERIX_SECRETS_KEY; else process.env.OPERIX_SECRETS_KEY = key;
      await app.close();
      redis.disconnect();
    });
    let labels = 0;
    const connectOver = async (provider: string, values: object) => {
      const made = await call("owner", "POST", "/v1/connections", { provider, values, label: `n${++labels}` });
      expect(made.statusCode, made.body).toBe(201);
      return made.json<{ id: string; webhookPath: string }>();
    };
    const openwaValues = { base_url: BASE, session_id: SESSION, api_key: "owa_key_1234", webhook_secret: "s".repeat(20) };

    it("the owner connects, chooses and links; nobody else can, and no secret comes back", async () => {
      expect((await call("owner", "PUT", "/v1/whatsapp/provider", { provider: "whatsapp_openwa" })).statusCode).toBe(409);
      const weak = await call("owner", "POST", "/v1/connections", { provider: "whatsapp_openwa", values: { ...openwaValues, webhook_secret: "short" } });
      expect(weak.statusCode).toBe(422);
      expect((await call("owner", "POST", "/v1/connections", { provider: "whatsapp_openwa", values: { ...openwaValues, base_url: "http://10.0.0.1" } })).statusCode).toBe(422);
      expect((await call("owner", "POST", "/v1/connections", { provider: "whatsapp_openwa", values: { ...openwaValues, base_url: "https://user:hunter22@wa.example.com" } })).statusCode).toBe(422);
      const owa = await connectOver("whatsapp_openwa", openwaValues);
      // An address the server no longer allows: the connection can still be switched off.
      await db.query("update provider_connections set config = jsonb_set(config, '{base_url}', '\"http://10.0.0.9\"') where id = $1", [owa.id]);
      const off = await app.inject({ method: "PATCH", url: `/v1/connections/${owa.id}`, headers: { authorization: `Bearer ${tokens.owner}` }, payload: { active: false } });
      expect(off.statusCode, off.body).toBe(200);
      await db.query("update provider_connections set active = true, config = jsonb_set(config, '{base_url}', to_jsonb($2::text)) where id = $1", [owa.id, BASE]);
      expect((await call("owner", "POST", `/v1/connections/${owa.id}/test`)).json()).toMatchObject({ ok: true });
      expect((await call("owner", "PUT", "/v1/whatsapp/provider", { provider: "whatsapp_openwa" })).json()).toMatchObject({ choice: "whatsapp_openwa", active: "whatsapp_openwa" });
      expect((await call("owner", "PUT", "/v1/whatsapp/provider", { provider: "other" })).statusCode).toBe(422);
      gateway.setStatus("qr_ready"); gateway.state.qr = "data:image/png;base64,AAAA";
      const qr = await call("owner", "GET", "/v1/whatsapp/session/qr?provider=whatsapp_openwa");
      expect(qr.json()).toEqual({ qr: "data:image/png;base64,AAAA", state: "needs_login" });
      expect(qr.headers["cache-control"]).toBe("no-store");
      const stopped = await call("owner", "POST", "/v1/whatsapp/session/stop", { provider: "whatsapp_openwa" });
      expect(stopped.json().providers[1]).toMatchObject({ id: "whatsapp_openwa", live: { state: "stopped" } });
      const status = await call("owner", "GET", "/v1/whatsapp/status");
      expect(status.body).not.toMatch(/owa_key|ssss/);
      expect((await call("owner", "GET", "/v1/messages/outbox")).json()).toEqual({ messages: [] });
      for (const [m, url] of [["GET", "/v1/whatsapp/status"], ["GET", "/v1/whatsapp/session/qr"], ["GET", "/v1/messages/outbox"], ["PUT", "/v1/whatsapp/provider"], ["POST", "/v1/whatsapp/check"], ["POST", "/v1/whatsapp/session/start"], ["POST", "/v1/whatsapp/session/stop"]] as const)
        expect((await call("sales_agent", m, url, m === "GET" ? undefined : {})).statusCode, url).toBe(403);
    });

    it("as in production: stored first, read by the workers, each connection's own copy, and emptied", async () => {
      const live = buildFullApp(pool, redis, { logger: false, storeWebhooks: true });
      try {
        const owa = await connectOver("whatsapp_openwa", openwaValues);
        const [a, b] = [await connectOver("whatsapp_cloud", { phone_number_id: "111", access_token: "t", app_secret: "app-secret" }), await connectOver("whatsapp_cloud", { phone_number_id: "222", access_token: "t", app_secret: "app-secret" })];
        const { payload, headers } = gateway.signed("message.received", customerMessage(CUSTOMER, "from openwa"));
        const hook = (id: string, body: string, more: object) => live.inject({ method: "POST", url: `/v1/webhooks/connections/${id}`, headers: { "content-type": "application/json", ...more }, payload: body });
        for (let i = 0; i < 2; i++) expect((await hook(owa.id, payload, headers as object)).statusCode).toBe(200);
        // One business, two numbers on two apps: both get the same words about number 222.
        const body = JSON.stringify({ entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "222" }, messages: [{ from: "201055512345", id: "wamid.both", type: "text", timestamp: String(Math.floor(Date.now() / 1000)), text: { body: "from meta" } }] } }] }] });
        const sign = { "x-hub-signature-256": `sha256=${createHmac("sha256", "app-secret").update(body).digest("hex")}` };
        for (const c of [a, b]) expect((await hook(c.id, body, sign)).statusCode).toBe(200);
        await vi.waitFor(async () => expect((await thread()).map((m) => m.body).sort()).toEqual(["from meta", "from openwa"]), { timeout: 15_000, interval: 100 });
        await vi.waitFor(async () => expect((await db.query("select status, payload from integration_inbox where organization_id = $1", [ORG])).rows).toEqual(Array.from({ length: 3 }, () => ({ status: "processed", payload: {} }))), { timeout: 15_000, interval: 100 });
      } finally { await live.close(); }
    });

    it.each(["whatsapp_openwa", "whatsapp_cloud"] as const)("the automation engine and %s: a customer's message starts a flow, a flow's question is answered, and the order moves", async (provider) => {
      const replies = vi.spyOn(FlowRunner.prototype, "reply");
      const live = buildFullApp(pool, redis, { logger: false, storeWebhooks: true });
      const own = provider === "whatsapp_openwa";
      try {
        const c = await connectOver(provider, own ? openwaValues : { phone_number_id: "111", access_token: "t", app_secret: "app-secret" });
        const hears = async (text: string, choiceId?: string) => {
          const id = `wamid.${randomUUID()}`;
          const body = JSON.stringify({ entry: [{ changes: [{ field: "messages", value: { metadata: { phone_number_id: "111" }, messages: [{ from: CUSTOMER.slice(1), id, timestamp: String(Math.floor(Date.now() / 1000)),
            ...(choiceId ? { type: "interactive", interactive: { type: "button_reply", button_reply: { id: choiceId, title: text } } } : { type: "text", text: { body: text } }) }] } }] }] });
          const d = own ? gateway.signed("message.received", customerMessage(CUSTOMER, text, { timestamp: Math.floor(Date.now() / 1000) }))
            : { payload: body, headers: { "x-hub-signature-256": `sha256=${createHmac("sha256", "app-secret").update(body).digest("hex")}` } };
          expect((await live.inject({ method: "POST", url: c.webhookPath, headers: { "content-type": "application/json", ...d.headers }, payload: d.payload })).statusCode).toBe(200);
          await vi.waitFor(async () => expect((await db.query("select 1 from integration_inbox where organization_id = $1 and status <> 'processed'", [ORG])).rowCount).toBe(0), { timeout: 15_000, interval: 100 });
        };
        const words = () => own ? gateway.sent.map((m) => String(m.body.text)) : meta.map((m) => JSON.stringify(m.body));

        await db.query("delete from orders where organization_id = $1", [ORG]);
        const customer = (await db.query("insert into customers (organization_id, phone, full_name) values ($1, $2, 'Mona') on conflict (organization_id, phone) do update set full_name = excluded.full_name returning id", [ORG, CUSTOMER])).rows[0].id as string;
        const order = (await db.query("insert into orders (organization_id, order_number, customer_id, status, subtotal_minor, total_minor) values ($1, $2, $3, 'validated', 35000, 35000) returning id", [ORG, `WA-${provider}`, customer])).rows[0].id as string;
        await db.query("insert into payments (organization_id, order_id, method, amount_minor, currency, status) values ($1, $2, 'cod', 35000, 'EGP', 'pending')", [ORG, order]);
        await db.query("insert into cod_tasks (organization_id, order_id, channel, status, due_at) values ($1, $2, 'whatsapp', 'pending', now() + interval '1 day')", [ORG, order]);
        const publish = async (name: string, trigger: object, step: object) => {
          const graph = { nodes: [{ id: "t", kind: "trigger", config: trigger }, step], edges: [{ from: "t", exit: "next", to: "s" }], anyHour: true };
          const made = await call("owner", "POST", "/v1/flows", { name: `${name} ${provider}`, graph });
          expect(made.statusCode, made.body).toBe(201);
          const out = await call("owner", "POST", `/v1/flows/${made.json<{ id: string }>().id}/publish`, {});
          expect(out.statusCode, out.body).toBe(200);
        };
        await publish("Greeting", { type: "customer_waiting" }, { id: "s", kind: "message", config: { text: "We read your message" } });

        // Written by the customer, read by nobody else: the event starts the flow, and it answers through this provider.
        await hears("where is my parcel?");
        const runner = replies.mock.contexts[0] as FlowRunner;
        await runner.runFor(ORG); await runner.runDue(ORG);
        expect(words().filter((w) => w.includes("We read your message"))).toHaveLength(1);

        await publish("Confirm", { type: "order_status", is: "validated" }, { id: "s", kind: "ask", config: { text: "Shall we send it?", question: "choices", minutes: 60,
          choices: [{ id: "c1", title: "Cancel it", means: "cancel" }, { id: "c2", title: "Send it", means: "confirm" }] } });
        await db.query("insert into order_events (organization_id, order_id, event_type, to_status, actor_type) values ($1, $2, 'status_changed', 'validated', 'system')", [ORG, order]);
        await runner.runFor(ORG); await runner.runDue(ORG);
        expect(words().at(-1)).toContain("Shall we send it?");
        const status = async () => (await db.query("select status from orders where id = $1", [order])).rows[0].status as string;
        expect(await status()).toBe("validated");
        // The second choice confirms: the number means the flow's own line, not SATURN's usual "2 is no".
        if (own) await hears("2");
        else await hears("Send it", (meta.at(-1)!.body as { interactive: { action: { buttons: { reply: { id: string } }[] } } }).interactive.action.buttons[1]!.reply.id);
        await runner.runDue(ORG);
        await vi.waitFor(async () => expect(await status()).toBe("confirmed"), { timeout: 10_000, interval: 100 });
        const runs = (await call("owner", "GET", `/v1/flow-runs?orderId=${order}`)).json<{ runs: { status: string }[] }>().runs;
        expect(runs.map((r) => r.status)).toEqual(["completed", "completed"]);
      } finally {
        await db.query("delete from flows where organization_id = $1", [ORG]);
        await db.query("delete from orders where organization_id = $1", [ORG]);
        replies.mockRestore();
        await live.close();
      }
    }, 40_000);

    it("webhooks of both providers need their own signature and reach the conversation", async () => {
      const owa = await connectOver("whatsapp_openwa", openwaValues);
      const cloud = await connectOver("whatsapp_cloud", { phone_number_id: "111", access_token: "t", app_secret: "app-secret" });
      const good = gateway.signed("message.received", customerMessage(CUSTOMER, "hello from OpenWA"));
      const post = (url: string, d: { payload: string; headers: Record<string, string> }) => app.inject({ method: "POST", url, ...d });
      expect((await post(owa.webhookPath, { ...good, headers: { ...good.headers, "x-openwa-signature": "sha256=00" } })).statusCode).toBe(401);
      expect((await post(cloud.webhookPath, good)).statusCode).toBe(401);
      expect((await post(owa.webhookPath, good)).statusCode).toBe(200);
      const payload = JSON.stringify({ entry: [{ changes: ["111", "999"].map((id) => ({ field: "messages", value: { metadata: { phone_number_id: id }, messages: [{ id: `wamid.${id}`, from: CUSTOMER.slice(1), type: "text", timestamp: String(Math.floor(Date.now() / 1000)), text: { body: `hello from ${id}` } }] } })) }] });
      const headers = { "content-type": "application/json", "x-hub-signature-256": `sha256=${createHmac("sha256", "app-secret").update(payload).digest("hex")}` };
      expect((await post(cloud.webhookPath, { payload, headers })).statusCode).toBe(200);
      // The part about somebody else's number is not ours to read.
      expect((await thread()).map((m) => m.body)).toEqual(["hello from OpenWA", "hello from 111"]);
      // Big, as with a picture inside: still taken.
      const big = gateway.signed("message.received", customerMessage(CUSTOMER, "picture", { type: "image", media: { mimetype: "image/png", data: "A".repeat(3_000_000) } }));
      expect((await post(owa.webhookPath, big)).statusCode).toBe(200);
      expect((await post(`/v1/webhooks/connections/${randomUUID()}`, big)).statusCode).toBe(404);
      // No 24-hour window here: free words may always be written.
      await call("owner", "PUT", "/v1/whatsapp/provider", { provider: "whatsapp_openwa" });
      const chat = (await db.query("select id from conversations where organization_id = $1", [ORG])).rows[0].id as string;
      await db.query("update conversations set last_inbound_at = now() - interval '9 days' where id = $1", [chat]);
      expect((await call("owner", "GET", `/v1/conversations/${chat}`)).json()).toMatchObject({ freeAlways: true, usesTemplates: false });
      const reply = await call("owner", "POST", `/v1/conversations/${chat}/messages`, { requestId: randomUUID(), text: "late answer", seen: 9_999_999 });
      expect(reply.statusCode, reply.body).toBeLessThan(300);
      expect(gateway.sent.at(-1)!.body.text).toBe("late answer");
    });
  });

  it("one business's flood waits behind nobody else, and no character loses a delivery", async () => {
    const inbox = new InboxService(pool);
    for (let i = 0; i < 9; i++) await inbox.enqueue(ORG, { provider: "whatsapp", topic: "t", deliveryId: `d${i}`, payload: { n: i } });
    await inbox.enqueue(ORG, { provider: "shopify", topic: "t", deliveryId: "odd", payload: { text: "a\u0000b\ud83d", fine: "😀" } });
    expect((await inbox.claim(20, ["whatsapp"])).filter((e) => e.organizationId === ORG).map((e) => (e.payload as { n: number }).n)).toEqual([0, 1, 2, 3, 4]);
    const rest = (await inbox.claim(20, ["shopify", "bosta"])).filter((e) => e.organizationId === ORG);
    expect(rest.map((e) => e.payload)).toEqual([{ text: "ab", fine: "😀" }]);
  });

  it("the stored key is not sent to a new address", async () => {
    const owa = await connect.openwa();
    await expect(connections.update(ORG, null, owa.id, { values: { base_url: "https://evil.example" } })).rejects.toThrow("enter the API key again");
    await connections.update(ORG, null, owa.id, { values: { base_url: `${BASE}/sub` } });
    await connections.update(ORG, null, owa.id, { values: { base_url: "https://new.example", api_key: "another-key" } });
  });

  it("a stored webhook is read later, once, and its words do not stay in the inbox", async () => {
    const owa = await connect.openwa();
    const inbox = new InboxService(pool);
    const handler = storedWebhook({ connections, gateway: whatsapp, inbound });
    const worker = new InboxWorker(inbox, { "whatsapp:whatsapp_openwa": handler });
    const body = JSON.parse(gateway.signed("message.received", customerMessage(CUSTOMER, "stored words")).payload) as unknown;
    const put = () => inbox.enqueue(ORG, { provider: "whatsapp", topic: "whatsapp_openwa", deliveryId: whatsapp.adapter("whatsapp_openwa")!.deliveryKey("", body), payload: { connectionId: owa.id, body } });
    expect([(await put()).duplicate, (await put()).duplicate]).toEqual([false, true]);
    await worker.drain();
    expect(await thread()).toMatchObject([{ body: "stored words" }]);
    expect((await db.query("select status, payload from integration_inbox where organization_id = $1", [ORG])).rows).toEqual([{ status: "processed", payload: {} }]);
  });
});
