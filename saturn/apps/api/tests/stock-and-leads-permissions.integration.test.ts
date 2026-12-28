import { randomUUID } from "node:crypto";

import { systemClock } from "@saturn/shared";
import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app";
import { PgTenantPolicyReader } from "../src/contexts/catalog/availability/pg-tenant-policy";
import { LeadService } from "../src/contexts/customers/leads/service";
import { AdjustmentService } from "../src/contexts/inventory/stock/adjustment-service";
import { PgStockStore } from "../src/contexts/inventory/stock/pg-store";
import { StockService } from "../src/contexts/inventory/stock/service";
import { PgAuditWriter } from "../src/contexts/platform/audit/pg";
import { PgUserDirectory } from "../src/contexts/platform/auth/pg-directory";
import { AuthService } from "../src/contexts/platform/auth/service";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { FakeClock, FakeHasher, FakeSessions, SESSION_TTL_SECONDS } from "./fakes";

const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const run = randomUUID().slice(0, 8);
const PASSWORD = "a-long-test-password";
const ROLES = [
  "owner", "manager", "warehouse_supervisor", "warehouse", "sales_agent", "support",
  "finance", "viewer", "production_manager", "production_supervisor", "production_operator",
] as const;
type Who = (typeof ROLES)[number];

/**
 * Production audit 2026-12-28: a removal of 100,000 from a stock of 8 was
 * accepted and sent to Shopify, and only people with settings access could
 * add a lead. Every request here is a real sign-in over HTTP against the
 * real RLS policies and triggers.
 */
describe.skipIf(!runDbTests)("stock removals and adding leads, by role (DB)", () => {
  const org = randomUUID();
  const otherOrg = randomUUID();
  const shopLocation = randomUUID();
  const variant = randomUUID();
  const users = {} as Record<Who, string>;
  const tokens = {} as Record<Who, string>;
  const secondAgent = randomUUID();
  const outsider = randomUUID();
  const client = new Client({ connectionString: databaseUrl });
  const pool = new OperixPool({ connectionString: databaseUrl });
  const store = new PgStockStore(pool);
  const stock = new StockService({ store, transactions: store, clock: systemClock, policy: new PgTenantPolicyReader(pool) });
  const adjustments = new AdjustmentService(stock);
  let app: ReturnType<typeof buildApp>;

  const post = (who: Who | null, url: string, payload: unknown) =>
    app.inject({
      method: "POST",
      url,
      headers: who ? { authorization: `Bearer ${tokens[who]}` } : {},
      payload: payload as object,
    });
  const change = (delta: unknown, extra: object = {}) => ({
    variantId: variant, locationId: shopLocation, bucket: "on_hand", delta, reason: "CORRECTION", ...extra,
  });
  const onHand = async () =>
    (await client.query<{ quantity: number }>(
      "select quantity from stock_balances where variant_id = $1 and location_id = $2 and bucket = 'on_hand'",
      [variant, shopLocation])).rows[0]?.quantity ?? 0;
  const count = async (table: "stock_movements" | "shopify_pending_writes") =>
    (await client.query<{ n: number }>(`select count(*)::int as n from ${table} where organization_id = $1`, [org])).rows[0]!.n;

  beforeAll(async () => {
    await client.connect();
    const hasher = new FakeHasher();
    const hash = await hasher.hash(PASSWORD);
    for (const [id, name] of [[org, "a"], [otherOrg, "b"]]) {
      await client.query("insert into organizations (id, slug, name) values ($1, $2, 'Audit')", [id, `audit-${name}-${run}`]);
    }
    const member = async (id: string, role: string, o = org) => {
      await client.query("insert into users (id, email, full_name, password_hash) values ($1, $2, $3, $4)",
        [id, `${id}@audit-${run}.test`, role, hash]);
      await client.query("insert into memberships (organization_id, user_id, role) values ($1, $2, $3)", [o, id, role]);
    };
    for (const role of ROLES) await member((users[role] = randomUUID()), role);
    await member(secondAgent, "sales_agent");
    await member(outsider, "sales_agent", otherOrg);

    await client.query("insert into locations (id, organization_id, type, name, code) values ($1, $2, 'warehouse', 'Shop', 'SHOPIFY-1')", [shopLocation, org]);
    const product = randomUUID();
    await client.query("insert into products (id, organization_id, kind, name_ar, name_en) values ($1, $2, 'simple', 'منتج', 'P')", [product, org]);
    await client.query("insert into variants (id, organization_id, product_id, sku) values ($1, $2, $3, 'A-1')", [variant, org, product]);
    // Linked to a (fake) store, so the real trigger queues people's edits.
    await client.query(
      `insert into shopify_connections (organization_id, shop_domain, active, auth_type, admin_token, webhook_secret)
       values ($1, $2, true, 'admin_token', 'x', 'x')`, [org, `audit-${run}.myshopify.com`]);

    const clock = new FakeClock();
    app = buildApp({
      logger: false,
      audit: new PgAuditWriter(pool),
      stock,
      adjustments,
      operations: { leads: new LeadService(pool) } as unknown as NonNullable<Parameters<typeof buildApp>[0]>["operations"] & object,
      auth: new AuthService({
        users: new PgUserDirectory(pool),
        passwords: hasher,
        sessions: new FakeSessions(clock),
        limiter: { blockedFor: async () => 0, recordFailure: async () => {}, reset: async () => {} },
        clock,
        sessionTtlSeconds: SESSION_TTL_SECONDS,
      }),
    });
    for (const role of ROLES) {
      const r = await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email: `${users[role]}@audit-${run}.test`, password: PASSWORD } });
      expect(r.statusCode).toBe(200);
      tokens[role] = r.json<{ token: string }>().token;
    }
  });

  afterAll(async () => {
    await app?.close();
    for (const t of ["shopify_pending_writes", "stock_movements", "stock_balances", "variants", "products", "locations"]) {
      await client.query(`delete from ${t} where organization_id = $1`, [org]);
    }
    await client.query("delete from organizations where id = any($1)", [[org, otherOrg]]);
    await client.query("delete from users where email like $1", [`%@audit-${run}.test`]);
    await client.end();
    await pool.end();
  });

  describe("stock", () => {
    beforeEach(async () => {
      await client.query("update organizations set allow_negative_stock = false where id = $1", [org]);
      await client.query("delete from stock_movements where organization_id = $1", [org]);
      await client.query("delete from stock_balances where organization_id = $1", [org]);
      await client.query("delete from shopify_pending_writes where organization_id = $1", [org]);
      await stock.recordMovement({ variantId: variant, locationId: shopLocation, bucket: "on_hand", delta: 8, reason: "RECEIPT" }, org, null);
    });

    it("records normal additions and removals, down to exactly zero, and queues each for Shopify", async () => {
      expect((await post("warehouse_supervisor", "/v1/inventory/adjustments", change(2))).statusCode).toBe(201);
      expect((await post("warehouse_supervisor", "/v1/inventory/adjustments", change(-10, { reason: "LOSS" }))).statusCode).toBe(201);
      expect(await onHand()).toBe(0);
      expect(await count("shopify_pending_writes")).toBe(2);
    });

    it.each(["/v1/inventory/adjustments", "/v1/inventory/movements"])(
      "%s refuses a removal below zero: no movement, no balance change, nothing for Shopify",
      async (url) => {
        const r = await post("warehouse_supervisor", url, change(-100_000));
        expect(r.statusCode).toBe(409);
        expect(r.json()).toMatchObject({ type: expect.stringMatching(/negative-stock$/), detail: expect.stringContaining("Only 8 recorded") });
        expect(await onHand()).toBe(8);
        expect(await count("stock_movements")).toBe(1);
        expect(await count("shopify_pending_writes")).toBe(0);
      },
    );

    it("guards every bucket, not only on-hand", async () => {
      const r = await post("owner", "/v1/inventory/adjustments", change(-1, { bucket: "damaged" }));
      expect(r.statusCode).toBe(409);
    });

    it("a count may leave less than what is reserved, but never less than nothing", async () => {
      await stock.recordMovement({ variantId: variant, locationId: shopLocation, bucket: "reserved", delta: 5, reason: "RESERVATION_CREATED" }, org, null);
      expect((await post("owner", "/v1/inventory/adjustments", change(-6))).statusCode).toBe(201);
      expect((await post("owner", "/v1/inventory/adjustments", change(-3))).statusCode).toBe(409);
      expect(await onHand()).toBe(2);
    });

    it("two removals at the same moment cannot both take the last units", async () => {
      const results = await Promise.all(Array.from({ length: 6 }, () => post("owner", "/v1/inventory/adjustments", change(-3))));
      expect(results.map((r) => r.statusCode).sort()).toEqual([201, 201, 409, 409, 409, 409]);
      expect(await onHand()).toBe(2);
      expect(await count("shopify_pending_writes")).toBe(2);
    });

    it.each([0, 1.5, "5", null, undefined, true, [1], 1e20, -3_000_000_000])("refuses delta %j", async (delta) => {
      expect((await post("owner", "/v1/inventory/adjustments", change(delta))).statusCode).toBe(422);
      expect(await onHand()).toBe(8);
    });

    it("refuses a total larger than can be stored, and malformed ids, reasons and references", async () => {
      expect((await post("owner", "/v1/inventory/adjustments", change(2_147_483_647))).statusCode).toBe(422);
      expect((await post("owner", "/v1/inventory/adjustments", change(1, { variantId: "nope" }))).statusCode).toBe(400);
      expect((await post("owner", "/v1/inventory/adjustments", change(1, { locationId: undefined }))).statusCode).toBe(422);
      expect((await post("owner", "/v1/inventory/movements", change(1, { reason: 5 }))).statusCode).toBe(422);
      expect((await post("owner", "/v1/inventory/movements", change(1, { reference: 5 }))).statusCode).toBe(422);
      expect(await onHand()).toBe(8);
    });

    it("the business's own setting still allows negative stock", async () => {
      await client.query("update organizations set allow_negative_stock = true where id = $1", [org]);
      expect((await post("owner", "/v1/inventory/adjustments", change(-10))).statusCode).toBe(201);
      expect(await onHand()).toBe(-2);
      // Adding stock back is fine even while it is still below zero.
      await client.query("update organizations set allow_negative_stock = false where id = $1", [org]);
      expect((await post("owner", "/v1/inventory/adjustments", change(1))).statusCode).toBe(201);
    });

    it("the Shopify sync still copies an oversold item as it is", async () => {
      await adjustments.adjust(
        { variantId: variant, locationId: shopLocation, bucket: "on_hand", delta: -9, reason: "CORRECTION", reference: "shopify-stock-sync" },
        org, null, { mirror: true });
      expect(await onHand()).toBe(-1);
      expect(await count("shopify_pending_writes")).toBe(0);
    });

    it.each(["sales_agent", "support", "finance", "viewer", "production_operator"] as const)("%s may not change stock", async (who) => {
      expect((await post(who, "/v1/inventory/adjustments", change(1))).statusCode).toBe(403);
      expect(await onHand()).toBe(8);
    });
    it("nobody changes stock without signing in", async () => {
      expect((await post(null, "/v1/inventory/adjustments", change(1))).statusCode).toBe(401);
    });
  });

  describe("leads", () => {
    const settings = async () =>
      (await client.query<{ key: string; value: unknown }>(
        "select key, value from tenant_settings where organization_id = $1 order by key", [org])).rows;
    beforeEach(async () => {
      await client.query("delete from leads where organization_id = $1", [org]);
      await client.query("delete from tenant_settings where organization_id = $1", [org]);
    });

    it.each(["owner", "manager", "sales_agent", "support"] as const)("%s adds a lead and it goes to a sales agent", async (who) => {
      const r = await post(who, "/v1/leads", { channel: "whatsapp", productInterest: "Jeans" });
      expect(r.statusCode).toBe(201);
      expect(r.json()).toMatchObject({ stage: "assigned" });
      expect([users.sales_agent, secondAgent]).toContain(r.json<{ assigneeId: string }>().assigneeId);
    });

    it.each(["warehouse_supervisor", "warehouse", "finance", "viewer", "production_manager", "production_supervisor", "production_operator"] as const)(
      "%s still may not", async (who) => {
        expect((await post(who, "/v1/leads", { channel: "whatsapp" })).statusCode).toBe(403);
        expect(await settings()).toEqual([]);
      });

    it("leads added at the same moment are shared out evenly", async () => {
      const made = await Promise.all(Array.from({ length: 10 }, (_, i) => post(i % 2 ? "support" : "sales_agent", "/v1/leads", { channel: "web" })));
      expect(made.map((r) => r.statusCode)).toEqual(Array(10).fill(201));
      const owners = made.map((r) => r.json<{ assigneeId: string }>().assigneeId);
      expect(owners.filter((o) => o === secondAgent)).toHaveLength(5);
    });

    it("follows the routing rules: off-shift agents are skipped, no agent leaves the lead open", async () => {
      const rule = (value: object) => client.query(
        `insert into tenant_settings (organization_id, key, value) values ($1, 'leads.routing', $2)
         on conflict (organization_id, key) do update set value = excluded.value`, [org, JSON.stringify(value)]);
      await rule({ offShiftUserIds: [secondAgent] });
      for (let i = 0; i < 3; i++) {
        expect((await post("support", "/v1/leads", { channel: "web" })).json()).toMatchObject({ assigneeId: users.sales_agent });
      }
      await rule({ agentRole: "support" });
      expect((await post("sales_agent", "/v1/leads", { channel: "web" })).json()).toMatchObject({ assigneeId: users.support });
      await rule({ offShiftUserIds: [secondAgent, users.sales_agent] });
      expect((await post("sales_agent", "/v1/leads", { channel: "web" })).json()).toMatchObject({ stage: "new", assigneeId: null });
    });

    it("moves only the turn: a sales agent still cannot write settings, or another business's turn", async () => {
      await post("sales_agent", "/v1/leads", { channel: "web" });
      expect((await settings()).map((s) => s.key)).toEqual(["leads.routing.last"]);
      const asAgent = async (sql: string, params: unknown[]) => {
        await client.query("begin");
        try {
          await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: users.sales_agent, role: "authenticated" })]);
          await client.query("set local role ops_app");
          return await client.query(sql, params);
        } finally {
          await client.query("rollback");
        }
      };
      await expect(asAgent("insert into tenant_settings (organization_id, key, value) values ($1, 'x', '1')", [org])).rejects.toMatchObject({ code: "42501" });
      expect((await asAgent("update tenant_settings set value = '1' where organization_id = $1", [org])).rowCount).toBe(0);
      await expect(asAgent("select app_next_lead_agent($1)", [otherOrg])).rejects.toMatchObject({ code: "42501" });
      expect((await asAgent("select app_next_lead_agent($1) as a", [org])).rows[0].a).not.toBeNull();
    });

    it("a lead only goes to an active member of the same business", async () => {
      expect((await post("sales_agent", "/v1/leads", { channel: "web", assigneeId: outsider })).statusCode).toBe(422);
      const lead = (await post("sales_agent", "/v1/leads", { channel: "web", assigneeId: secondAgent })).json<{ id: string; assigneeId: string }>();
      expect(lead.assigneeId).toBe(secondAgent);
      expect((await post("manager", `/v1/leads/${lead.id}/assign`, { assigneeId: outsider })).statusCode).toBe(422);
      expect((await post("manager", `/v1/leads/${lead.id}/assign`, { assigneeId: users.sales_agent })).statusCode).toBe(200);
    });
  });
});
