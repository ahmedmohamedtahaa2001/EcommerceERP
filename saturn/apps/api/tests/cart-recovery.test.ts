import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { MessagingError, type OutboundMessage, type SendFailure } from "../src/contexts/integration/connections/messaging";
import {
  CartRecoveryService,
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

  it("writes a short item list", () => {
    expect(itemsText([{ title: "Tee", quantity: 2, sku: null }, { title: "Cap", quantity: 1, sku: null }])).toBe("2 × Tee، Cap");
  });
});

describe.skipIf(!runDbTests)("Cart recovery against Postgres", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  let now = new Date();
  let checkouts: AbandonedCheckout[] = [];
  let failSends = false;
  let failure: SendFailure | null = null;
  let tried = 0;
  const sent: OutboundMessage[] = [];
  const service = new CartRecoveryService({
    pool,
    clock: { now: () => now },
    source: { fetchAbandoned: async () => checkouts },
    messenger: {
      async send(_tenant, message) {
        tried++;
        if (failure) throw new MessagingError("no", failure, "1");
        if (failSends) throw new Error("WhatsApp down");
        sent.push(message);
        return { channel: "whatsapp", providerMessageId: "wamid.1" };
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
    failSends = false;
    failure = null;
    tried = 0;
    now = new Date();
  });

  afterAll(async () => {
    await client.query("delete from organizations where id=$1", [tenantId]);
    await pool.end();
    await client.end();
  });

  it("reminds at 1h and 24h, never twice, then expires", async () => {
    checkouts = [
      cart({ id: "due", ageHours: 2 }),
      cart({ id: "fresh", ageHours: 0.2, phone: "+201000000002" }),
      cart({ id: "nophone", ageHours: 2, phone: null }),
      cart({ id: "optout", ageHours: 2, optedOut: true, phone: "+201000000003" }),
      cart({ id: "done", ageHours: 2, completedAt: new Date().toISOString(), phone: "+201000000004" }),
      cart({ id: "old", ageHours: 120, phone: "+201000000005" }),
    ];
    const first = await service.run(tenantId);
    expect(first).toMatchObject({ fetched: 6, sent: 1, recovered: 1, skipped: 2, failed: 0 });
    // optout was skipped at upsert time, not counted by skipIneligible.
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: "+201000000001",
      templateConfigKey: "cart_recovery_template",
      templateParams: ["Ali", "Tee", "https://shop.example/recover/due"],
    });

    expect((await service.run(tenantId)).sent).toBe(0);

    const byId = async () =>
      Object.fromEntries(
        (await service.list(tenantId)).map((r) => [r.shopifyCheckoutId, `${r.status}:${r.skipReason ?? ""}`]),
      );
    expect(await byId()).toEqual({
      due: "sent:",
      fresh: "pending:",
      nophone: "skipped:no_phone",
      optout: "skipped:opted_out",
      done: "recovered:",
      old: "skipped:too_old",
    });

    now = new Date(Date.now() + 25 * HOUR);
    checkouts = [];
    const followUp = await service.run(tenantId);
    expect(followUp.sent).toBe(2); // the follow-up for "due" + the first reminder for "fresh"
    expect(sent.filter((m) => m.to === "+201000000001")).toHaveLength(2);

    now = new Date(Date.now() + 50 * HOUR);
    const later = await service.run(tenantId);
    expect(later.expired).toBe(1);
    expect((await byId()).due).toBe("expired:");
  });

  it("releases a failed send so the next run retries it", async () => {
    checkouts = [cart({ id: "retry", ageHours: 2 })];
    failSends = true;
    const failed = await service.run(tenantId);
    expect(failed).toMatchObject({ sent: 0, failed: 1 });
    expect((await service.list(tenantId))[0]).toMatchObject({ status: "pending", sends: 0, lastError: "WhatsApp down" });
    failSends = false;
    expect((await service.run(tenantId)).sent).toBe(1);
  });

  it("keeps every cart when the WhatsApp account is the problem", async () => {
    checkouts = [1, 2, 3].map((n) => cart({ id: `acc${n}`, ageHours: 2, phone: `+20100000001${n}` }));
    failure = "account";
    expect(await service.run(tenantId)).toMatchObject({ sent: 0, failed: 1 });
    expect(tried).toBe(1);
    expect((await service.list(tenantId)).map((r) => r.status)).toEqual(["pending", "pending", "pending"]);
    failure = null;
    expect((await service.run(tenantId)).sent).toBe(3);
    // A refusal of the second reminder ends the cart; it can still count as won back.
    now = new Date(Date.now() + 25 * HOUR);
    checkouts = [];
    failure = "refused";
    await service.run(tenantId);
    expect((await service.list(tenantId)).map((r) => r.status)).toEqual(["expired", "expired", "expired"]);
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
      "insert into orders (organization_id, order_number, customer_id) values ($1,'CR-1',$2)",
      [tenantId, customerId],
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
