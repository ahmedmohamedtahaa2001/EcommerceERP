import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { MessagingError, type OutboundMessage, type SendFailure } from "../src/contexts/integration/connections/messaging";
import { MarketingGate } from "../src/contexts/integration/connections/marketing-gate";
import { TenantSettingsService } from "../src/contexts/platform/settings/service";
import {
  CartRecoveryService,
  CARTS_KEY,
  cartVerdict,
  resolveCartSettings,
  type CartFacts,
  itemsText,
  type AbandonedCheckout,
} from "../src/contexts/sales/cart-recovery/service";
import { toAbandonedCheckout } from "../src/contexts/sales/cart-recovery/shopify-source";
import { OperixPool } from "../src/infrastructure/supabase/pool";

const databaseUrl =
  process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const tenantId = "00000000-0000-4000-8000-00000000ca01";
const HOUR = 3_600_000;

describe("Cart recovery helpers", () => {
  it("maps a Shopify abandoned checkout", () => {
    const c = toAbandonedCheckout({
      id: "gid://shopify/AbandonedCheckout/1",
      createdAt: "2026-11-20T10:00:00Z",
      completedAt: null,
      abandonedCheckoutUrl: "https://shop.example/checkouts/abc/recover",
      totalPriceSet: { shopMoney: { amount: "450.00", currencyCode: "EGP" } },
      customer: { firstName: "Mona", defaultPhoneNumber: { phoneNumber: "+201011112222", marketingState: "UNSUBSCRIBED" } },
      shippingAddress: null,
      billingAddress: null,
      lineItems: { nodes: [{ title: "Tee", quantity: 2, variant: { sku: "TEE-M" } }] },
    });
    expect(c).toMatchObject({ customerName: "Mona", phone: "+201011112222", optedOut: true, total: 450 });
    expect(c.items).toEqual([{ title: "Tee", quantity: 2, sku: "TEE-M" }]);
  });

  it("a yes to offers belongs to the number that gave it, not to whoever gets the parcel", () => {
    const of = (shipping: string | null) => toAbandonedCheckout({
      id: "1", createdAt: "", completedAt: null, abandonedCheckoutUrl: null, totalPriceSet: null, billingAddress: null, lineItems: { nodes: [] },
      customer: { firstName: null, defaultPhoneNumber: { phoneNumber: "+201011111111", marketingState: "SUBSCRIBED" } }, shippingAddress: shipping ? { firstName: null, phone: shipping } : null,
    }).optedIn;
    expect([of(null), of("0101 111 1111"), of("+201099999999")]).toEqual([true, true, false]);
  });

  it("writes a short item list", () => {
    expect(itemsText([{ title: "Tee", quantity: 2, sku: null }, { title: "Cap", quantity: 1, sku: null }])).toBe("2 × Tee، Cap");
  });
});

describe("What is to be done with a cart", () => {
  const now = new Date("2026-12-01T10:00:00Z");
  const ago = (h: number) => new Date(now.getTime() - h * HOUR);
  const settings = resolveCartSettings({ enabled: true, audience: "not_opted_out", since: ago(200).toISOString() });
  const facts = (more: Partial<CartFacts> = {}): CartFacts => ({
    status: "pending", sends: 0, tries: 0, abandonedAt: ago(2), lastSentAt: null, nextTryAt: null, phone: "+201000000001", link: "https://x", consent: null, ordered: false, newer: false, undelivered: false, ...more,
  });
  it.each<[string, Partial<CartFacts>, string]>([
    ["due", {}, "send"], ["too early", { abandonedAt: ago(0.5) }, "wait"], ["too old", { abandonedAt: ago(80) }, "too_old"], ["left before it was switched on", { abandonedAt: ago(201) }, "before_start"],
    ["they ordered", { ordered: true }, "finished"], ["they said no", { consent: false }, "opted_out"], ["no number", { phone: null }, "no_phone"], ["no link", { link: null }, "no_link"],
    ["a later cart exists", { newer: true }, "newer_cart"], ["a try is planned", { nextTryAt: new Date(now.getTime() + 60_000) }, "wait"],
    ["second reminder too early", { status: "sent", sends: 1, lastSentAt: ago(23), abandonedAt: ago(25) }, "wait"], ["second reminder due", { status: "sent", sends: 1, lastSentAt: ago(25), abandonedAt: ago(27) }, "send"],
    ["enough reminders", { status: "sent", sends: 2, lastSentAt: ago(25) }, "finished"], ["the first never arrived", { status: "sent", sends: 1, lastSentAt: ago(25), undelivered: true }, "undelivered"],
    ["days of standstill", { status: "sent", sends: 1, lastSentAt: ago(24 + 49) }, "too_old"], ["nobody knows whether it arrived", { status: "uncertain", sends: 1 }, "finished"],
  ])("%s", (_name, more, verdict) => expect(cartVerdict(facts(more), settings, now)).toBe(verdict));
  it("only who agreed, when the owner chose that", () => {
    const strict = { ...settings, audience: "opted_in" as const };
    expect([null, true, false].map((consent) => cartVerdict(facts({ consent }), strict, now))).toEqual(["no_consent", "send", "opted_out"]);
  });
  it("is never on without a decision about who may be written to", () => {
    expect(resolveCartSettings({})).toMatchObject({ enabled: false, audience: null, maxSends: 2 });
    expect(resolveCartSettings({ enabled: true, since: "x" }).enabled).toBe(false);
    expect(resolveCartSettings({ enabled: true, audience: "everyone", since: "x", maxSends: 99 })).toMatchObject({ enabled: false, maxSends: 2 });
  });
});

describe.skipIf(!runDbTests)("Cart recovery against Postgres", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  /** Noon in Cairo: customers may be written to. */
  const noon = () => { const d = new Date(); d.setUTCHours(10, 0, 0, 0); return d; };
  let now = noon();
  let checkouts: AbandonedCheckout[] = [];
  let failure: SendFailure | null = null;
  let tried = 0;
  const sent: OutboundMessage[] = [];
  const settings = new TenantSettingsService(pool);
  const gate = new MarketingGate(pool);
  let missing: ("whatsapp" | "template")[] = [];
  let during: (() => Promise<unknown>) | null = null;
  let channel: "whatsapp" | "simulated" = "whatsapp";
  const service = new CartRecoveryService({
    pool,
    settings,
    missing: async () => missing,
    clock: { now: () => now },
    source: { fetchAbandoned: async () => checkouts },
    messenger: {
      // As the real one does: offers pass the gate, and what clearly failed gives its place back.
      async send(tenant, message) {
        tried++;
        expect(message).toMatchObject({ purpose: "marketing", only: "whatsapp" });
        const place = await gate.take(tenant, message.to, "test");
        if ("refused" in place) throw new MessagingError("no offers", "refused", place.refused);
        const work = during; during = null;
        await work?.();
        if (failure && failure !== "uncertain") await gate.giveBack(place.id);
        if (failure) throw new MessagingError("no", failure, "1");
        if (channel === "simulated") return { channel, providerMessageId: null };
        sent.push(message);
        return { channel, providerMessageId: `wamid.${sent.length}` };
      },
    },
  });

  const cart = (over: Partial<AbandonedCheckout> & { id: string; ageHours: number }): AbandonedCheckout => ({
    createdAt: new Date(now.getTime() - over.ageHours * HOUR).toISOString(),
    completedAt: null,
    recoveryUrl: `https://shop.example/recover/${over.id}`,
    customerName: "Ali",
    phone: "+201000000001",
    optedOut: false,
    total: 300,
    currency: "EGP",
    items: [{ title: "Tee", quantity: 1, sku: "TEE-M" }],
    ...over,
  });

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id=$1", [tenantId]);
    await client.query("insert into organizations (id, slug, name) values ($1,'cart-rec','Cart Recovery Tenant')", [tenantId]);
  });

  beforeEach(async () => {
    await client.query("delete from cart_recoveries where organization_id=$1", [tenantId]);
    sent.length = 0;
    failure = null;
    tried = 0;
    channel = "whatsapp";
    during = null;
    missing = [];
    now = noon();
    for (const t of ["marketing_sends", "marketing_opt_outs", "orders", "customers"]) await client.query(`delete from ${t} where organization_id = $1`, [tenantId]);
    await settings.set(tenantId, "carts.recovery", { enabled: true, audience: "not_opted_out", since: new Date(now.getTime() - 30 * 24 * HOUR).toISOString() });
    await settings.set(tenantId, "messages.marketing", { perDay: 5, perWeek: 14 });
  });

  afterAll(async () => {
    await client.query("delete from organizations where id=$1", [tenantId]);
    await pool.end();
    await client.end();
  });

  const states = async () => Object.fromEntries((await service.list(tenantId)).map((r) => [r.shopifyCheckoutId, `${r.status}:${r.skipReason ?? ""}`]));
  const later = (hours: number) => { now = new Date(now.getTime() + hours * HOUR); };

  it("reminds after an hour and a day later, never twice, then ends", async () => {
    checkouts = [
      cart({ id: "due", ageHours: 2 }), cart({ id: "fresh", ageHours: 0.2, phone: "+201000000002" }), cart({ id: "nophone", ageHours: 2, phone: null }),
      cart({ id: "optout", ageHours: 2, optedOut: true, phone: "+201000000003" }), cart({ id: "done", ageHours: 2, completedAt: now.toISOString(), phone: "+201000000004" }),
      cart({ id: "old", ageHours: 120, phone: "+201000000005" }),
    ];
    expect(await service.run(tenantId)).toMatchObject({ fetched: 6, sent: 1, recovered: 1, skipped: 3, failed: 0 });
    expect(sent[0]).toMatchObject({ to: "+201000000001", templateConfigKey: "cart_recovery_template", templateParams: ["Ali", "Tee", "https://shop.example/recover/due"] });
    expect((await service.run(tenantId)).sent).toBe(0);
    expect(await states()).toEqual({ due: "sent:", fresh: "pending:", nophone: "skipped:no_phone", optout: "skipped:opted_out", done: "recovered:", old: "skipped:too_old" });
    later(25);
    expect((await service.run(tenantId)).sent).toBe(2);
    expect(sent.filter((m) => m.to === "+201000000001")).toHaveLength(2);
    later(25);
    expect((await service.run(tenantId)).expired).toBe(1);
    expect((await states()).due).toBe("expired:");
    expect((await service.list(tenantId)).find((r) => r.shopifyCheckoutId === "due")!.reminders.map((r) => [r.nth, r.status])).toEqual([[1, "accepted"], [2, "accepted"]]);
  });

  it("is off until the owner decides who may be reminded, and starts from that moment", async () => {
    await settings.set(tenantId, "carts.recovery", {});
    checkouts = [cart({ id: "before", ageHours: 2 })];
    await expect(service.run(tenantId)).rejects.toMatchObject({ code: "cart-recovery-off", statusCode: 409 });
    // A trial works before the decision: it shows, and sends nothing.
    expect((await service.run(tenantId, { dryRun: true })).would).toHaveLength(1);
    await expect(service.saveSettings(tenantId, { enabled: true })).rejects.toMatchObject({ code: "cart-audience" });
    missing = ["template"];
    await expect(service.saveSettings(tenantId, { enabled: true, audience: "opted_in" })).rejects.toMatchObject({ code: "cart-no-template" });
    missing = [];
    await expect(service.saveSettings(tenantId, { maxSends: 9 })).rejects.toMatchObject({ code: "cart-settings" });
    expect((await service.saveSettings(tenantId, { enabled: true, audience: "not_opted_out", since: "2020-01-01" })).settings).toMatchObject({ enabled: true, since: now.toISOString() });
    await service.run(tenantId);
    expect(await states()).toEqual({ before: "skipped:before_start" });
    later(3);
    checkouts = [cart({ id: "after", ageHours: 2, phone: "+201000000002" })];
    const problems: unknown[] = [];
    expect(await service.runAll((_t, e) => problems.push(e))).toMatchObject({ sent: 1 });
    expect(problems).toEqual([]);
    // A change of the numbers keeps the moment it was switched on.
    expect((await service.saveSettings(tenantId, { maxSends: 1 })).settings).toMatchObject({ enabled: true, maxSends: 1, since: new Date(now.getTime() - 3 * HOUR).toISOString() });
  });

  it("a trial shows the text and sends, ends and skips nothing", async () => {
    checkouts = [cart({ id: "due", ageHours: 2 }), cart({ id: "old", ageHours: 200, phone: "+201000000002" })];
    const r = await service.run(tenantId, { dryRun: true });
    expect(r.would).toMatchObject([{ phone: "+201000000001", nth: 1 }]);
    expect(r.would[0]!.text).toContain("https://shop.example/recover/due");
    expect([tried, await states()]).toEqual([0, { due: "pending:", old: "pending:" }]);
  });

  it("nobody is reminded at night; the morning looks at everything again", async () => {
    checkouts = [cart({ id: "night", ageHours: 2 })];
    now.setUTCHours(23);
    checkouts[0]!.createdAt = new Date(now.getTime() - 2 * HOUR).toISOString();
    expect(await service.run(tenantId)).toMatchObject({ sent: 0, held: 1 });
    later(11);
    checkouts[0]!.completedAt = now.toISOString();
    expect(await service.run(tenantId)).toMatchObject({ sent: 0, recovered: 1 });
    expect(tried).toBe(0);
  });

  it("before the second reminder everything is looked at again: an order, a refusal, a later cart, a message that never arrived", async () => {
    checkouts = ["ordered", "refused", "newer", "lost", "fine"].map((id, i) => cart({ id, ageHours: 2, phone: `+20100000010${i}` }));
    expect((await service.run(tenantId)).sent).toBe(5);
    later(25);
    const customer = async (phone: string) => (await client.query("insert into customers (organization_id, phone) values ($1, $2) returning id", [tenantId, phone])).rows[0].id;
    // The order came from another of this customer's numbers.
    const buyer = await customer("+201000000999");
    await client.query("insert into customer_phones (organization_id, customer_id, phone, source) values ($1, $2, '+201000000100', 'person')", [tenantId, buyer]);
    await client.query("insert into orders (organization_id, order_number, customer_id, created_at) values ($1, 'CR-2', $2, $3)", [tenantId, buyer, now]);
    await gate.optOut(tenantId, "+201000000101", "message", "in.1");
    checkouts.push(cart({ id: "later", ageHours: 0.1, phone: "+201000000102" }));
    const { rows: [row] } = await client.query("select provider_message_id as id from cart_recovery_sends s join cart_recoveries c on c.id = s.cart_id where c.shopify_checkout_id = 'lost'");
    await client.query("insert into message_deliveries (organization_id, channel, provider_message_id, status) values ($1, 'whatsapp', $2, 'failed')", [tenantId, row.id]);
    sent.length = 0;
    await service.run(tenantId);
    expect(sent.map((m) => m.to)).toEqual(["+201000000104"]);
    expect(await states()).toEqual({ ordered: "recovered:", refused: "expired:opted_out", newer: "expired:newer_cart", lost: "expired:undelivered", fine: "sent:", later: "pending:" });
  });

  it("an order or a refusal between the list and the message stops it", async () => {
    checkouts = [cart({ id: "a", ageHours: 2, phone: "+201000000201" }), cart({ id: "b", ageHours: 3, phone: "+201000000202" })];
    during = () => gate.optOut(tenantId, "+201000000202", "message", "in.2");
    expect(await service.run(tenantId)).toMatchObject({ sent: 1 });
    expect(sent.map((m) => m.to)).toEqual(["+201000000201"]);
  });

  it("no clear answer: the cart stops until a person says what became of it", async () => {
    checkouts = [cart({ id: "came", ageHours: 2 }), cart({ id: "lost", ageHours: 2, phone: "+201000000002" })];
    failure = "uncertain";
    expect(await service.run(tenantId)).toMatchObject({ sent: 0, failed: 2 });
    failure = null;
    later(25);
    expect((await service.run(tenantId)).sent).toBe(0);
    expect(tried).toBe(2);
    const id = async (key: string) => (await service.list(tenantId)).find((r) => r.shopifyCheckoutId === key)!.id;
    await expect(service.settle(tenantId, await id("came"), "x", null)).rejects.toMatchObject({ code: "cart-settle" });
    expect(await service.settle(tenantId, await id("came"), "arrived", null)).toEqual({ status: "sent" });
    expect(await service.settle(tenantId, await id("lost"), "closed", null)).toEqual({ status: "expired" });
    await expect(service.settle(tenantId, await id("lost"), "arrived", null)).rejects.toMatchObject({ code: "cart-state" });
    expect((await service.run(tenantId)).sent).toBe(1);
    expect(sent.map((m) => m.to)).toEqual(["+201000000001"]);
  });

  it("a provider that doesn't answer ends the pass: the other carts keep their turn", async () => {
    checkouts = Array.from({ length: 8 }, (_, i) => cart({ id: `o${i}`, ageHours: 2, phone: `+20100000050${i}` }));
    failure = "uncertain";
    expect(await service.run(tenantId)).toMatchObject({ sent: 0, failed: 3 });
    expect(Object.values(await states()).filter((s) => s.startsWith("pending"))).toHaveLength(5);
  });

  it("switched off, or evening, while it runs: the rest is not sent", async () => {
    checkouts = Array.from({ length: 4 }, (_, i) => cart({ id: `s${i}`, ageHours: 2, phone: `+20100000060${i}` }));
    const on = await service.getSettings(tenantId);
    during = () => service.saveSettings(tenantId, { ...on, enabled: false });
    expect((await service.run(tenantId)).sent).toBe(1);
    // As it was, with its old starting moment.
    await settings.set(tenantId, CARTS_KEY, on);
    during = async () => { now.setUTCHours(23); };
    expect(await service.run(tenantId)).toMatchObject({ sent: 1, held: 2 });
  });

  it("an order the store has and SATURN could not take in yet counts as an order", async () => {
    checkouts = [cart({ id: "held", ageHours: 2, phone: "+201000000701" })];
    await client.query("insert into shopify_order_imports (organization_id, shopify_order_id, status, payload, received_at) values ($1, 'H1', 'failed', $2, $3)", [tenantId, JSON.stringify({ shipping_address: { phone: "+20 100 000 0701" } }), now]);
    expect((await service.run(tenantId)).sent).toBe(0);
    expect(tried).toBe(0);
    expect(await states()).toEqual({ held: "pending:" });
    // It entered: the cart was won back, not given up.
    const buyer = (await client.query("insert into customers (organization_id, phone) values ($1, '+201000000701') returning id", [tenantId])).rows[0].id;
    const order = (await client.query("insert into orders (organization_id, order_number, customer_id, created_at) values ($1, 'CR-H', $2, $3) returning id", [tenantId, buyer, now])).rows[0].id;
    await client.query("update shopify_order_imports set order_id = $2, status = 'imported' where organization_id = $1", [tenantId, order]);
    await service.run(tenantId);
    expect(await states()).toEqual({ held: "recovered:" });
  });

  it("many carts beside many held orders stay quick", async () => {
    await client.query("insert into shopify_order_imports (organization_id, shopify_order_id, status, payload, received_at) select $1, 'M' || n, 'failed', jsonb_build_object('phone', '+20109' || lpad(n::text, 7, '0'), 'words', repeat('order 123 ', 1500)), now() from generate_series(1, 200) n", [tenantId]);
    checkouts = Array.from({ length: 300 }, (_, i) => cart({ id: `m${i}`, ageHours: 2, phone: `+20108${String(i).padStart(7, "0")}` }));
    const started = Date.now();
    expect((await service.run(tenantId, { dryRun: true })).would).toHaveLength(50);
    expect(Date.now() - started).toBeLessThan(5_000);
    await client.query("delete from shopify_order_imports where organization_id = $1", [tenantId]);
  });

  it("a server that died while sending counts as no clear answer", async () => {
    checkouts = [cart({ id: "cut", ageHours: 2 })];
    during = async () => { throw new Error("killed"); };
    await service.run(tenantId);
    await client.query("update cart_recovery_sends set status = 'sending', created_at = now() - interval '11 minutes' where organization_id = $1", [tenantId]);
    await client.query("update cart_recoveries set status = 'sent' where organization_id = $1", [tenantId]);
    await service.run(tenantId);
    expect((await service.list(tenantId))[0]).toMatchObject({ status: "uncertain", lastError: "cut_off" });
    expect(tried).toBe(1);
  });

  it("an outage is tried again a few times, later each time, and then given up", async () => {
    checkouts = [cart({ id: "retry", ageHours: 2 })];
    failure = "temporary";
    for (let i = 0; i < 7; i++) {
      await service.run(tenantId);
      expect((await service.run(tenantId)).failed).toBe(0);
      await client.query("update cart_recoveries set next_try_at = null where organization_id = $1", [tenantId]);
    }
    expect(tried).toBe(5);
    expect(await states()).toEqual({ retry: "skipped:gave_up" });
  });

  it("keeps every cart when the account is the problem, or none is connected", async () => {
    checkouts = [1, 2, 3].map((n) => cart({ id: `acc${n}`, ageHours: 2, phone: `+20100000001${n}` }));
    failure = "account";
    expect(await service.run(tenantId)).toMatchObject({ sent: 0, failed: 1 });
    failure = null;
    channel = "simulated";
    expect(await service.run(tenantId)).toMatchObject({ sent: 0, failed: 1, errors: ["WhatsApp is not connected."] });
    expect(tried).toBe(2);
    expect((await service.list(tenantId)).map((r) => [r.status, r.sends])).toEqual([["pending", 0], ["pending", 0], ["pending", 0]]);
    channel = "whatsapp";
    expect((await service.run(tenantId)).sent).toBe(3);
    later(25);
    failure = "refused";
    await service.run(tenantId);
    // It only ends: it can still count as won back.
    expect((await service.list(tenantId)).map((r) => r.status)).toEqual(["expired", "expired", "expired"]);
  });

  it("too many offers lately: it waits, and nothing counts as failed", async () => {
    await settings.set(tenantId, "messages.marketing", { perDay: 1, perWeek: 3 });
    await gate.take(tenantId, "+201000000001", "offer");
    checkouts = [cart({ id: "capped", ageHours: 2 })];
    expect(await service.run(tenantId)).toMatchObject({ sent: 0, held: 1, failed: 0 });
    expect((await service.list(tenantId))[0]).toMatchObject({ status: "pending", sends: 0 });
  });

  it("two passes at the same moment send one reminder, ten times over", async () => {
    for (let i = 0; i < 10; i++) {
      checkouts = [cart({ id: `race${i}`, ageHours: 2, phone: `+2010000003${10 + i}` })];
      const both = await Promise.all([service.run(tenantId), service.run(tenantId)]);
      expect(both.reduce((n, r) => n + r.sent, 0)).toBe(1);
    }
    expect(tried).toBe(10);
  });

  it("a cart Shopify no longer shows is not written to", async () => {
    checkouts = [cart({ id: "gone", ageHours: 2 })];
    await service.run(tenantId, { dryRun: true });
    checkouts = [];
    expect((await service.run(tenantId)).sent).toBe(0);
    expect(tried).toBe(0);
  });

  it("respects a refusal given on a number that is no longer the main one", async () => {
    const id = randomUUID();
    await client.query("insert into customers (id, organization_id, phone) values ($1, $2, '+201000000021')", [id, tenantId]);
    await client.query("insert into customer_phones (organization_id, customer_id, phone, source) values ($1, $2, '+201000000020', 'person')", [tenantId, id]);
    await client.query("insert into consents (organization_id, customer_id, channel, purpose, granted, granted_at, source) values ($1, $2, 'whatsapp', 'marketing', false, now(), 'test')", [tenantId, id]);
    checkouts = [cart({ id: "oldnumber", ageHours: 2, phone: "+201000000020" })];
    expect(await service.run(tenantId)).toMatchObject({ sent: 0, skipped: 1 });
    await client.query("delete from customers where organization_id = $1", [tenantId]);
  });

  it("marks a cart recovered when the same phone orders, and reports it", async () => {
    checkouts = [cart({ id: "bought", ageHours: 2, phone: "+201000000009", total: 500 })];
    await service.run(tenantId);
    const customerId = randomUUID();
    await client.query("insert into customers (id, organization_id, phone) values ($1,$2,'+201000000009')", [customerId, tenantId]);
    await client.query(
      "insert into orders (organization_id, order_number, customer_id, created_at) values ($1,'CR-1',$2,$3)",
      [tenantId, customerId, now],
    );
    const report = await service.run(tenantId);
    expect(report.recovered).toBe(1);
    const row = (await service.list(tenantId))[0]!;
    expect(row.status).toBe("recovered");
    expect(row.recoveredOrderId).not.toBeNull();
    expect(await service.stats(tenantId, 30)).toMatchObject({ carts: 1, messaged: 1, recoveredAfterMessage: 1, recoveredValue: 500 });
    await client.query("delete from orders where organization_id=$1", [tenantId]);
    await client.query("delete from customers where organization_id=$1", [tenantId]);
  });
});
