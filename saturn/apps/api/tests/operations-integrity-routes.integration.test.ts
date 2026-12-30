import { randomUUID } from "node:crypto";

import Redis from "ioredis";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { PgReservationBalanceReader, PgReservationStore } from "../src/contexts/inventory/stock/pg-reservation-store";
import { PgStockStore } from "../src/contexts/inventory/stock/pg-store";
import { RedisLock } from "../src/contexts/inventory/stock/redis-lock";
import { ReservationService } from "../src/contexts/inventory/stock/reservation-service";
import { StockService } from "../src/contexts/inventory/stock/service";
import { ShopifyOrderSync } from "../src/contexts/integration/integrations/shopify/order-sync";
import { argon2Hasher } from "../src/contexts/platform/auth/passwords";
import { PgOrderStore } from "../src/contexts/sales/orders/pg-store";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { buildFullApp } from "../src/wiring";

/**
 * The operations-integrity release over HTTP, with real people, roles and row
 * security: who may receive and inspect a return, who may say what happened
 * to a parcel, who sees money, and what a Shopify "fulfilled" does.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const PASSWORD = "correct-horse-battery";

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("operations integrity over HTTP", () => {
  const [org, other] = [randomUUID(), randomUUID()];
  const [main, second, variant, customer] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  const people: string[] = [];
  const token: Record<string, string> = {};
  let app: ReturnType<typeof buildFullApp>;
  let redis: Redis;
  let orderId = "";
  let line = "";

  const call = (who: string | null, method: "GET" | "POST", url: string, payload?: object) =>
    app.inject({ method, url, ...(payload ? { payload } : {}), headers: { "idempotency-key": randomUUID(), ...(who ? { authorization: `Bearer ${token[who]}` } : {}) } });
  const person = async (name: string, role: string, orgId = org) => {
    const id = randomUUID();
    people.push(id);
    const email = `${id}@ops-integrity.test`;
    await client.query("insert into users (id, email, password_hash) values ($1, $2, $3)", [id, email, await argon2Hasher.hash(PASSWORD)]);
    await client.query("insert into memberships (organization_id, user_id, role) values ($1, $2, $3)", [orgId, id, role]);
    token[name] = (await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email, password: PASSWORD } })).json<{ token: string }>().token;
    return id;
  };
  const setOrder = (status: string) => client.query("update orders set status = $2 where id = $1", [orderId, status]);
  const orderStatus = async () => (await client.query("select status from orders where id = $1", [orderId])).rows[0].status as string;
  const onHand = async () =>
    Number((await client.query("select coalesce(sum(quantity), 0) n from stock_balances where organization_id = $1 and bucket = 'on_hand'", [org])).rows[0].n);
  const inspection = (locationId = main) => ({
    results: [
      { orderLineId: line, outcome: "sellable", quantity: 1, locationId },
      { orderLineId: line, outcome: "damaged", quantity: 1, cause: "customer" },
    ],
  });

  beforeAll(async () => {
    await client.connect();
    await client.query("insert into organizations (id, slug, name) values ($1, $2, 'Ops'), ($3, $4, 'Other')", [org, `ops-${org}`, other, `ops-${other}`]);
    await client.query("insert into locations (id, organization_id, type, name, code) values ($1, $3, 'warehouse', 'Main', 'M'), ($2, $3, 'warehouse', 'Second', 'S')", [main, second, org]);
    const p = (await client.query("insert into products (organization_id, name_ar, name_en, status) values ($1, 'ق', 'P', 'active') returning id", [org])).rows[0].id;
    await client.query("insert into variants (id, organization_id, product_id, sku, price_minor, currency) values ($1, $2, $3, 'OPS-1', 10000, 'EGP')", [variant, org, p]);
    await client.query("insert into customers (id, organization_id, phone) values ($1, $2, '+201000000400')", [customer, org]);
    redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 1 });
    app = buildFullApp(pool, redis, { logger: false });
    await app.ready();
    for (const role of ["owner", "warehouse", "support", "viewer", "manager"]) await person(role, role);
    await person("stranger", "owner", other);
    const scoped = await person("scoped", "warehouse");
    // Warehouse people work only where they are assigned; no assignment means nowhere.
    await client.query("insert into user_locations (organization_id, user_id, location_id) values ($1, $2, $3), ($1, $4, $5)", [org, scoped, second, people[1], main]);
    await person("unassigned", "warehouse");
  }, 60_000);

  beforeEach(async () => {
    orderId = randomUUID();
    await client.query(
      "insert into orders (id, organization_id, order_number, customer_id, status, currency, subtotal_minor, total_minor) values ($1, $2, $3, $4, 'returned_to_sender', 'EGP', 20000, 20000)",
      [orderId, org, `OI-${orderId.slice(0, 8)}`, customer]);
    line = (await client.query(
      "insert into order_lines (organization_id, order_id, variant_id, sku, quantity, unit_price_minor, currency) values ($1, $2, $3, 'OPS-1', 2, 10000, 'EGP') returning id",
      [org, orderId, variant])).rows[0].id;
    await client.query("insert into payments (organization_id, order_id, method, amount_minor, currency, status) values ($1, $2, 'cod', 20000, 'EGP', 'pending')", [org, orderId]);
  });

  afterAll(async () => {
    await app?.close();
    for (const table of ["audit_log", "stock_movements"]) await client.query(`delete from ${table} where organization_id = any($1)`, [[org, other]]);
    await client.query("delete from organizations where id = any($1)", [[org, other]]);
    await client.query("delete from users where id = any($1)", [people]);
    await client.end();
    await pool.end();
    redis?.disconnect();
  });

  describe("receiving and inspecting a return", () => {
    it("is done by the warehouse, and leaves an audit entry", async () => {
      const received = await call("warehouse", "POST", "/v1/returns/refused", { orderId });
      expect(received.statusCode, received.body).toBe(201);
      const { id } = received.json<{ id: string }>();
      const before = await onHand();
      const inspected = await call("warehouse", "POST", `/v1/returns/${id}/inspection`, inspection());
      expect(inspected.statusCode, inspected.body).toBe(200);
      expect(inspected.json()).toMatchObject({ status: "dispositioned", restocked: 1 });
      expect((await call("warehouse", "POST", `/v1/returns/${id}/inspection`, inspection())).statusCode).toBe(409);
      expect(await onHand()).toBe(before + 1);
      const audit = await client.query("select action from audit_log where organization_id = $1 and object_id = $2 order by created_at", [org, id]);
      expect(audit.rows.map((r) => r.action)).toEqual(["return.refused_received", "return.inspected"]);
    });

    it.each<[string | null, number]>([[null, 401], ["support", 403], ["viewer", 403], ["stranger", 404]])("refuses %s with %i", async (who, status) => {
      expect((await call(who, "POST", "/v1/returns/refused", { orderId })).statusCode).toBe(status);
      const { id } = (await call("owner", "POST", "/v1/returns/refused", { orderId })).json<{ id: string }>();
      const before = await onHand();
      expect((await call(who, "POST", `/v1/returns/${id}/inspection`, inspection())).statusCode).toBe(status);
      expect(await onHand()).toBe(before);
    });

    it("never puts stock in a location the person may not use, and saves nothing", async () => {
      const { id } = (await call("owner", "POST", "/v1/returns/refused", { orderId })).json<{ id: string }>();
      const before = await onHand();
      for (const who of ["scoped", "unassigned"]) {
        expect((await call(who, "POST", `/v1/returns/${id}/inspection`, inspection(main))).statusCode).toBe(403);
      }
      expect(await onHand()).toBe(before);
      expect((await call("scoped", "POST", `/v1/returns/${id}/inspection`, inspection(second))).statusCode).toBe(200);
    });

    it("lets the warehouse receive, but leaves the other steps to the office", async () => {
      await setOrder("delivered");
      const { id } = (await call("owner", "POST", "/v1/returns", { orderId, reasonCode: "quality", lines: [{ orderLineId: line, quantity: 1 }] })).json<{ id: string }>();
      expect((await call("warehouse", "POST", `/v1/returns/${id}/transition`, { status: "approved" })).statusCode).toBe(403);
      for (const status of ["approved", "label_issued", "in_transit_back"]) {
        expect((await call("owner", "POST", `/v1/returns/${id}/transition`, { status })).statusCode).toBe(200);
      }
      expect((await call("warehouse", "POST", `/v1/returns/${id}/transition`, { status: "received" })).statusCode).toBe(200);
      expect((await call("owner", "POST", `/v1/returns/${id}/transition`, { status: "dispositioned" })).statusCode).toBe(422);
    });
  });

  describe("recording what happened to a parcel", () => {
    const problem = async (reason = "SHIPMENT_NOT_LINKED") =>
      (await client.query("insert into exceptions (organization_id, order_id, reason_code, status, due_at) values ($1, $2, $3, 'open', now()) returning id", [org, orderId, reason])).rows[0].id as string;
    const resolve = (who: string | null, id: string, body: object) => call(who, "POST", `/v1/exceptions/${id}/resolve`, { resolution: "Asked the courier", ...body });

    it("needs an answer from the list, and changes neither the order nor its cash", async () => {
      await setOrder("shipped");
      const id = await problem();
      expect((await resolve("manager", id, {})).statusCode).toBe(422);
      expect((await resolve("manager", id, { outcome: "paid" })).statusCode).toBe(422);
      expect((await resolve("manager", id, { outcome: "delivered" })).statusCode).toBe(200);
      const saved = (await client.query("select status, outcome, resolved_by, resolved_at from exceptions where id = $1", [id])).rows[0];
      expect(saved).toMatchObject({ status: "resolved", outcome: "delivered" });
      expect(saved.resolved_by).toBeTruthy();
      expect(saved.resolved_at).toBeTruthy();
      expect(await orderStatus()).toBe("shipped");
      expect((await client.query("select status, collected_minor from payments where order_id = $1", [orderId])).rows[0]).toMatchObject({ status: "pending", collected_minor: 0 });
      const listed = (await call("manager", "GET", "/v1/shipping/unmatched-orders")).json<{ orders: { orderId: string; recordedOutcome: string }[] }>();
      expect(listed.orders.find((o) => o.orderId === orderId)).toMatchObject({ recordedOutcome: "delivered" });
    });

    it("is refused to people who don't handle shipments; other problems need no answer", async () => {
      expect((await resolve("support", await problem(), { outcome: "delivered" })).statusCode).toBe(403);
      expect((await resolve("viewer", await problem("ADDRESS_INCOMPLETE"), {})).statusCode).toBe(403);
      expect((await resolve("manager", await problem("INVALID_PHONE"), {})).statusCode).toBe(200);
    });
  });

  it("shows money on the dashboard only to people who may read finance", async () => {
    await setOrder("shipped");
    const owner = (await call("owner", "GET", "/v1/dashboard/today")).json();
    expect(owner.shippedNotConfirmed.valueMinor).toBeGreaterThanOrEqual(20000);
    const warehouse = (await call("warehouse", "GET", "/v1/dashboard/today")).json();
    expect(warehouse.codUnpaid).toBeNull();
    expect(warehouse.shippedNotConfirmed).toEqual({ count: owner.shippedNotConfirmed.count, valueMinor: null });
  });

  it("lets no API key manage accounts, whatever its scopes", async () => {
    const created = await call("owner", "POST", "/v1/api-keys", { name: "k", scopes: ["users:write", "users:read"] });
    expect(created.statusCode, created.body).toBe(201);
    const body = created.json<{ key?: string; token?: string; secret?: string }>();
    const key = body.key ?? body.token ?? body.secret;
    const r = await app.inject({
      method: "POST", url: "/v1/users", headers: { authorization: `Bearer ${key}`, "x-api-key": String(key), "idempotency-key": randomUUID() },
      payload: { email: "made-by-key@ops-integrity.test", fullName: "K", role: "owner", password: PASSWORD },
    });
    expect(r.statusCode, r.body).toBe(403);
  });

  it("takes Shopify's 'fulfilled' as shipped once, with no shipment and no courier cash", async () => {
    await setOrder("confirmed");
    const shopifyId = String(Date.now());
    await client.query("insert into shopify_order_imports (organization_id, shopify_order_id, status, payload, order_id) values ($1, $2, 'imported', '{}', $3)", [org, shopifyId, orderId]);
    const store = new PgStockStore(pool);
    const clock = { now: () => new Date() };
    const reservations = new ReservationService({
      store: new PgReservationStore(pool), balances: new PgReservationBalanceReader(pool),
      movements: new StockService({ store, transactions: store, clock } as never), lock: new RedisLock(redis), clock,
    } as never);
    const sync = new ShopifyOrderSync(pool, {} as never, new PgOrderStore(pool), reservations);
    const state = { cancelledAt: null, displayFulfillmentStatus: "FULFILLED", fulfillments: [{ createdAt: new Date().toISOString(), trackingInfo: [{ number: "81234567", company: "Bosta" }] }] };
    const before = (await call("owner", "GET", "/v1/finance/cash-position")).json();
    expect(await sync.applyPull(org, shopifyId, state as never)).toBe("shipped");
    expect(await sync.applyPull(org, shopifyId, state as never)).toBeNull();
    expect(await orderStatus()).toBe("shipped");
    expect((await client.query("select count(*)::int n from order_events where order_id = $1 and to_status = 'shipped'", [orderId])).rows[0].n).toBe(1);
    expect((await client.query("select count(*)::int n from shipments where order_id = $1", [orderId])).rows[0].n).toBe(0);
    const after = (await call("owner", "GET", "/v1/finance/cash-position")).json();
    expect(after.withCourierMinor).toBe(before.withCourierMinor);
    expect(after.unconfirmedMinor).toBe(before.unconfirmedMinor + 20000);
  });
});
