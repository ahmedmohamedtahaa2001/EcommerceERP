import { randomBytes, randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { OrgMessenger } from "../src/contexts/integration/connections/messaging";
import { ConnectionService } from "../src/contexts/integration/connections/service";
import { SecretVault } from "../src/contexts/integration/connections/vault";
import { RecipeService, fill } from "../src/contexts/automation/recipes/service";
import { TenantSettingsService } from "../src/contexts/platform/settings/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";

/** Recipes: one event → one action, once, through the business's own channels. */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-0000000e1c01";

describe("recipe messages", () => {
  it("fills the placeholders and leaves the rest", () => {
    expect(fill("طلبك {order} — جهّز {amount} ({x})", { order: "OP-1", amount: "350 ج.م" })).toBe("طلبك OP-1 — جهّز 350 ج.م ({x})");
  });
});

describe.skipIf(!runDbTests)("automation recipes", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const settings = new TenantSettingsService(pool);
  const connections = new ConnectionService({ pool, vault: new SecretVault({ key: randomBytes(32).toString("base64") }) });
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const messenger = new OrgMessenger(connections, async (url, init) => {
    calls.push({ url, body: JSON.parse(String(init?.body)) });
    return new Response(JSON.stringify({ messages: [{ id: "wamid.x" }], ok: true }));
  });
  const recipes = new RecipeService({ pool, messenger, settings });
  const ids: Record<string, string> = {};

  async function order(name: string, method: "cod" | "prepaid") {
    const cu = (await client.query<{ id: string }>(
      "insert into customers (organization_id, phone, full_name) values ($1, $2, $3) returning id",
      [ORG, `+2010${Math.floor(Math.random() * 1e8).toString().padStart(8, "0")}`, name])).rows[0]!.id;
    const id = randomUUID();
    ids[name] = id;
    await client.query(
      `insert into orders (id, organization_id, order_number, customer_id, status, subtotal_minor, total_minor)
       values ($1, $2, $3, $4, 'confirmed', 35000, 35000)`, [id, ORG, `RC-${name}`, cu]);
    await client.query(
      `insert into payments (organization_id, order_id, method, amount_minor, currency, status)
       values ($1, $2, $3, 35000, 'EGP', 'pending')`, [ORG, id, method]);
    return id;
  }
  const event = (orderId: string, to: string) =>
    client.query(
      `insert into order_events (organization_id, order_id, event_type, to_status, actor_type)
       values ($1, $2, 'status_changed', $3, 'system')`, [ORG, orderId, to]);

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'rc-test', 'RC')", [ORG]);
    await connections.create(ORG, null, { provider: "whatsapp_cloud", values: { phone_number_id: "111", access_token: "tok", app_secret: "sec" } });
    await connections.create(ORG, null, { provider: "telegram", values: { bot_token: "1:A", chat_id: "-1" } });
    const cod = await order("Mona", "cod");
    const pre = await order("Ali", "prepaid");
    await client.query(
      "insert into shipments (organization_id, order_id, sequence, carrier, tracking_number, status) values ($1, $2, 1, 'bosta', '77001', 'label_created')",
      [ORG, cod]);
    await event(cod, "shipped");
    await event(cod, "out_for_delivery");
    await event(pre, "out_for_delivery");
    await event(cod, "returned_to_sender");
  });
  afterAll(async () => {
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.end();
    await pool.end();
  });

  it("does nothing while recipes are off", async () => {
    expect(await recipes.runFor(ORG)).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it("runs each enabled recipe once per event, through WhatsApp and Telegram", async () => {
    const s = await recipes.getSettings(ORG);
    s.recipes.order_shipped.enabled = true;
    s.recipes.cash_reminder.enabled = true;
    s.recipes.refused_alert.enabled = true;
    await recipes.saveSettings(ORG, s);

    expect(await recipes.runFor(ORG)).toBe(4); // shipped, 2 reminders (1 skipped), refused alert
    const whatsapp = calls.filter((c) => c.url.includes("graph.facebook.com"));
    expect(whatsapp).toHaveLength(2);
    expect(JSON.stringify(whatsapp[0]!.body)).toContain("77001");
    expect(JSON.stringify(whatsapp.map((w) => w.body))).toContain("جهّز");
    const telegram = calls.filter((c) => c.url.includes("api.telegram.org"));
    expect(String(telegram[0]!.body.text)).toContain("RC-Mona");

    const runs = await recipes.runs(ORG);
    expect(runs.find((r) => r.orderNumber === "RC-Ali")).toMatchObject({ recipe: "cash_reminder", status: "skipped", detail: "prepaid order" });

    expect(await recipes.runFor(ORG)).toBe(0); // nothing twice
    expect(calls).toHaveLength(3);
  });
});
