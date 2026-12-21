import { randomUUID } from "node:crypto";

import Redis from "ioredis";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { argon2Hasher } from "../src/contexts/platform/auth/passwords";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { buildFullApp } from "../src/wiring";

/**
 * COD confirmation and the dashboard, end to end through the API, as Bosla
 * does it: a validated COD order waits for the customer's answer; the answer
 * (typed by the customer, in Egyptian Arabic) moves the order.
 */
const databaseUrl =
  process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-0000000c0f01";
const PASSWORD = "correct-horse-battery";

describe.skipIf(!runDbTests)("COD confirmations and dashboard", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  let app: ReturnType<typeof buildFullApp>;
  let redis: Redis;
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const sku = `CF-${randomUUID().slice(0, 6)}`;
  const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}` });

  async function member(who: string, role: string) {
    const id = randomUUID();
    ids[who] = id;
    const email = `${who}-${id}@cf.test`;
    await client.query("insert into users (id, email, password_hash, full_name) values ($1, $2, $3, $4)",
      [id, email, await argon2Hasher.hash(PASSWORD), who]);
    await client.query("insert into memberships (organization_id, user_id, role) values ($1, $2, $3)", [ORG, id, role]);
    const login = await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email, password: PASSWORD } });
    tokens[who] = login.json<{ token: string }>().token;
  }

  async function validatedCodOrder(phone: string): Promise<string> {
    const created = await app.inject({
      method: "POST", url: "/v1/orders",
      headers: { ...as("sales"), "idempotency-key": randomUUID() },
      payload: {
        customer: { phone, fullName: "منى" },
        address: { line1: "12 Tahrir", city: "Cairo", governorate: "Cairo" },
        lines: [{ sku, quantity: 1, unitPriceMinor: 25000 }],
        payment: { method: "cod" },
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    const orderId = created.json<{ order: { id: string } }>().order.id;
    const validated = await app.inject({
      method: "POST", url: `/v1/orders/${orderId}/validate`, headers: as("sales"), payload: { locationId: ids.wh },
    });
    expect(validated.json<{ status: string }>().status, validated.body).toBe("validated");
    return orderId;
  }

  const taskFor = async (orderId: string | undefined) => {
    const list = await app.inject({ method: "GET", url: "/v1/confirmations", headers: as("sales") });
    return list.json<{ confirmations: { taskId: string; orderId: string; sends: number }[] }>()
      .confirmations.find((c) => c.orderId === orderId);
  };
  const reserved = async () =>
    (await client.query<{ n: number }>(
      "select coalesce(sum(quantity),0)::int as n from stock_balances where organization_id=$1 and bucket='reserved'",
      [ORG])).rows[0]!.n;

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'cf-test', 'CF')", [ORG]);
    redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 1 });
    app = buildFullApp(pool, redis, { logger: false });
    await app.ready();
    await member("owner", "owner");
    await member("sales", "sales_agent");
    const loc = await app.inject({ method: "POST", url: "/v1/locations", headers: as("owner"),
      payload: { type: "warehouse", name: "WH", code: `CF-${randomUUID().slice(0, 4)}` } });
    ids.wh = loc.json<{ id: string }>().id;
    const product = await app.inject({ method: "POST", url: "/v1/products", headers: as("owner"),
      payload: { nameAr: "تيشيرت", nameEn: "Tee", status: "active" } });
    ids.product = product.json<{ id: string }>().id;
    await app.inject({ method: "PATCH", url: `/v1/products/${ids.product}`, headers: as("owner"), payload: { status: "active" } });
    const variant = await app.inject({ method: "POST", url: "/v1/variants", headers: as("owner"),
      payload: { productId: ids.product, sku, priceMinor: 25000 } });
    ids.variant = variant.json<{ id: string }>().id;
    await app.inject({ method: "POST", url: "/v1/inventory/adjustments", headers: as("owner"),
      payload: { variantId: ids.variant, locationId: ids.wh, bucket: "on_hand", delta: 10, reason: "FOUND" } });
    const team = await app.inject({ method: "GET", url: "/v1/users", headers: as("owner") });
    const salesMembership = team.json<{ members: { id: string; userId: string }[] }>()
      .members.find((m) => m.userId === ids.sales)!.id;
    await app.inject({ method: "PUT", url: `/v1/users/${salesMembership}/locations`, headers: as("owner"),
      payload: { locationIds: [ids.wh] } });
    const cost = await app.inject({ method: "PUT", url: `/v1/variants/${ids.variant}/cost`, headers: as("owner"),
      payload: { unitCostMinor: 9000 } });
    expect(cost.statusCode, cost.body).toBe(200);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("delete from users where email like '%@cf.test'");
    await client.end();
    await pool.end();
    redis?.disconnect();
  });

  it("validating a COD order puts it in the confirmations queue, with its cost recorded", async () => {
    ids.order1 = await validatedCodOrder("01012345678");
    const task = await taskFor(ids.order1);
    expect(task).toBeDefined();
    const { rows } = await client.query<{ c: number }>(
      "select unit_cost_minor as c from order_lines where order_id = $1", [ids.order1]);
    expect(rows[0]!.c).toBe(9000); // snapshot taken even though a sales agent placed the order
  });

  it("send records the request; the customer's 'تمام يا فندم' confirms the order", async () => {
    const task = (await taskFor(ids.order1))!;
    const sent = await app.inject({ method: "POST", url: `/v1/confirmations/${task.taskId}/send`, headers: as("sales") });
    expect(sent.json<{ sends: number }>().sends).toBe(1);
    const reply = await app.inject({ method: "POST", url: `/v1/confirmations/${task.taskId}/reply`,
      headers: as("sales"), payload: { text: "تمام يا فندم" } });
    expect(reply.json(), reply.body).toMatchObject({ understood: true, outcome: "confirmed", orderStatus: "confirmed" });
    const again = await app.inject({ method: "POST", url: `/v1/confirmations/${task.taskId}/resolve`,
      headers: as("sales"), payload: { outcome: "cancelled" } });
    expect(again.statusCode).toBe(422); // already answered
  });

  it("'لأ' cancels the order and gives its stock back; gibberish is left for a person", async () => {
    ids.order2 = await validatedCodOrder("01099998888");
    const before = await reserved();
    const task = (await taskFor(ids.order2))!;
    const unclear = await app.inject({ method: "POST", url: `/v1/confirmations/${task.taskId}/reply`,
      headers: as("sales"), payload: { text: "مين معايا؟" } });
    expect(unclear.json()).toMatchObject({ understood: false });
    const no = await app.inject({ method: "POST", url: `/v1/confirmations/${task.taskId}/reply`,
      headers: as("sales"), payload: { text: "لأ" } });
    expect(no.json()).toMatchObject({ outcome: "cancelled", orderStatus: "cancelled" });
    expect(await reserved()).toBe(before - 1);
  });

  it("the confirmations report counts answers by source", async () => {
    const report = await app.inject({ method: "GET", url: "/v1/reports/confirmations", headers: as("owner") });
    expect(report.json()).toMatchObject({
      totals: { tasks: 2, confirmed: 1, cancelled: 1, open: 0 },
      bySource: { customer: 2, agent: 0 },
    });
  });

  it("the dashboard shows what needs you now, oldest first, and the setup checklist", async () => {
    ids.order3 = await validatedCodOrder("01055556666");
    const attention = await app.inject({ method: "GET", url: "/v1/dashboard/attention", headers: as("sales") });
    const body = attention.json<{ toConfirm: { count: number; oldest: { orderId: string }[] }; toShip: { count: number } }>();
    expect(body.toConfirm.count).toBe(1);
    expect(body.toConfirm.oldest[0]!.orderId).toBe(ids.order3);
    expect(body.toShip.count).toBe(1); // order1, confirmed

    const setup = await app.inject({ method: "GET", url: "/v1/dashboard/setup", headers: as("owner") });
    const items = Object.fromEntries(setup.json<{ items: { key: string; done: boolean }[] }>().items.map((i) => [i.key, i.done]));
    expect(items).toMatchObject({ location_added: true, product_active: true, unit_costs: true, team_invited: true,
      first_order: true, store_connected: false, courier_connected: false, business_costs: false });
    const salesSetup = await app.inject({ method: "GET", url: "/v1/dashboard/setup", headers: as("sales") });
    expect(salesSetup.statusCode).toBe(403);
  });

  it("costs and profit are for the owner, never a sales agent", async () => {
    expect((await app.inject({ method: "GET", url: "/v1/finance/money-chain", headers: as("owner") })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/v1/finance/money-chain", headers: as("sales") })).statusCode).toBe(403);
    expect((await app.inject({ method: "GET", url: "/v1/finance/unit-costs", headers: as("sales") })).statusCode).toBe(403);
  });
});
