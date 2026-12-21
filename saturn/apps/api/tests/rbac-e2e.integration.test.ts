import { randomUUID } from "node:crypto";

import Redis from "ioredis";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { argon2Hasher } from "../src/contexts/platform/auth/passwords";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { buildFullApp } from "../src/wiring";

/**
 * Role-based access end to end, on the Operix schema: real login (local
 * password auth), the full app, and RLS applied to every query of each
 * signed-in user. Each role does its own job and is stopped outside it,
 * by the route guard or by the database.
 */
const databaseUrl =
  process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";

const ORG_A = "00000000-0000-4000-8000-00000000e2a1";
const ORG_B = "00000000-0000-4000-8000-00000000e2b1";
const PASSWORD = "correct-horse-battery";

const pool = new OperixPool({ connectionString: databaseUrl });
const client = new Client({ connectionString: databaseUrl });

describe.skipIf(!runDbTests)("RBAC end to end on the Operix schema", () => {
  let app: ReturnType<typeof buildFullApp>;
  let redis: Redis;
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const sku = `E2E-${randomUUID().slice(0, 6)}`;

  const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}` });

  async function member(who: string, org: string, role: string) {
    const id = randomUUID();
    ids[who] = id;
    await client.query(
      "insert into users (id, email, password_hash, full_name) values ($1, $2, $3, $4)",
      [id, `${who}-${id}@e2e.test`, await argon2Hasher.hash(PASSWORD), who],
    );
    await client.query(
      "insert into memberships (organization_id, user_id, role) values ($1, $2, $3)",
      [org, id, role],
    );
    const login = await app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { email: `${who}-${id}@e2e.test`, password: PASSWORD },
    });
    expect(login.statusCode, `${who} login: ${login.body}`).toBe(200);
    tokens[who] = login.json<{ token: string }>().token;
  }

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id in ($1, $2)", [ORG_A, ORG_B]);
    await client.query(
      "insert into organizations (id, slug, name) values ($1, 'e2e-a', 'E2E A'), ($2, 'e2e-b', 'E2E B')",
      [ORG_A, ORG_B],
    );
    redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", {
      maxRetriesPerRequest: 1,
    });
    app = buildFullApp(pool, redis, { logger: false });
    await app.ready();

    await member("owner", ORG_A, "owner");
    await member("sales", ORG_A, "sales_agent");
    await member("warehouse", ORG_A, "warehouse");
    await member("viewer", ORG_A, "viewer");
    await member("ownerB", ORG_B, "owner");
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await client.query("delete from organizations where id in ($1, $2)", [ORG_A, ORG_B]);
    await client.query("delete from users where email like '%@e2e.test'");
    await client.end();
    await pool.end();
    redis?.disconnect();
  });

  it("the owner sets up two locations, a product and stock", async () => {
    for (const [key, type] of [["wh", "warehouse"], ["shop", "shop"]] as const) {
      const res = await app.inject({
        method: "POST",
        url: "/v1/locations",
        headers: as("owner"),
        payload: { type, name: key, code: `${key}-${randomUUID().slice(0, 4)}` },
      });
      expect(res.statusCode, res.body).toBe(201);
      ids[key] = res.json<{ id: string }>().id;
    }
    const product = await app.inject({
      method: "POST",
      url: "/v1/products",
      headers: as("owner"),
      payload: { nameAr: "تيشيرت", nameEn: "T-shirt" },
    });
    expect(product.statusCode, product.body).toBe(201);
    ids.product = product.json<{ id: string }>().id;
    // New products start as drafts; only active products can be sold.
    const activate = await app.inject({
      method: "PATCH",
      url: `/v1/products/${ids.product}`,
      headers: as("owner"),
      payload: { status: "active" },
    });
    expect(activate.statusCode, activate.body).toBe(200);
    const variant = await app.inject({
      method: "POST",
      url: "/v1/variants",
      headers: as("owner"),
      payload: { productId: ids.product, sku, priceMinor: 25000 },
    });
    expect(variant.statusCode, variant.body).toBe(201);
    ids.variant = variant.json<{ id: string }>().id;

    for (const loc of ["wh", "shop"]) {
      const stock = await app.inject({
        method: "POST",
        url: "/v1/inventory/adjustments",
        headers: as("owner"),
        payload: { variantId: ids.variant, locationId: ids[loc], bucket: "on_hand", delta: 10, reason: "FOUND" },
      });
      expect(stock.statusCode, stock.body).toBeLessThan(300);
    }

    // Sales and warehouse staff work at the warehouse only: the owner assigns
    // it on the Team page (PUT /v1/users/:id/locations).
    const team = await app.inject({ method: "GET", url: "/v1/users", headers: as("owner") });
    expect(team.statusCode, team.body).toBe(200);
    const members = team.json<{ members: { id: string; userId: string; allLocations: boolean }[] }>().members;
    expect(members.find((m) => m.userId === ids.owner)?.allLocations).toBe(true);
    for (const who of ["sales", "warehouse"]) {
      const membership = members.find((m) => m.userId === ids[who])!;
      ids[`${who}Membership`] = membership.id;
      const res = await app.inject({
        method: "PUT",
        url: `/v1/users/${membership.id}/locations`,
        headers: as("owner"),
        payload: { locationIds: [ids.wh] },
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json<{ locationIds: string[] }>().locationIds).toEqual([ids.wh]);
    }
  });

  it("warehouse staff adjust stock at their warehouse, not at the shop", async () => {
    const mine = await app.inject({
      method: "POST",
      url: "/v1/inventory/adjustments",
      headers: as("warehouse"),
      payload: { variantId: ids.variant, locationId: ids.wh, bucket: "on_hand", delta: -1, reason: "DAMAGE" },
    });
    expect(mine.statusCode, mine.body).toBeLessThan(300);

    const theirs = await app.inject({
      method: "POST",
      url: "/v1/inventory/adjustments",
      headers: as("warehouse"),
      payload: { variantId: ids.variant, locationId: ids.shop, bucket: "on_hand", delta: -1, reason: "DAMAGE" },
    });
    expect(theirs.statusCode, theirs.body).toBe(403);
  });

  it("staff cannot widen their own locations", async () => {
    const res = await app.inject({
      method: "PUT",
      url: `/v1/users/${ids.warehouseMembership}/locations`,
      headers: as("warehouse"),
      payload: { locationIds: [ids.wh, ids.shop] },
    });
    expect(res.statusCode).toBe(403);
  });

  it("warehouse staff see only their warehouse and cannot change the catalog", async () => {
    const locations = await app.inject({ method: "GET", url: "/v1/locations", headers: as("warehouse") });
    expect(locations.statusCode).toBe(200);
    const body = JSON.stringify(locations.json());
    expect(body).toContain(ids.wh);
    expect(body).not.toContain(ids.shop);

    const product = await app.inject({
      method: "POST",
      url: "/v1/products",
      headers: as("warehouse"),
      payload: { nameAr: "س", nameEn: "X" },
    });
    expect(product.statusCode).toBe(403);
  });

  it("a sales agent places an order and reserves stock at their warehouse only", async () => {
    const order = async () => {
      const res = await app.inject({
        method: "POST",
        url: "/v1/orders",
        headers: { ...as("sales"), "idempotency-key": randomUUID() },
        payload: {
          customer: { phone: "01012345678", fullName: "Mona" },
          address: { line1: "12 Tahrir St", city: "Cairo", governorate: "Cairo" },
          lines: [{ sku, quantity: 1, unitPriceMinor: 25000 }],
          payment: { method: "cod" },
        },
      });
      expect(res.statusCode, res.body).toBe(201);
      return res.json<{ order: { id: string } }>().order.id;
    };

    const first = await order();
    ids.order = first;
    const reserved = await app.inject({
      method: "POST",
      url: `/v1/orders/${first}/validate`,
      headers: as("sales"),
      payload: { locationId: ids.wh },
    });
    expect(reserved.statusCode, reserved.body).toBe(200);
    expect(reserved.json<{ status: string }>().status).toBe("validated");

    const second = await order();
    const elsewhere = await app.inject({
      method: "POST",
      url: `/v1/orders/${second}/validate`,
      headers: as("sales"),
      payload: { locationId: ids.shop },
    });
    // The shop's stock is invisible to this agent under RLS, so nothing can be
    // reserved there: the order is held, and the shop keeps all its stock.
    expect(elsewhere.json<{ status: string }>().status, elsewhere.body).not.toBe("validated");
    const shopReserved = await client.query<{ n: number }>(
      `select coalesce(sum(quantity), 0)::int as n from stock_balances
        where location_id = $1 and bucket = 'reserved'`,
      [ids.shop],
    );
    expect(shopReserved.rows[0]!.n).toBe(0);
  });

  it("a viewer reads but cannot write", async () => {
    const list = await app.inject({ method: "GET", url: "/v1/orders", headers: as("viewer") });
    expect(list.statusCode).toBe(200);
    expect(JSON.stringify(list.json())).toContain(ids.order);
    const write = await app.inject({
      method: "POST",
      url: "/v1/products",
      headers: as("viewer"),
      payload: { nameAr: "س", nameEn: "X" },
    });
    expect(write.statusCode).toBe(403);
  });

  it("another organization's owner sees none of it", async () => {
    const products = await app.inject({ method: "GET", url: "/v1/products", headers: as("ownerB") });
    expect(products.statusCode).toBe(200);
    expect(JSON.stringify(products.json())).not.toContain(ids.product);
    const order = await app.inject({ method: "GET", url: `/v1/orders/${ids.order}`, headers: as("ownerB") });
    expect(order.statusCode).toBe(404);
    const locations = await app.inject({ method: "GET", url: "/v1/locations", headers: as("ownerB") });
    expect(JSON.stringify(locations.json())).not.toContain(ids.wh);
  });

  it("the audit trail names the real people who acted", async () => {
    const audit = await app.inject({ method: "GET", url: "/v1/audit?limit=200", headers: as("owner") });
    expect(audit.statusCode).toBe(200);
    const text = JSON.stringify(audit.json());
    for (const who of ["owner", "sales", "warehouse"]) {
      expect(text, `audit should name ${who}`).toContain(ids[who]!);
    }
    const denied = await app.inject({ method: "GET", url: "/v1/audit", headers: as("warehouse") });
    expect(denied.statusCode).toBe(403);
  });
});
