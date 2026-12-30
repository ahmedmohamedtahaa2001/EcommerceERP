import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { PgAuditWriter } from "../src/contexts/platform/audit/pg";
import { PgUserDirectory } from "../src/contexts/platform/auth/pg-directory";
import { AuthService } from "../src/contexts/platform/auth/service";
import { PgProductStore, PgVariantStore } from "../src/contexts/catalog/catalog/pg-store";
import { ProductSalesService } from "../src/contexts/catalog/catalog/sales";
import { CatalogService } from "../src/contexts/catalog/catalog/service";
import { ShopifyService } from "../src/contexts/integration/integrations/shopify/service";
import type { OrderService } from "../src/contexts/sales/orders/service";
import { PlatformAdminService } from "../src/contexts/platform/platform-admin/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { UserAdminService } from "../src/contexts/platform/users/service";
import { FakeClock, FakeHasher, FakeSessions, SESSION_TTL_SECONDS } from "./fakes";
import { businessCurrencyReader } from "../src/contexts/platform/company/business-currency";

const databaseUrl =
  process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";

const run = randomUUID().slice(0, 8);
const PASSWORD = "a-long-test-password";
const email = (who: string) => `${who}-${run}@saturn.test`;

/**
 * Store CRUD by the platform administrator, team management by an owner
 * and a manager (RLS and the escalation guards decide), and the catalog's
 * delete rules and sales figures, all against a real database.
 */
describe.skipIf(!runDbTests)("stores, team and catalog CRUD (DB)", () => {
  let client: Client;
  let pool: OperixPool;
  let app: ReturnType<typeof buildApp>;
  const adminId = randomUUID();
  let storeId = "";
  let storeName = `CRUD Test ${run}`;

  const fetchImpl = (async (url: string | URL) => {
    if (String(url).includes("/graphql.json")) {
      return new Response(JSON.stringify({ data: { shop: { name: "Store" } } }), { status: 200 });
    }
    return new Response(
      JSON.stringify({ access_token: "at_crud", scope: "read_orders", expires_in: 86399 }),
      { status: 200 },
    );
  }) as typeof fetch;

  async function login(address: string): Promise<string> {
    const r = await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email: address, password: PASSWORD } });
    expect(r.statusCode).toBe(200);
    return r.json<{ token: string }>().token;
  }
  const auth = (token: string) => ({ authorization: `Bearer ${token}` });

  beforeAll(async () => {
    client = new Client({ connectionString: databaseUrl });
    await client.connect();
    pool = new OperixPool({ connectionString: databaseUrl });
    const hasher = new FakeHasher();
    await client.query(
      `insert into users (id, email, full_name, password_hash) values ($1, $2, 'Admin', $3)`,
      [adminId, email("admin"), await hasher.hash(PASSWORD)],
    );
    await client.query(`insert into platform_admins (user_id) values ($1)`, [adminId]);

    const clock = new FakeClock();
    const users = new UserAdminService(pool, hasher, clock);
    const shopify = new ShopifyService(pool, {} as OrderService, fetchImpl);
    app = buildApp({
      logger: false,
      audit: new PgAuditWriter(pool),
      shopify,
      userAdmin: users,
      platformAdmin: new PlatformAdminService({ pool, shopify, users, hasher }),
      catalog: new CatalogService({
        businessCurrency: businessCurrencyReader(pool),
        products: new PgProductStore(pool),
        variants: new PgVariantStore(pool),
        clock: { now: () => new Date() },
      }),
      productSales: new ProductSalesService(pool),
      auth: new AuthService({
        users: new PgUserDirectory(pool),
        passwords: hasher,
        sessions: new FakeSessions(clock),
        limiter: { blockedFor: async () => 0, recordFailure: async () => {}, reset: async () => {} },
        clock,
        sessionTtlSeconds: SESSION_TTL_SECONDS,
      }),
    });

    const admin = await login(email("admin"));
    const created = await app.inject({
      method: "POST",
      url: "/v1/platform/stores",
      headers: auth(admin),
      payload: {
        businessName: storeName,
        owner: { email: email("owner"), fullName: "Owner", password: PASSWORD },
        shopify: {
          shopDomain: `crud-${run}.myshopify.com`,
          clientId: "client-id",
          clientSecret: "client-secret",
        },
      },
    });
    expect(created.statusCode).toBe(201);
    storeId = created.json<{ store: { id: string } }>().store.id;
    for (const [who, role] of [["manager", "manager"], ["finance", "finance"]] as const) {
      const r = await app.inject({
        method: "POST",
        url: `/v1/platform/stores/${storeId}/members`,
        headers: auth(admin),
        payload: { email: email(who), fullName: who, role, password: PASSWORD },
      });
      expect(r.statusCode).toBe(201);
    }
  });

  afterAll(async () => {
    if (storeId) {
      await client.query(
        `delete from users where id in (select user_id from memberships where organization_id = $1)`,
        [storeId],
      );
      await client.query(`delete from organizations where id = $1`, [storeId]);
    }
    await client.query(`delete from platform_audit_log where actor_user_id = $1`, [adminId]);
    await client.query(`delete from users where id = $1`, [adminId]);
    await client.end();
    await pool.end();
    await app.close();
  });

  it("lets a manager manage only the roles they cover", async () => {
    const manager = await login(email("manager"));
    const list = await app.inject({ method: "GET", url: "/v1/users", headers: auth(manager) });
    expect(list.statusCode).toBe(200);
    const body = list.json<{ members: Array<{ id: string; email: string; role: string }>; assignableRoles: { role: string }[] }>();
    expect(body.assignableRoles.map((r) => r.role)).toEqual(
      expect.arrayContaining(["manager", "warehouse", "sales_agent", "support", "viewer"]),
    );
    expect(body.assignableRoles.map((r) => r.role)).not.toContain("owner");
    expect(body.assignableRoles.map((r) => r.role)).not.toContain("finance");
    expect(body.assignableRoles.map((r) => r.role)).not.toContain("warehouse_supervisor");

    const added = await app.inject({
      method: "POST",
      url: "/v1/users",
      headers: auth(manager),
      payload: { email: email("agent"), fullName: "Agent", role: "sales_agent", password: PASSWORD },
    });
    expect(added.statusCode).toBe(201);
    const agentId = added.json<{ id: string }>().id;

    const finance = await app.inject({
      method: "POST",
      url: "/v1/users",
      headers: auth(manager),
      payload: { email: email("finance2"), role: "finance", password: PASSWORD },
    });
    expect(finance.statusCode).toBe(403);

    const renamed = await app.inject({
      method: "PATCH",
      url: `/v1/users/${agentId}`,
      headers: auth(manager),
      payload: { fullName: "Agent Renamed", email: email("agent-new") },
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json()).toMatchObject({ fullName: "Agent Renamed", email: email("agent-new") });

    const byRole = (role: string) => body.members.find((m) => m.role === role)!;
    const removeFinance = await app.inject({
      method: "DELETE",
      url: `/v1/users/${byRole("finance").id}`,
      headers: auth(manager),
    });
    expect(removeFinance.statusCode).toBe(403);
    const removeOwner = await app.inject({
      method: "DELETE",
      url: `/v1/users/${byRole("owner").id}`,
      headers: auth(manager),
    });
    expect(removeOwner.statusCode).toBe(403);
    const removeSelf = await app.inject({
      method: "DELETE",
      url: `/v1/users/${byRole("manager").id}`,
      headers: auth(manager),
    });
    expect(removeSelf.statusCode).toBe(422);

    const removeAgent = await app.inject({
      method: "DELETE",
      url: `/v1/users/${agentId}`,
      headers: auth(manager),
    });
    expect(removeAgent.statusCode).toBe(204);
    const gone = await client.query(`select 1 from users where lower(email) = $1`, [email("agent-new")]);
    expect(gone.rowCount).toBe(0);
  });

  it("lets an owner remove a finance member but never the last owner", async () => {
    const owner = await login(email("owner"));
    const list = await app.inject({ method: "GET", url: "/v1/users", headers: auth(owner) });
    const members = list.json<{ members: Array<{ id: string; role: string }>; assignableRoles: { role: string }[] }>();
    expect(members.assignableRoles.map((r) => r.role)).toContain("owner");
    const finance = members.members.find((m) => m.role === "finance")!;
    const r = await app.inject({ method: "DELETE", url: `/v1/users/${finance.id}`, headers: auth(owner) });
    expect(r.statusCode).toBe(204);
    const self = members.members.find((m) => m.role === "owner")!;
    const s = await app.inject({ method: "DELETE", url: `/v1/users/${self.id}`, headers: auth(owner) });
    expect(s.statusCode).toBe(422);
  });

  it("counts a product's orders, ranks best sellers and protects sold items from deletion", async () => {
    const owner = await login(email("owner"));
    const product = await app.inject({
      method: "POST",
      url: "/v1/products",
      headers: auth(owner),
      payload: { nameEn: "Linen Shirt", nameAr: "قميص", status: "active", category: "Shirts" },
    });
    expect(product.statusCode).toBe(201);
    const productId = product.json<{ id: string }>().id;
    const variant = async (sku: string) => {
      const r = await app.inject({
        method: "POST",
        url: "/v1/variants",
        headers: auth(owner),
        payload: { productId, sku, priceMinor: 50000, compareAtPriceMinor: 65000 },
      });
      expect(r.statusCode).toBe(201);
      return r.json<{ id: string; compareAtPriceMinor: number }>();
    };
    const sold = await variant(`LIN-M-${run}`);
    const spare = await variant(`LIN-L-${run}`);
    expect(sold.compareAtPriceMinor).toBe(65000);

    const customer = randomUUID();
    await client.query(
      `insert into customers (id, organization_id, phone, full_name) values ($1, $2, '+201000000000', 'Mona')`,
      [customer, storeId],
    );
    for (const [status, qty] of [["delivered", 2], ["confirmed", 1], ["cancelled", 5]] as const) {
      const order = randomUUID();
      await client.query(
        `insert into orders (id, organization_id, order_number, customer_id, status, currency)
         values ($1, $2, $3, $4, $5, 'EGP')`,
        [order, storeId, `T-${run}-${status}`, customer, status],
      );
      await client.query(
        `insert into order_lines (organization_id, order_id, variant_id, sku, quantity, unit_price_minor, currency)
         values ($1, $2, $3, $4, $5, 50000, 'EGP')`,
        [storeId, order, sold.id, `LIN-M-${run}`, qty],
      );
    }

    const sales = await app.inject({ method: "GET", url: `/v1/products/${productId}/sales`, headers: auth(owner) });
    expect(sales.statusCode).toBe(200);
    expect(sales.json()).toMatchObject({
      orders: 2,
      units: 3,
      revenueMinor: 150000,
      cancelledOrders: 1,
      returnedOrders: 0,
    });
    const detail = sales.json<{ recentOrders: unknown[]; variants: Array<{ sku: string; units: number }>; daily: unknown[] }>();
    expect(detail.recentOrders).toHaveLength(3);
    expect(detail.variants.map((v) => v.units)).toEqual([3, 0]);
    expect(detail.daily).toHaveLength(31);

    const summary = await app.inject({ method: "GET", url: "/v1/products/sales-summary", headers: auth(owner) });
    expect(summary.json<{ products: Array<{ productId: string; orders: number }> }>().products).toEqual([
      expect.objectContaining({ productId, orders: 2, units: 3 }),
    ]);

    const perf = await app.inject({ method: "GET", url: "/v1/analytics/products?days=7", headers: auth(owner) });
    expect(perf.statusCode).toBe(200);
    expect(perf.json()).toMatchObject({
      totals: { orders: 2, units: 3, revenueMinor: 150000, productsSold: 1 },
      topByUnits: [expect.objectContaining({ productId, units: 3 })],
      byCategory: [{ category: "Shirts", units: 3, revenueMinor: 150000 }],
    });

    const search = await app.inject({
      method: "GET",
      url: `/v1/products?search=${encodeURIComponent(`lin-m-${run}`)}&status=active`,
      headers: auth(owner),
    });
    expect(search.json<{ products: Array<{ id: string }> }>().products.map((p) => p.id)).toEqual([productId]);

    const delSold = await app.inject({ method: "DELETE", url: `/v1/variants/${sold.id}`, headers: auth(owner) });
    expect(delSold.statusCode).toBe(409);
    const delProduct = await app.inject({ method: "DELETE", url: `/v1/products/${productId}`, headers: auth(owner) });
    expect(delProduct.statusCode).toBe(409);
    const delSpare = await app.inject({ method: "DELETE", url: `/v1/variants/${spare.id}`, headers: auth(owner) });
    expect(delSpare.statusCode).toBe(204);

    // A product nobody bought is deleted outright.
    const fresh = await app.inject({
      method: "POST",
      url: "/v1/products",
      headers: auth(owner),
      payload: { nameEn: "Unsold", nameAr: "غير مباع" },
    });
    const freshId = fresh.json<{ id: string }>().id;
    await app.inject({
      method: "POST",
      url: "/v1/variants",
      headers: auth(owner),
      payload: { productId: freshId, sku: `UNSOLD-${run}` },
    });
    const delFresh = await app.inject({ method: "DELETE", url: `/v1/products/${freshId}`, headers: auth(owner) });
    expect(delFresh.statusCode).toBe(204);
  });

  it("lets the administrator rename and then delete the whole business", async () => {
    const admin = await login(email("admin"));
    storeName = `${storeName} Renamed`;
    const renamed = await app.inject({
      method: "PATCH",
      url: `/v1/platform/stores/${storeId}`,
      headers: auth(admin),
      payload: { name: storeName },
    });
    expect(renamed.statusCode).toBe(200);
    expect(renamed.json<{ store: { name: string } }>().store.name).toBe(storeName);

    const list = await app.inject({ method: "GET", url: "/v1/platform/stores", headers: auth(admin) });
    expect(list.json<{ stores: Array<{ id: string; products: number; orders: number }> }>().stores).toContainEqual(
      expect.objectContaining({ id: storeId, products: 1, orders: 3 }),
    );

    const wrong = await app.inject({
      method: "DELETE",
      url: `/v1/platform/stores/${storeId}`,
      headers: auth(admin),
      payload: { confirmName: "nope" },
    });
    expect(wrong.statusCode).toBe(422);

    const deleted = await app.inject({
      method: "DELETE",
      url: `/v1/platform/stores/${storeId}`,
      headers: auth(admin),
      payload: { confirmName: storeName },
    });
    expect(deleted.statusCode).toBe(204);
    expect((await client.query(`select 1 from organizations where id = $1`, [storeId])).rowCount).toBe(0);
    expect((await client.query(`select 1 from orders where organization_id = $1`, [storeId])).rowCount).toBe(0);
    expect(
      (await client.query(`select 1 from users where lower(email) = any($1)`, [[email("owner"), email("manager")]]))
        .rowCount,
    ).toBe(0);
    const log = await client.query<{ details: { name: string } }>(
      `select details from platform_audit_log where business_id = $1 and action = 'platform.store_deleted'`,
      [storeId],
    );
    expect(log.rows[0]?.details.name).toBe(storeName);
    storeId = "";
  });
});
