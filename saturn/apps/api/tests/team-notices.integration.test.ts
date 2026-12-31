import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { AlertWatchService } from "../src/contexts/analytics/kpis/watch-service";
import { noticeText, TeamNoticeService } from "../src/contexts/automation/notifications/team-notices";
import { MessagingError, type SendFailure } from "../src/contexts/integration/connections/messaging";
import { TenantSettingsService } from "../src/contexts/platform/settings/service";
import { MessageRulesService } from "../src/operations/message-rules";
import { OperixPool } from "../src/infrastructure/supabase/pool";

describe("what the team reads", () => {
  it("in their language, with the number", () => {
    expect(noticeText({ kind: "alert", alertKind: "LOW_STOCK", severity: "warning", params: { n: 4 } }, "ar")).toBe("🟠 4 صنف بيتباع وقرب يخلص.");
    expect(noticeText({ kind: "alert", alertKind: "NEW_KIND", severity: "critical", message: "Look here", params: null }, "en")).toBe("🔴 Look here");
    expect(noticeText({ kind: "approval", summary: "Cancel FS-1" }, "en")).toContain("Cancel FS-1");
  });
});

const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const ORG = "00000000-0000-4000-8000-0000000e4001";

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("warnings and approvals to Telegram", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const db = new Client({ connectionString: databaseUrl });
  const settings = new TenantSettingsService(pool);
  const told: string[] = [];
  let failure: SendFailure | null = null;
  let connected = true;
  let tried = 0;
  const messenger = {
    canAlertTeam: async () => connected,
    sendTelegram: async (_t: string, text: string) => {
      tried++;
      if (failure) throw new MessagingError("no", failure, "x");
      if (connected) told.push(text);
      return connected;
    },
  };
  const service = new TeamNoticeService({ pool, messenger, settings });
  const alert = async (kind = "OVERSOLD", source = "saturn", severity = "critical") =>
    (await db.query("insert into alerts (organization_id, kind, severity, message, source, params) values ($1, $2, $3, 'm', $4, '{\"n\": 2}') returning id", [ORG, kind, severity, source])).rows[0].id as string;
  const approval = async () => (await db.query("insert into approval_requests (organization_id, kind, subject_type, summary) values ($1, 'order.cancel', 'order', 'Cancel order T-1') returning id", [ORG])).rows[0].id as string;
  const box = async () => (await db.query("select kind, status, error_code from team_outbox where organization_id = $1 order by created_at, id", [ORG])).rows;
  const due = () => db.query("update team_outbox set next_attempt_at = now() where organization_id = $1", [ORG]);

  beforeAll(async () => {
    await db.connect();
    await db.query("delete from organizations where id = $1", [ORG]);
    await db.query("insert into organizations (id, slug, name) values ($1, 'tn-test', 'TN')", [ORG]);
  });
  beforeEach(async () => {
    for (const t of ["team_outbox", "alerts", "approval_requests", "tenant_settings", "alert_checks"]) await db.query(`delete from ${t} where organization_id = $1`, [ORG]);
    told.length = 0; tried = 0; failure = null; connected = true;
  });
  afterAll(async () => { await db.query("delete from organizations where id = $1", [ORG]); await db.end(); await pool.end(); });

  it("is off until switched on, needs Telegram, and says nothing about what happened before", async () => {
    await alert();
    expect(await service.runFor(ORG)).toBe(0);
    connected = false;
    await expect(service.saveSettings(ORG, { enabled: true })).rejects.toMatchObject({ code: "telegram-missing" });
    connected = true;
    await service.saveSettings(ORG, { enabled: true, lang: "en" });
    expect(await service.runFor(ORG)).toBe(0);
    await alert(); await alert("LOW", "n8n"); await alert("INFO", "saturn", "info"); await approval();
    expect(await service.runFor(ORG)).toBe(2);
    expect(await service.runFor(ORG)).toBe(0);
    expect(told.sort()).toEqual(["🔴 2 items have less than zero in stock.", "🟡 Approval needed: Cancel order T-1\nOpen SATURN → Approvals."]);
    await service.saveSettings(ORG, { approvals: false });
    await approval();
    expect(await service.runFor(ORG)).toBe(0);
  });

  it("two servers tell it once, twenty times over", async () => {
    await service.saveSettings(ORG, { enabled: true });
    for (let i = 0; i < 20; i++) { await alert(); await Promise.all([service.runFor(ORG), service.runFor(ORG)]); }
    expect(told).toHaveLength(20);
  });

  it("an outage waits and is tried again, no clear answer is not, and what is over meanwhile is left out", async () => {
    await service.saveSettings(ORG, { enabled: true });
    const [first] = [await alert(), await alert()];
    failure = "temporary";
    await service.runFor(ORG);
    expect(tried).toBe(1);
    await service.runFor(ORG);
    expect(tried).toBe(2);
    await db.query("update alerts set resolved_at = now() where id = $1", [first]);
    failure = null;
    await due();
    expect(await service.runFor(ORG)).toBe(1);
    expect((await box()).map((r) => r.status).sort()).toEqual(["accepted", "skipped"]);
    await alert();
    failure = "uncertain";
    await service.runFor(ORG);
    failure = null;
    await due();
    expect(await service.runFor(ORG)).toBe(0);
    expect((await box()).filter((r) => r.status === "uncertain")).toHaveLength(1);
    // A server that died while sending.
    await db.query("update team_outbox set status = 'sending', claimed_at = now() - interval '11 minutes' where organization_id = $1 and status = 'uncertain'", [ORG]);
    expect(await service.runFor(ORG)).toBe(0);
    expect((await box()).filter((r) => r.error_code === "cut_off")).toHaveLength(1);
  });

  it("alerts count failed messages of flows and carts too, and low stock only when chosen", async () => {
    const watch = new AlertWatchService({ pool, settings });
    const customer = (await db.query("insert into customers (organization_id, phone) values ($1, '+201055500001') returning id", [ORG])).rows[0].id;
    const orderId = randomUUID();
    await db.query("insert into orders (id, organization_id, order_number, customer_id) values ($1, $2, 'TN-1', $3)", [orderId, ORG, customer]);
    const product = (await db.query("insert into products (organization_id, name_ar, name_en, status) values ($1, 'T', 'T', 'active') returning id", [ORG])).rows[0].id;
    const variant = (await db.query("insert into variants (organization_id, product_id, sku, price_minor) values ($1, $2, 'T', 100) returning id", [ORG, product])).rows[0].id;
    await db.query("insert into order_lines (organization_id, order_id, variant_id, sku, quantity, unit_price_minor, currency) values ($1, $2, $3, 'T', 8, 100, 'EGP')", [ORG, orderId, variant]);
    const cart = (await db.query("insert into cart_recoveries (organization_id, shopify_checkout_id, abandoned_at) values ($1, 'x', now()) returning id", [ORG])).rows[0].id;
    await db.query("insert into cart_recovery_sends (organization_id, cart_id, nth, status, error_code) values ($1, $2, 1, 'uncertain', null), ($1, $2, 2, 'failed', 'marketing_limit')", [ORG, cart]);
    expect((await watch.check(ORG)).raised).toEqual(["MESSAGES_FAILED"]);
    await settings.set(ORG, "alert_checks", { low_stock: { on: true, limit: 0 } });
    expect((await watch.check(ORG)).raised).toEqual(["LOW_STOCK"]);
  });
});

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("rules over automatic messages", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const settings = new TenantSettingsService(pool);
  const rules = new MessageRulesService({ pool, settings });
  const ORG2 = "00000000-0000-4000-8000-0000000e4002";
  beforeAll(async () => {
    await pool.query("delete from organizations where id = $1", [ORG2]);
    await pool.query("insert into organizations (id, slug, name) values ($1, 'mr-test', 'MR')", [ORG2]);
  });
  afterAll(async () => { await pool.query("delete from organizations where id = $1", [ORG2]); await pool.end(); });

  it("cleans nothing until a period is chosen, then only what ended before it", async () => {
    await pool.query(
      `insert into cart_recoveries (organization_id, shopify_checkout_id, abandoned_at, updated_at, status, phone, customer_name, recovery_url, items)
       values ($1, 'old', now() - interval '40 days', now() - interval '40 days', 'expired', '+201055500009', 'N', 'https://x', '[{"title":"A"}]'),
              ($1, 'new', now() - interval '20 days', now() - interval '20 days', 'expired', '+201055500009', 'N', 'https://x', '[]'),
              ($1, 'open', now() - interval '40 days', now() - interval '40 days', 'uncertain', '+201055500009', 'N', 'https://x', '[]')`, [ORG2]);
    const left = async () => (await pool.query("select shopify_checkout_id as id from cart_recoveries where organization_id = $1 and phone is not null order by 1", [ORG2])).rows.map((r) => r.id);
    const fail = (_t: string, e: unknown) => { throw e; };
    expect(await rules.get(ORG2)).toEqual({ perDay: 1, perWeek: 3, keepDays: null });
    expect(await rules.clean(fail)).toBe(0);
    await expect(rules.save(ORG2, { keepDays: 5 })).rejects.toMatchObject({ code: "message-rules" });
    await expect(rules.save(ORG2, { perDay: 4 })).rejects.toMatchObject({ code: "message-rules" });
    expect((await rules.save(ORG2, { keepDays: 30, perDay: 2 })).rules).toEqual({ perDay: 2, perWeek: 3, keepDays: 30 });
    const customer = (await pool.query("insert into customers (organization_id, phone, full_name) values ($1, '+201055500008', 'M') returning id", [ORG2])).rows[0].id;
    const order = (await pool.query("insert into orders (organization_id, order_number, customer_id, status, subtotal_minor, total_minor) values ($1, 'MR-1', $2, 'pending', 1, 1) returning id", [ORG2, customer])).rows[0].id;
    await pool.query(
      `insert into order_events (organization_id, order_id, event_type, note, source, metadata, created_at)
       values ($1, $2, 'note', 'old by a flow', 'system', '{"flow": true, "step": "a b"}', now() - interval '40 days'),
              ($1, $2, 'note', 'new by a flow', 'system', '{"flow": true, "step": "c d"}', now() - interval '20 days'),
              ($1, $2, 'note', 'old by a person', 'user', '{}', now() - interval '40 days')`, [ORG2, order]);
    expect(await rules.clean(fail)).toBe(2);
    expect((await pool.query("select note from order_events where order_id = $1 and note is not null order by note", [order])).rows.map((r) => r.note)).toEqual(["new by a flow", "old by a person"]);
    expect(await left()).toEqual(["new", "open"]);
    expect(await rules.clean(fail)).toBe(0);
  });
});
