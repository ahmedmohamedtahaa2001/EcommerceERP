import { randomUUID } from "node:crypto";

import { ROUTE_REGISTRY } from "@saturn/contracts";
import Redis from "ioredis";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { argon2Hasher } from "../src/contexts/platform/auth/passwords";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { buildFullApp } from "../src/wiring";

/**
 * Who can do the sensitive things TODAY, measured through the real app. It
 * describes; it does not approve: several rows are wider than their right's
 * name says (madar-rea/modules/team-roles/saturn-design.md). It exists so that
 * access changes only on purpose: change a row together with the decision.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const ORG = "00000000-0000-4000-8000-0000000acce5";
const ROLES = [
  "owner", "manager", "warehouse_supervisor", "warehouse", "sales_agent", "support", "finance", "viewer",
  "production_manager", "production_supervisor", "production_operator",
];
const SEES_CUSTOMERS = ["owner", "manager", "sales_agent", "support", "finance", "viewer"];
const CANCELS = ["owner", "manager", "sales_agent", "support"];
const LOCAL = "1098765432";
const CART = "1055566677";

const pool = new OperixPool({ connectionString: databaseUrl });
const db = new Client({ connectionString: databaseUrl });

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("who can do what today", () => {
  let app: ReturnType<typeof buildFullApp>;
  let redis: Redis;
  const tokens: Record<string, string> = {};
  const people: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const as = (role: string) => ({ authorization: `Bearer ${tokens[role]}` });

  const owner = async (method: "POST" | "PATCH", url: string, payload: object) => {
    const r = await app.inject({ method, url, headers: { ...as("owner"), "idempotency-key": randomUUID() }, payload });
    expect(r.statusCode, `${url} ${r.body}`).toBeLessThan(300);
    return r.json();
  };
  const newOrder = async (): Promise<string> => (await owner("POST", "/v1/orders", {
    customer: { phone: `0${LOCAL}`, fullName: "Buyer" },
    address: { line1: "12 Tahrir St", city: "Cairo", governorate: "Cairo" },
    lines: [{ sku: ids.sku, quantity: 1, unitPriceMinor: 25000 }],
    payment: { method: "cod" },
  })).order.id;
  const newTask = async (order: string): Promise<string> => (await db.query(
    "insert into cod_tasks (organization_id, order_id, status, due_at) values ($1, $2, 'open', now()) returning id", [ORG, order])).rows[0].id;
  /** Roles for which `ask` is true. */
  const who = async (ask: (role: string) => Promise<boolean>) => {
    const out: string[] = [];
    for (const role of ROLES) if (await ask(role)) out.push(role);
    return out;
  };

  beforeAll(async () => {
    await db.connect();
    await db.query("delete from organizations where id = $1", [ORG]);
    await db.query("insert into organizations (id, slug, name) values ($1, 'access-baseline', 'Access')", [ORG]);
    redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 1 });
    app = buildFullApp(pool, redis, { logger: false });
    await app.ready();
    const hash = await argon2Hasher.hash("correct-horse-battery");
    for (const role of ROLES) {
      const id = (people[role] = randomUUID());
      await db.query("insert into users (id, email, password_hash, full_name) values ($1, $2, $3, $4)", [id, `${id}@access.test`, hash, role]);
      await db.query("insert into memberships (organization_id, user_id, role) values ($1, $2, $3)", [ORG, id, role]);
      const login = await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email: `${id}@access.test`, password: "correct-horse-battery" } });
      tokens[role] = login.json<{ token: string }>().token;
    }
    const location = (await owner("POST", "/v1/locations", { type: "warehouse", name: "wh", code: "ACC" })).id;
    ids.product = (await owner("POST", "/v1/products", { nameAr: "تيشيرت", nameEn: "T" })).id;
    await owner("PATCH", `/v1/products/${ids.product}`, { status: "active" });
    ids.sku = `ACC-${randomUUID().slice(0, 6)}`;
    const variantId = (await owner("POST", "/v1/variants", { productId: ids.product, sku: ids.sku, priceMinor: 25000 })).id;
    await owner("POST", "/v1/inventory/adjustments", { variantId, locationId: location, bucket: "on_hand", delta: 50, reason: "FOUND" });
    for (const role of ROLES) {
      await db.query("insert into user_locations (organization_id, user_id, location_id) values ($1, $2, $3)", [ORG, people[role], location]);
    }
    ids.order = await newOrder();
    ids.customer = (await db.query("select customer_id from orders where id = $1", [ids.order])).rows[0].customer_id;
    ids.task = await newTask(ids.order);
    await db.query(
      `insert into cart_recoveries (organization_id, shopify_checkout_id, customer_name, phone, items, total_amount, currency, recovery_url, abandoned_at)
       values ($1, 'c1', 'Cart', $2, '[]', 100, 'EGP', 'https://shop.test/c1', now())`, [ORG, `+20${CART}`]);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await db.query("delete from organizations where id = $1", [ORG]);
    await db.query("delete from users where id = any($1::uuid[])", [Object.values(people)]);
    await db.end();
    await pool.end();
    redis?.disconnect();
  });

  it("shows a customer's phone on these screens, to these roles", async () => {
    const seen: Record<string, string[]> = {};
    for (const route of ROUTE_REGISTRY) {
      if (route.method !== "get" || /platform|healthz|readyz|webhooks|events|\/auth\/|openapi|docs/.test(route.path)) continue;
      const url = route.path.replace(/[:{]([a-zA-Z]+)\}?/g, () =>
        /confirmations/.test(route.path) ? ids.task! : /customers/.test(route.path) ? ids.customer! : /products/.test(route.path) ? ids.product!
          : /orders/.test(route.path) ? ids.order! : randomUUID());
      for (const role of ROLES) {
        const r = await app.inject({ method: "GET", url, headers: as(role) });
        expect(r.statusCode, `${role} ${url}`).not.toBe(500);
        if (r.body.includes(LOCAL)) (seen[route.path] ??= []).push(role);
        if (r.body.includes(CART)) (seen[`${route.path} (cart)`] ??= []).push(role);
      }
    }
    expect(seen).toEqual({
      "/v1/audit": ["owner", "manager", "finance"],
      // Names and phones in carts are for roles that may read customers.
      "/v1/cart-recovery (cart)": ["owner", "manager", "sales_agent", "support", "finance", "viewer", ],
      ...Object.fromEntries([
        "/v1/customers", "/v1/customers/:id", "/v1/exports/customers.csv", "/v1/exports/orders.csv", "/v1/orders", "/v1/orders/:id", "/v1/orders/board",
      ].map((path) => [path, SEES_CUSTOMERS])),
    });
  }, 60_000);

  it("lets these roles download files", async () => {
    const files: Record<string, string[]> = {};
    for (const name of ["orders", "customers", "products", "inventory"]) {
      files[name] = await who(async (role) => (await app.inject({ method: "GET", url: `/v1/exports/${name}.csv`, headers: as(role) })).statusCode === 200);
    }
    expect(files).toEqual({
      orders: ["owner", "manager", "warehouse_supervisor", "warehouse", "sales_agent", "support", "finance", "viewer", "production_manager"],
      customers: SEES_CUSTOMERS,
      products: ROLES.filter((r) => r !== "finance"),
      inventory: ["owner", "manager", "warehouse_supervisor", "warehouse", "sales_agent", "finance", "viewer", "production_manager", "production_supervisor"],
    });
  });

  it("lets these roles cancel, from the order and from a call", async () => {
    const status = async (order: string) => (await db.query("select status from orders where id = $1", [order])).rows[0].status;
    expect(await who(async (role) => {
      const order = await newOrder();
      await app.inject({ method: "POST", url: `/v1/orders/${order}/transition`, headers: as(role), payload: { to: "cancelled" } });
      return (await status(order)) === "cancelled";
    })).toEqual(CANCELS);
    expect(await who(async (role) => {
      const order = await newOrder();
      const task = await newTask(order);
      await app.inject({ method: "POST", url: `/v1/confirmations/${task}/calls`, headers: as(role), payload: { result: "cancelled", cancelReason: "changed_mind" } });
      return (await status(order)) === "cancelled";
    })).toEqual(CANCELS);
  }, 60_000);

  it("lets these roles touch suppliers' money and settings", async () => {
    const opens = (url: string) => who(async (role) => (await app.inject({ method: "GET", url, headers: as(role) })).statusCode === 200);
    expect(await opens("/v1/finance/suppliers")).toEqual(["owner", "finance"]);
    expect(await opens("/v1/finance/cash")).toEqual(["owner", "finance"]);
    expect(await opens("/v1/connections")).toEqual(["owner"]);
    expect(await opens("/v1/message-templates")).toEqual(["owner"]);
  });
});
