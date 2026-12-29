import { createHmac, randomBytes, randomUUID } from "node:crypto";

import Redis from "ioredis";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { argon2Hasher } from "../src/contexts/platform/auth/passwords";
import { ConfirmationService } from "../src/contexts/sales/confirmations/service";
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
      messenger.send(ORG, { to: "+201011112222", body: "hello" }));
    expect(result).toEqual({ channel: "whatsapp", providerMessageId: "wamid.1" });
    expect(sent[0]!.url).toBe("https://graph.facebook.com/v21.0/1098765/messages");
    expect(sent[0]!.body).toMatchObject({ to: "201011112222", type: "text", text: { body: "hello" } });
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

    const payload = JSON.stringify({ entry: [{ changes: [{ value: { messages: [
      { from: "201055443322", id: "wamid.in.1", type: "text", text: { body: "أيوه" } }] } }] }] });
    const unsigned = await app.inject({ method: "POST", url: `/v1/webhooks/connections/${ids.connection}`,
      headers: { "content-type": "application/json" }, payload });
    expect(unsigned.statusCode).toBe(401);

    const signature = `sha256=${createHmac("sha256", "meta-app-secret").update(payload).digest("hex")}`;
    const signed = await app.inject({ method: "POST", url: `/v1/webhooks/connections/${ids.connection}`,
      headers: { "content-type": "application/json", "x-hub-signature-256": signature }, payload });
    expect(signed.json(), signed.body).toEqual({ ok: true, processed: 1 });
    const { rows } = await client.query<{ status: string }>("select status from orders where id = $1", [orderId]);
    expect(rows[0]!.status).toBe("confirmed");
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
      "update cod_tasks set last_sent_at = now() - make_interval(hours => $2) where id = $1", [task, hours]);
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

  it("a tapped WhatsApp button is read as the answer", () => {
    const texts = inboundWhatsAppTexts({ entry: [{ changes: [{ value: { messages: [
      { from: "201", id: "x", type: "interactive", interactive: { button_reply: { id: "cod_cancel", title: "❌ إلغاء الطلب" } } }] } }] }] });
    expect(texts[0]!.text).toBe("2");
  });

  it("removing a connection deletes its secrets", async () => {
    const del = await app.inject({ method: "DELETE", url: `/v1/connections/${ids.connection}`, headers: as("owner") });
    expect(del.statusCode).toBe(204);
    const { rows } = await client.query("select 1 from provider_connections where id = $1", [ids.connection]);
    expect(rows).toHaveLength(0);
  });
});
