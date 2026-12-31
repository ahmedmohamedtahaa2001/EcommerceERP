import { randomBytes } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { OrgMessenger } from "../src/contexts/integration/connections/messaging";
import { ConnectionService } from "../src/contexts/integration/connections/service";
import { SecretVault } from "../src/contexts/integration/connections/vault";
import { DigestService } from "../src/contexts/analytics/digest/service";
import { TenantSettingsService } from "../src/contexts/platform/settings/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";

/** The morning report: right numbers, Arabic text, Telegram delivery, once a day at the set hour. */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-0000000d9e01";

describe.skipIf(!runDbTests)("morning report", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const settings = new TenantSettingsService(pool);
  const connections = new ConnectionService({ pool, vault: new SecretVault({ key: randomBytes(32).toString("base64") }) });
  const telegram: { url: string; body: { chat_id: string; text: string } }[] = [];
  let answer: (() => Response) | null = null;
  const messenger = new OrgMessenger(connections, async (url, init) => {
    telegram.push({ url, body: JSON.parse(String(init?.body)) });
    if (answer) return answer();
    return new Response(JSON.stringify({ ok: true }));
  });
  const digest = new DigestService({ pool, messenger, settings });
  // 2026-11-21 09:30 in Cairo (UTC+2).
  const now = new Date("2026-11-21T07:30:00Z");

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'dg-test', 'Nile Goods')", [ORG]);
    const cu = (await client.query<{ id: string }>(
      "insert into customers (organization_id, phone) values ($1, '+201000000777') returning id", [ORG])).rows[0]!.id;
    // Two orders yesterday (Cairo), one today; one waiting for confirmation now.
    for (const [at, status] of [["2026-11-20T08:00:00Z", "delivered"], ["2026-11-20T21:30:00Z", "validated"], ["2026-11-21T06:00:00Z", "pending"]]) {
      await client.query(
        `insert into orders (organization_id, order_number, customer_id, status, subtotal_minor, total_minor, created_at)
         values ($1, 'DG-' || substr(md5(random()::text), 1, 6), $2, $3, 25000, 25000, $4)`, [ORG, cu, status, at]);
    }
    await connections.create(ORG, null, { provider: "telegram", values: { bot_token: "123:ABC", chat_id: "-1001" } });
  });
  afterAll(async () => {
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.end();
    await pool.end();
  });

  it("counts yesterday in Cairo time and what's waiting now", async () => {
    const d = await digest.build(ORG, now);
    expect(d.day).toBe("2026-11-20");
    expect(d.yesterday).toMatchObject({ orders: 2, valueMinor: 50_000 });
    expect(d.now.toConfirm).toBe(2); // validated + pending
  });

  it("sends once a day after the chosen hour, to Telegram, in Arabic", async () => {
    await digest.saveSettings(ORG, { enabled: true, hour: 10, lang: "ar", telegram: true });
    expect(await digest.runDue(now)).toBe(0); // 09:30 < 10:00
    const later = new Date("2026-11-21T08:05:00Z"); // 10:05 Cairo
    expect(await digest.runDue(later)).toBe(1);
    expect(await digest.runDue(later)).toBe(0); // already sent today
    const sent = telegram.at(-1)!;
    expect(sent.url).toContain("/bot123%3AABC/sendMessage");
    expect(sent.body.chat_id).toBe("-1001");
    expect(sent.body.text).toContain("تقرير الصبح — Nile Goods");
  });

  it("a report that clearly failed is tried again, one without a clear answer is not, and neither twice when it arrived", async () => {
    const at = (day: number, minute: number) => new Date(Date.UTC(2026, 10, day, 8, minute));
    const state = async () => (await digest.lastReport(ORG))!.channels.telegram;
    telegram.length = 0;
    answer = () => new Response(JSON.stringify({ description: "Too Many Requests" }), { status: 429 });
    expect(await digest.runDue(at(22, 0))).toBe(0);
    expect(await state()).toMatchObject({ state: "failed", tries: 1 });
    answer = null;
    expect(await digest.runDue(at(22, 10))).toBe(1);
    expect(await digest.runDue(at(22, 20))).toBe(0);
    expect(telegram).toHaveLength(2);
    answer = () => new Response("bad gateway", { status: 502 });
    await digest.runDue(at(23, 0));
    await digest.runDue(at(23, 10));
    expect(telegram).toHaveLength(3);
    expect(await state()).toMatchObject({ state: "uncertain" });
    // Six clear failures are enough.
    answer = () => new Response(JSON.stringify({ description: "chat not found" }), { status: 400 });
    for (let i = 0; i < 9; i++) await digest.runDue(at(24, i));
    expect(telegram).toHaveLength(9);
    // A server that died while sending: nobody knows, so it is not sent again.
    answer = null;
    await settings.set(ORG, "digest.last_sent", "2026-11-25");
    await settings.set(ORG, "digest.report", { day: "2026-11-25", channels: { telegram: { state: "sending", tries: 1, at: "", error: null } } });
    await digest.runDue(at(25, 0));
    expect(telegram).toHaveLength(9);
    expect(await state()).toMatchObject({ state: "uncertain", error: "cut_off" });
  });

  it("one business that can't be read doesn't cost the others their report", async () => {
    const other = "00000000-0000-4000-8000-0000000d9e02";
    await client.query("insert into organizations (id, slug, name) values ($1, 'dg-other', 'Other') on conflict do nothing", [other]);
    try {
      await settings.set(other, "digest.settings", { enabled: true, hour: 0, lang: "en", telegram: true });
      const broken = new DigestService({ pool, settings, messenger: { ...messenger, sendTelegram: messenger.sendTelegram.bind(messenger) } as never });
      const build = broken.build.bind(broken);
      broken.build = async (tenant, now) => { if (tenant === other) throw new Error("unreadable"); return build(tenant, now); };
      const faults: string[] = [];
      expect(await broken.runDue(new Date("2026-11-26T08:05:00Z"), (t) => faults.push(t))).toBe(1);
      expect(faults).toEqual([other]);
    } finally {
      await client.query("delete from organizations where id = $1", [other]);
    }
  });

  it("tells what is late, running out and not paid", async () => {
    const d = await digest.build(ORG, new Date());
    expect(d.now).toMatchObject({ lateOrders: 2, ticketsLate: 0, lowStock: 0, unpaidOrders: 0, messagesUnclear: 0 });
    expect(d.carts).toEqual({ left: 0, reminded: 0, wonBack: 0 });
  });

  it("rejects bad recipients", async () => {
    await expect(digest.saveSettings(ORG, { emails: ["not-an-email"] })).rejects.toThrow(/isn't an email/);
  });

  it("by WhatsApp it is only handed over; what became of it is Meta's word", async () => {
    await connections.create(ORG, null, { provider: "whatsapp_cloud", values: { phone_number_id: "1", access_token: "t", app_secret: "s" } });
    await digest.saveSettings(ORG, { enabled: true, hour: 10, lang: "ar", telegram: false, whatsappPhones: ["+201000000778"] });
    answer = () => new Response(JSON.stringify({ messages: [{ id: "wamid.report" }] }));
    await digest.runDue(new Date("2026-11-28T08:05:00Z"));
    answer = null;
    const state = async () => Object.values((await digest.lastReport(ORG))!.channels).at(-1)!.state;
    expect(await state()).toBe("accepted");
    await client.query("insert into message_deliveries (organization_id, channel, provider_message_id, status) values ($1, 'whatsapp', 'wamid.report', 'failed')", [ORG]);
    expect(await state()).toBe("failed");
    await client.query("update message_deliveries set status = 'delivered' where organization_id = $1", [ORG]);
    expect(await state()).toBe("sent");
  });
});
