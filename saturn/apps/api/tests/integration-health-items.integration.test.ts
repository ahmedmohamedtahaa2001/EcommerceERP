import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { healthItemsResponseSchema, healthOverviewResponseSchema } from "@saturn/contracts";

import { IntegrationHealthCenterService } from "../src/contexts/integration/health/center-service";
import { ShopifyCustomerSync } from "../src/contexts/integration/integrations/shopify/customer-sync";
import type { AdminTokenManager } from "../src/contexts/integration/integrations/shopify/admin-token";
import type { FoundSubscription } from "../src/contexts/integration/integrations/shopify/webhook-registration";
import { ShopifyWebhookWatch, wantedWebhooks } from "../src/contexts/integration/integrations/shopify/webhook-watch";
import { ItemProblems, pruneItemProblems } from "../src/contexts/integration/sync/item-problems";
import { SyncService } from "../src/contexts/integration/sync/sync-service";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { runWithUser } from "../src/infrastructure/supabase/request-context";
import { addTestMember, removeTestMembers } from "./helpers/act-as";

/** Records that are not in step, and the watch over the store's webhooks, against Postgres. */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const A = "00000000-0000-4000-8000-00000000ad01";
const B = "00000000-0000-4000-8000-00000000ad02";
const SHOP = "watch-test.myshopify.com";
const BASE = "https://saturn.example.com";

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("records not in step, and webhooks watched (DB)", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const sync = new SyncService({ pool, events: { publish: async () => undefined, changed: () => undefined } as never, audit: { record: async () => undefined } as never });
  const center = new IntegrationHealthCenterService({ pool, observe: (t) => sync.observe(t), nextScheduledAt: async () => null });
  let ownerA = "", ownerB = "", salesA = "";
  const clean = async () => {
    for (const table of ["sync_item_problems", "shopify_webhook_watch", "integration_inbox", "shipment_requests", "shopify_pending_writes", "shopify_order_imports", "orders", "shopify_customer_links", "customers", "shopify_connections"]) {
      await client.query(`delete from ${table} where organization_id = any($1)`, [[A, B]]);
    }
  };
  beforeAll(async () => {
    await client.connect();
    for (const [id, slug] of [[A, "items-a"], [B, "items-b"]]) {
      await client.query("insert into organizations (id, slug, name) values ($1, $2, $2) on conflict (id) do nothing", [id, slug]);
    }
    await clean();
    ownerA = await addTestMember(client, A, "owner");
    salesA = await addTestMember(client, A, "sales_agent");
    ownerB = await addTestMember(client, B, "owner");
  });
  beforeEach(async () => {
    await clean();
    await client.query("insert into shopify_connections (organization_id, shop_domain, active, auth_type, webhook_secret) values ($1, $2, true, 'client_credentials', 'x')", [A, SHOP]);
  });
  afterAll(async () => {
    await clean();
    await removeTestMembers(client);
    await client.query("delete from organizations where id = any($1)", [[A, B]]);
    await client.end();
    await pool.end();
  });
  const seen = (user: string, org = A) => runWithUser(user, () => center.items(org, {}, true));
  const order = async (number: string, placed = "2 hours") => {
    const customer = (await client.query<{ id: string }>("insert into customers (organization_id, phone, full_name) values ($1, $2, 'T') returning id", [A, `+2010${Math.floor(Math.random() * 1e8).toString().padStart(8, "0")}`])).rows[0]!.id;
    return (await client.query<{ id: string }>(
      `insert into orders (organization_id, order_number, customer_id, status, currency, channel, created_at, idempotency_key)
       values ($1, $2, $3, 'pending', 'EGP', 'shopify', now() - $4::interval, $5) returning id`, [A, number, customer, placed, randomUUID()])).rows[0]!.id;
  };
  const imported = (shopifyId: string, orderId: string | null, extra: Record<string, unknown> = {}) => client.query(
    `insert into shopify_order_imports (organization_id, shopify_order_id, shopify_order_name, status, order_id, payload, attempts, error_detail, push_error)
     values ($1, $2, '#' || $2, $3, $4, '{}', $5, $6, $7)`,
    [A, shopifyId, orderId ? "imported" : "failed", orderId, extra.attempts ?? 1, extra.error ?? null, extra.push ?? null]);

  it("a customer that fails is written once, counted up, and closed when it goes through or is gone", async () => {
    // Postgres refuses a zero character in text.
      let nodes = [{ id: "gid://shopify/Customer/1", firstName: "Bad\u0000", lastName: null, email: null, phone: "+201000000901", defaultAddress: null },
        { id: "gid://shopify/Customer/2", firstName: "Good", lastName: null, email: null, phone: "+201000000902", defaultAddress: null }];
      const step = new ShopifyCustomerSync(pool, { getAccessToken: async () => "t" } as unknown as AdminTokenManager,
        (async () => new Response(JSON.stringify({ data: { customers: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } }))) as unknown as typeof fetch);
      for (let i = 0; i < 2; i++) expect((await step.run(A, SHOP)).failed).toBe(1);
      const r = await seen(ownerA);
      expect(healthItemsResponseSchema.safeParse(r).error).toBeUndefined();
      expect(r.items).toEqual([expect.objectContaining({ source: "record", entity: "customer", externalId: "gid://shopify/Customer/1", attempts: 2, state: "failed", mayPass: false, error: "Refused by the database (22021).", next: "next-sync" })]);
      // Another business sees nothing of it.
      expect((await seen(ownerB, A)).total).toBe(0);

      nodes[0]!.firstName = "Fine";
      await step.run(A, SHOP);
      expect((await seen(ownerA)).total).toBe(0);
      const kept = async () => (await client.query("select attempts, closed_as from sync_item_problems where organization_id = $1", [A])).rows;
      expect(await kept()).toEqual([{ attempts: 2, closed_as: "succeeded" }]);

      // Fails again: a new story, not the old count. Then Shopify deletes it.
      nodes[0]!.firstName = "Bad\u0000";
      await step.run(A, SHOP);
      expect((await seen(ownerA)).items[0]!.attempts).toBe(1);
      nodes = nodes.slice(1);
      await step.run(A, SHOP);
      expect(await kept()).toEqual([{ attempts: 1, closed_as: "gone" }]);
      await client.query("update sync_item_problems set closed_at = now() - interval '31 days' where organization_id = $1", [A]);
      expect(await pruneItemProblems(pool)).toBeGreaterThanOrEqual(1);
      expect(await kept()).toEqual([]);
  });

  it("a list that was not read to its end closes nothing it did not see", async () => {
    const start = () => new ItemProblems(pool, A, { provider: "shopify", entity: "stock", operation: "pull" }).begin();
    const one = await start();
    one.failed("item@1", new Error("x"));
    one.failed("item@2", Object.assign(new Error("t"), { name: "TimeoutError" }), { wrote: true });
    await one.save({ whole: true, seen: new Set(["item@1", "item@2"]) });
    const cut = await start();
    cut.ok("item@1");
    await cut.save({ whole: false, seen: new Set(["item@1"]) });
    expect((await seen(ownerA)).items.map((x) => [x.externalId, x.state])).toEqual([["item@2", "unclear"]]);
  });

  it("brings every kind together, says what is next, and hides webhooks from who may not see them", async () => {
    await imported("901", null, { attempts: 3, error: "Unknown currency" });
    await imported("902", null, { attempts: 10, error: "No phone" });
    const pushed = await order("SO-1"); await imported("903", pushed, { push: "Shopify: already fulfilled" });
    await client.query("update orders set status = 'cancelled' where id = $1", [pushed]);
    const parcel = await order("SO-2");
    await client.query("insert into shipment_requests (organization_id, idempotency_key, order_id, status, unique_reference) values ($1, 'k', $2, 'unknown', 'ref-1')", [A, parcel]);
    await client.query("insert into integration_inbox (organization_id, provider, topic, delivery_id, payload, status, attempts, last_error) values ($1, 'shopify', 'orders/create', 'd1', '{}', 'dead', 8, 'x')", [A]);
    const r = await seen(ownerA);
    expect(r.total).toBe(5);
    expect(r.items[0]).toMatchObject({ source: "parcel", state: "unclear", label: "SO-2", externalId: "ref-1", next: "person" });
    const by = Object.fromEntries(r.items.map((x) => [x.externalId ?? x.source, x]));
    expect(by["901"]).toMatchObject({ next: "next-sync", nextAttemptAt: expect.any(String) });
    expect(by["902"]).toMatchObject({ next: "person", nextAttemptAt: null });
    expect(by["903"]).toMatchObject({ source: "order-status", error: "Shopify: already fulfilled", internalId: pushed });
    expect((await seen(salesA)).items.some((x) => x.source === "webhook")).toBe(false);
    expect((await runWithUser(ownerA, () => center.items(A, {}, false))).items.some((x) => x.source === "webhook")).toBe(false);
    expect((await runWithUser(ownerA, () => center.items(A, { provider: "bosta" }, true))).total).toBe(1);
    // The screen that lists edits and webhooks apart gets neither, also not in the count.
    const apart = await runWithUser(ownerA, () => center.items(A, { withoutOwnLists: true }, true));
    expect([apart.total, apart.items.some((x) => x.source === "webhook")]).toEqual([4, false]);
    // Cancelled in Shopify after all: nothing is left to do.
    await client.query("update shopify_order_imports set shopify_status = 'cancelled' where shopify_order_id = '903' and organization_id = $1", [A]);
    expect((await seen(ownerA)).total).toBe(4);
  });

  function store(found: FoundSubscription[]) {
    const asked: string[] = [];
    const state = { found, fail: null as Error | null, refuse: false };
    const audits: unknown[] = [];
    const watch = (repair: boolean) => new ShopifyWebhookWatch({
      pool, repair, audit: { record: async (e) => { audits.push(e); } },
      registrar: {
        subscriptions: async () => { if (state.fail) throw state.fail; return [...state.found]; },
        subscribe: async (_t, _s, topic, uri) => { asked.push(topic); if (state.refuse) return "No"; state.found.push({ topic, uri, apiVersion: "2026-07" }); return null; },
      },
    });
    return { state, asked, audits, watch };
  }
  const all = (changes = false) => wantedWebhooks(BASE, A, changes).map((w) => ({ ...w, apiVersion: "2026-07" }));
  const issues = async () => {
    const o = await runWithUser(ownerA, () => center.overview(A, true));
    expect(healthOverviewResponseSchema.safeParse(o).error).toBeUndefined();
    return { list: o.issues.map((i) => i.category).filter((c) => c.startsWith("webhooks-")), watch: o.providers.find((p) => p.provider === "shopify")!.webhookWatch };
  };

  it("only looks by itself; says what is missing; puts it back when told to", async () => {
    const s = store(all());
    const quiet = s.watch(false);
    await quiet.runAll(() => { throw new Error("no problem expected"); });
    expect((await issues()).list).toEqual([]);
    s.state.found = s.state.found.filter((f) => f.topic !== "ORDERS_CREATE");
    expect(await quiet.look(A, false)).toEqual({ state: "missing", missing: ["ORDERS_CREATE"], restored: [], refused: [] });
    expect(s.asked).toEqual([]);
    expect(await issues()).toMatchObject({ list: ["webhooks-missing"], watch: { missing: ["ORDERS_CREATE"] } });

    s.state.refuse = true;
    expect(await quiet.look(A, true, ownerA)).toMatchObject({ state: "missing", restored: [], refused: ["ORDERS_CREATE: No"] });
    expect(s.audits).toEqual([]);
    s.state.refuse = false;
    expect(await quiet.look(A, true, ownerA)).toEqual({ state: "whole", missing: [], restored: ["ORDERS_CREATE"], refused: [] });
    expect(s.audits).toEqual([expect.objectContaining({ action: "shopify.webhooks_restored", actorType: "user", actorId: ownerA })]);
    expect((await issues()).watch).toMatchObject({ missing: [], restoredAt: expect.any(String), error: null });
    // Again: nothing to do, nothing asked twice.
    await s.watch(true).runAll(() => undefined);
    expect(s.asked).toEqual(["ORDERS_CREATE", "ORDERS_CREATE"]);
  });

  it("a look that fails changes no verdict, and is told after three", async () => {
    const s = store(all());
    const w = s.watch(true);
    await w.look(A, false);
    s.state.fail = new Error("Shopify answered HTTP 503.");
    const problems: string[] = [];
    for (let i = 0; i < 3; i++) await w.runAll((t) => problems.push(t));
    expect(problems.filter((x) => x === A)).toHaveLength(3);
    expect(s.asked).toEqual([]);
    expect(await issues()).toMatchObject({ list: ["webhooks-unchecked"], watch: { missing: [], error: "Shopify answered HTTP 503." } });
  });

  it("a store with nothing left to tell by is not guessed at, and another store starts anew", async () => {
    const s = store([]);
    expect(await s.watch(true).look(A, true)).toEqual({ state: "unknown", missing: [], restored: [], refused: [] });
    expect(s.asked).toEqual([]);
    const w = s.watch(false);
    await w.remember(A, SHOP, `${BASE}/`, true);
    expect((await w.look(A, false)).missing).toHaveLength(9);
    await w.remember(A, SHOP, BASE); // Saving the link again keeps instant updates.
    expect((await w.look(A, false)).missing).toHaveLength(9);
    await client.query("update shopify_connections set shop_domain = 'other.myshopify.com' where organization_id = $1", [A]);
    await w.remember(A, "other.myshopify.com", BASE);
    expect((await issues()).watch).toMatchObject({ checkedAt: expect.any(String), missing: [] });
    expect((await w.look(A, false)).missing).toHaveLength(2);
    await client.query("update shopify_connections set active = false where organization_id = $1", [A]);
    await expect(w.look(A, false)).rejects.toThrow("not connected");
    const asked: string[] = [];
    await w.runAll((x) => asked.push(x));
    expect(asked).not.toContain(A);
  });

  it("a store disconnected and linked again starts without instant updates and without old counts", async () => {
    const s = store(all(true));
    const w = s.watch(true);
    await w.remember(A, SHOP, BASE, true);
    await w.look(A, false);
    await client.query("update shopify_webhook_watch set whole_since = now() - interval '9 days' where organization_id = $1", [A]);
    await w.forget(A); // Disconnected on purpose.
    await imported("20", await order("SO-20", "3 hours"));
    s.state.found = all();
    await w.remember(A, SHOP, BASE);
    expect((await issues()).list).toEqual([]);
    expect(await w.look(A, true)).toMatchObject({ state: "whole", restored: [] });
    expect((await issues()).list).toEqual([]);
    expect(s.asked).toEqual([]);
  });

  it("an order the sync brought without its webhook is counted, once it had its hour", async () => {
    await store(all()).watch(false).look(A, false);
    const early = await order("SO-10", "3 hours"); await imported("10", early);
    // Placed before all webhooks were known to be there.
    expect((await issues()).list).toEqual([]);
    await client.query("update shopify_webhook_watch set whole_since = now() - interval '10 hours' where organization_id = $1", [A]);
    const told = await order("SO-11", "3 hours"); await imported("11", told);
    await client.query("insert into integration_inbox (organization_id, provider, topic, delivery_id, external_resource_id, payload, status) values ($1, 'shopify', 'orders/create', 'd11', '11', '{}', 'processed')", [A]);
    await imported("12", await order("SO-12", "10 minutes"));
    await imported("13", await order("SO-13", "30 hours"));
    expect(await issues()).toMatchObject({ list: ["webhooks-missed"], watch: { missedOrders: 1 } });
  });
});
