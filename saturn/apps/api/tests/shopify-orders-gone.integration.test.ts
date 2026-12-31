import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { ShopifyOrderSync } from "../src/contexts/integration/integrations/shopify/order-sync";
import { OperixPool } from "../src/infrastructure/supabase/pool";

const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const T = "00000000-0000-4000-8000-00000000d7a1";

/** Orders deleted in Shopify, against Postgres: a person is asked, nothing is cancelled. */
describe.skipIf(process.env.RUN_DB_TESTS !== "1")("orders no longer in Shopify (DB)", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  let there = new Set<string>();
  let asked: string[][] = [];
  let answer: "ok" | "short" | "down" = "ok";
  const sync = new ShopifyOrderSync(pool, { getAccessToken: async () => "t" } as never, {} as never, {} as never, (async (_: string, init: RequestInit) => {
    const ids = (JSON.parse(String(init.body)) as { variables: { ids: string[] } }).variables.ids;
    asked.push(ids.map((id) => id.split("/").at(-1)!));
    if (answer === "down") return new Response("", { status: 503 });
    const nodes = ids.map((id) => (there.has(id.split("/").at(-1)!) ? { id } : null));
    return new Response(JSON.stringify({ data: { nodes: answer === "short" ? nodes.slice(1) : nodes } }));
  }) as unknown as typeof fetch);
  const clean = async () => { for (const t of ["exceptions", "shopify_order_imports", "orders", "customers", "shopify_connections"]) await client.query(`delete from ${t} where organization_id = $1`, [T]); };
  let customer = "";
  const add = async (id: string, status = "pending", age = "2 days") => {
    const order = randomUUID();
    await client.query("insert into orders (id, organization_id, order_number, customer_id, status, created_at) values ($1, $2, $3, $4, $5, now() - $6::interval)", [order, T, `G-${id}`, customer, status, age]);
    await client.query("insert into shopify_order_imports (organization_id, shopify_order_id, shopify_order_name, status, payload, order_id, seen_in_shop) values ($1, $2, '#' || $2, 'imported', '{}', $3, (select shop_domain from shopify_connections where organization_id = $1))", [T, id, order]);
    return order;
  };
  const problems = async () => (await client.query("select order_id, status, reason_code from exceptions where organization_id = $1 order by created_at", [T])).rows;
  const tomorrow = () => client.query("update shopify_order_imports set presence_checked_at = now() - interval '21 hours' where organization_id = $1", [T]);
  beforeAll(async () => {
    await client.connect();
    await client.query("insert into organizations (id, slug, name) values ($1, 'gone-test', 'G') on conflict do nothing", [T]);
  });
  beforeEach(async () => {
    await clean();
    there = new Set(); asked = []; answer = "ok"; customer = randomUUID();
    await client.query("insert into customers (id, organization_id, phone, full_name) values ($1, $2, '+201012345670', 'C')", [customer, T]);
    await client.query("insert into shopify_connections (organization_id, shop_domain, webhook_secret, active, auth_type, token_scopes) values ($1, 'gone.myshopify.com', '', true, 'client_credentials', 'read_orders')", [T]);
  });
  afterAll(async () => { await clean(); await client.query("delete from organizations where id = $1", [T]); await client.end(); await pool.end(); });

  it("asks a person once, keeps the order, and closes the problem when the order is there after all", async () => {
    const gone = await add("1"); await add("2"); await add("3", "shipped"); await add("4", "cancelled");
    there = new Set(["2"]);
    expect(await sync.checkPresence(T)).toEqual({ asked: 2, opened: 1, closed: 0 });
    expect(await problems()).toEqual([{ order_id: gone, status: "open", reason_code: "SHOPIFY_ORDER_GONE" }]);
    expect((await client.query("select status from orders where id = $1", [gone])).rows[0]).toEqual({ status: "pending" });
    // The same day: not asked again. The next day: no second problem.
    expect((await sync.checkPresence(T)).asked).toBe(0);
    await tomorrow();
    expect((await sync.checkPresence(T)).opened).toBe(0);
    await tomorrow(); there.add("1");
    expect((await sync.checkPresence(T)).closed).toBe(1);
    // Deleted again later: asked again. Closed by a person: never again.
    await tomorrow(); there.delete("1");
    expect((await sync.checkPresence(T)).opened).toBe(1);
    await client.query("update exceptions set status = 'resolved', resolution = 'kept' where organization_id = $1 and status = 'open'", [T]);
    await tomorrow();
    expect((await sync.checkPresence(T)).opened).toBe(0);
  });

  it("does not ask about orders Shopify hides: older than 60 days without the right to them", async () => {
    await add("5", "pending", "70 days"); await add("6");
    there = new Set(["6"]);
    await sync.checkPresence(T);
    expect(asked).toEqual([["6"]]);
    await client.query("update shopify_connections set token_scopes = 'read_orders,read_all_orders' where organization_id = $1", [T]);
    expect((await sync.checkPresence(T)).opened).toBe(1);
  });

  it("marks nothing when the answer says more about the link than about the orders", async () => {
    for (const id of ["1", "2", "3", "4", "5"]) await add(id);
    there = new Set(["1"]);
    answer = "short"; await expect(sync.checkPresence(T)).rejects.toThrow("did not say");
    answer = "down"; await expect(sync.checkPresence(T)).rejects.toThrow();
    // Not ticked off: asked again at the next sync.
    answer = "ok"; await expect(sync.checkPresence(T)).rejects.toThrow("knows only 1 of 5");
    expect(await problems()).toEqual([]);
    // Answered, so the others get their turn today; these again tomorrow.
    expect((await sync.checkPresence(T)).asked).toBe(0);
    await tomorrow(); there = new Set(["1", "2", "3", "4", "5"]);
    expect((await sync.checkPresence(T)).asked).toBe(5);
  });

  it("orders of a store linked before are not called deleted", async () => {
    await add("1"); await add("2");
    await client.query("update shopify_order_imports set seen_in_shop = 'old.myshopify.com' where organization_id = $1 and shopify_order_id = '1'", [T]);
    await client.query("update shopify_order_imports set seen_in_shop = null where organization_id = $1 and shopify_order_id = '2'", [T]);
    expect(await sync.checkPresence(T)).toEqual({ asked: 2, opened: 0, closed: 0 });
    // Seen here once: from then on its absence means something.
    await tomorrow(); there = new Set(["2"]);
    await sync.checkPresence(T);
    await tomorrow(); there = new Set();
    expect((await sync.checkPresence(T)).opened).toBe(1);
  });

  it("the problem stays while the label is made: the last moment to stop the parcel", async () => {
    const id = await add("1"); await add("2"); there = new Set(["2"]);
    await sync.checkPresence(T);
    await client.query("update orders set status = 'label_created' where id = $1", [id]);
    await tomorrow();
    expect(await sync.checkPresence(T)).toMatchObject({ asked: 2, closed: 0 });
    expect(await problems()).toMatchObject([{ status: "open" }]);
  });
});
