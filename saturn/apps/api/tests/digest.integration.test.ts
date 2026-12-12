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
  const messenger = new OrgMessenger(connections, async (url, init) => {
    telegram.push({ url, body: JSON.parse(String(init?.body)) });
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

  it("rejects bad recipients", async () => {
    await expect(digest.saveSettings(ORG, { emails: ["not-an-email"] })).rejects.toThrow(/isn't an email/);
  });
});
