import { randomUUID } from "node:crypto";

import { ROLES } from "@saturn/domain";
import { ROUTE_REGISTRY } from "@saturn/contracts";
import Redis from "ioredis";
import { Client, type PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { argon2Hasher } from "../src/contexts/platform/auth/passwords";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { ApprovalService } from "../src/contexts/automation/approvals/service";
import { orderFacts } from "../src/contexts/integration/integrations/shopify/order-sync";
import { CancellationService, type ShopifyOrderNow } from "../src/contexts/sales/orders/cancellation-service";
import { OrderError } from "../src/contexts/sales/orders/errors";
import { PgOrderStore } from "../src/contexts/sales/orders/pg-store";
import { buildFullApp } from "../src/wiring";

/**
 * The access policy approved on 2026-12-30, through the real app, for the 11
 * roles and the 4 new templates. Today's policy is held by
 * access-baseline.integration.test.ts. Change a row together with the decision.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const ORG = "00000000-0000-4000-8000-0000000acce6";
const LOCAL = "1098765431";
const CART = "1055566678";
const FULL = ["owner", "manager", "sales_agent", "support", "customer_service", "supervisor"];
const TEMPLATES = ["customer_service", "supervisor", "finance_manager", "procurement"];
const inOrder = (roles: string[]) => ROLES.filter((r) => roles.includes(r));

const pool = new OperixPool({ connectionString: databaseUrl });
const db = new Client({ connectionString: databaseUrl });

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("the approved access policy", () => {
  let app: ReturnType<typeof buildFullApp>;
  let redis: Redis;
  const tokens: Record<string, string> = {};
  const people: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const as = (role: string) => ({ authorization: `Bearer ${tokens[role]}` });
  const call = (role: string, method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", url: string, payload?: object) =>
    app.inject({ method, url, headers: { ...as(role), ...(method === "GET" ? {} : { "idempotency-key": randomUUID() }) }, ...(payload ? { payload } : {}) });
  const owner = async (method: "POST" | "PATCH" | "PUT", url: string, payload: object) => {
    const r = await call("owner", method, url, payload);
    expect(r.statusCode, `${url} ${r.body}`).toBeLessThan(300);
    return r.json();
  };
  const newOrder = async (method = "cod"): Promise<string> => (await owner("POST", "/v1/orders", {
    customer: { phone: `0${LOCAL}`, fullName: "Buyer" },
    address: { line1: "12 Tahrir St", city: "Cairo", governorate: "Cairo" },
    lines: [{ sku: ids.sku, quantity: 1, unitPriceMinor: 25000 }],
    payment: { method },
  })).order.id;
  const newTask = async (order: string): Promise<string> => (await db.query(
    "insert into cod_tasks (organization_id, order_id, status, due_at) values ($1, $2, 'needs_agent', now()) returning id", [ORG, order])).rows[0].id;
  const status = async (order: string) => (await db.query("select status from orders where id = $1", [order])).rows[0].status;
  const who = async (ask: (role: string) => Promise<boolean>) => {
    const out: string[] = [];
    for (const role of ROLES) if (await ask(role)) out.push(role);
    return out;
  };
  const member = async (person: string) => (await db.query("select id from memberships where organization_id = $1 and user_id = $2", [ORG, people[person]])).rows[0].id;
  /** The way the Team page does it: look first, then save what was shown. */
  const give = async (by: string, person: string, role: string) => {
    const id = await member(person);
    const seen = await call(by, "GET", `/v1/users/${id}/role-change?role=${role}`);
    expect(seen.statusCode, seen.body).toBe(200);
    const r = await call(by, "PATCH", `/v1/users/${id}`, { role, seen: seen.json().seen });
    expect(r.statusCode, r.body).toBe(200);
    return seen.json();
  };
  const waiting = async (order: string) => (await db.query("select * from order_cancellations where order_id = $1 order by created_at desc", [order])).rows[0];

  beforeAll(async () => {
    await db.connect();
    await db.query("delete from organizations where id = $1", [ORG]);
    await db.query("insert into organizations (id, slug, name) values ($1, 'access-approved', 'Access 2')", [ORG]);
    redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 1 });
    app = buildFullApp(pool, redis, { logger: false });
    await app.ready();
    const hash = await argon2Hasher.hash("correct-horse-battery");
    for (const role of [...ROLES, "manager2"]) {
      const id = (people[role] = randomUUID());
      await db.query("insert into users (id, email, password_hash, full_name) values ($1, $2, $3, $4)", [id, `${id}@access.test`, hash, role]);
      await db.query("insert into memberships (organization_id, user_id, role) values ($1, $2, $3)", [ORG, id, TEMPLATES.includes(role) ? "viewer" : role.replace("2", "")]);
      const login = await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email: `${id}@access.test`, password: "correct-horse-battery" } });
      tokens[role] = login.json<{ token: string }>().token;
    }
    const location = (await owner("POST", "/v1/locations", { type: "warehouse", name: "wh", code: "ACP" })).id;
    ids.product = (await owner("POST", "/v1/products", { nameAr: "تيشيرت", nameEn: "T" })).id;
    await owner("PATCH", `/v1/products/${ids.product}`, { status: "active" });
    ids.sku = `ACP-${randomUUID().slice(0, 6)}`;
    const variantId = (await owner("POST", "/v1/variants", { productId: ids.product, sku: ids.sku, priceMinor: 25000 })).id;
    await owner("POST", "/v1/inventory/adjustments", { variantId, locationId: location, bucket: "on_hand", delta: 50, reason: "FOUND" });
    for (const role of ROLES) {
      await db.query("insert into user_locations (organization_id, user_id, location_id) values ($1, $2, $3) on conflict do nothing", [ORG, people[role], location]);
    }
    ids.order = await newOrder();
    ids.customer = (await db.query("select customer_id from orders where id = $1", [ids.order])).rows[0].customer_id;
    ids.task = await newTask(ids.order);
    ids.supplier = (await db.query("insert into suppliers (organization_id, name) values ($1, 'Textiles') returning id", [ORG])).rows[0].id;
    await db.query(
      `insert into cart_recoveries (organization_id, shopify_checkout_id, customer_name, phone, items, total_amount, currency, recovery_url, abandoned_at)
       values ($1, 'c1', 'Cart', $2, '[]', 100, 'EGP', 'https://shop.test/c1', now())`, [ORG, `+20${CART}`]);
    await db.query("insert into api_keys (organization_id, name, key_hash, key_prefix, scopes, created_by) values ($1, 'n8n', $2, 'x', '[\"orders:read\",\"orders:write\"]', $3)", [ORG, randomUUID(), people.owner]);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await db.query("delete from organizations where id = $1", [ORG]);
    await db.query("delete from users where id = any($1::uuid[])", [Object.values(people)]);
    await db.end();
    await pool.end();
    redis?.disconnect();
  });

  it("is off at first, switched only by the owner, and says beforehand who loses what", async () => {
    expect(await who(async (role) => (await call(role, "GET", "/v1/access-policy")).statusCode === 200)).toEqual(["owner"]);
    expect((await call("manager", "PUT", "/v1/access-policy", { policy: "approved" })).statusCode).toBe(403);
    const before = (await call("owner", "GET", "/v1/access-policy")).json();
    expect(before.policy).toBe("current");
    const roleOf = (name: string) => before.roles.find((r: { role: string }) => r.role === name);
    expect(roleOf("sales_agent")).toMatchObject({ people: 1, current: { cancel: "yes" }, approved: { cancel: "ask", phones: "full" } });
    expect(roleOf("finance")).toMatchObject({ current: { phones: "full" }, approved: { phones: "masked", exportCustomers: "no" } });
    expect(roleOf("viewer").approved.phones).toBe("none");
    expect(roleOf("warehouse")).toMatchObject({ current: { phones: "none" }, approved: { phones: "none", cartPhones: "masked" } });
    expect(before.programsThatCancel).toEqual(["n8n"]);
    const assigned = async () => (await db.query("select user_id, role, active from memberships where organization_id = $1 order by user_id", [ORG])).rows;
    const people1 = await assigned();
    await owner("PUT", "/v1/access-policy", { policy: "approved" });
    expect(await assigned()).toEqual(people1);
    // Only now the new roles can be given, here by the owner's own screen.
    for (const role of TEMPLATES) await give("owner", role, role);
    const scopes = (await db.query("select scopes from api_keys where organization_id = $1", [ORG])).rows[0].scopes;
    expect(scopes).toEqual(expect.arrayContaining(["orders:read", "orders:write", "customers:phones", "orders:request_cancel"]));
    expect(scopes).not.toContain("orders:cancel");
  });

  it("shows phones in full, masked or not at all, on every screen that has them", async () => {
    const full: Record<string, string[]> = {};
    const masked: Record<string, string[]> = {};
    for (const route of ROUTE_REGISTRY) {
      if (route.method !== "get" || /platform|healthz|readyz|webhooks|events|\/auth\/|openapi|docs/.test(route.path)) continue;
      const url = route.path.replace(/[:{]([a-zA-Z]+)\}?/g, () =>
        /confirmations/.test(route.path) ? ids.task! : /customers/.test(route.path) ? ids.customer! : /products/.test(route.path) ? ids.product!
          : /orders/.test(route.path) ? ids.order! : randomUUID());
      for (const role of ROLES) {
        const r = await call(role, "GET", url);
        expect(r.statusCode, `${role} ${url}`).not.toBe(500);
        if (r.body.includes(LOCAL) || r.body.includes(CART)) (full[route.path] ??= []).push(role);
        if (r.body.includes(`•••${LOCAL.slice(-4)}`) || r.body.includes(`•••${CART.slice(-4)}`)) (masked[route.path] ??= []).push(role);
      }
    }
    for (const [path, roles] of Object.entries(full)) expect(roles.filter((r) => !FULL.includes(r)), path).toEqual([]);
    expect(full["/v1/orders"]).toEqual(inOrder(FULL));
    expect(full["/v1/customers"]).toEqual(inOrder(FULL));
    expect(full["/v1/cart-recovery"]).toEqual(inOrder(FULL));
    // The warehouse reads no customers at all in the database, so it sees no phone here, as before.
    expect(masked["/v1/orders"]).toEqual(inOrder(["finance", "finance_manager"]));
    expect(masked["/v1/cart-recovery"]).toEqual(inOrder(["finance", "warehouse", "warehouse_supervisor", "finance_manager"]));
    expect(masked["/v1/customers"]).toEqual(inOrder(["finance", "finance_manager"]));
    for (const roles of Object.values(masked)) expect(roles).not.toContain("viewer");
  }, 60_000);

  it("does not let a search find out a hidden phone", async () => {
    const finds = (role: string, url: string) => call(role, "GET", `${url}${LOCAL.slice(0, 6)}`).then((r) => r.body.includes(ids.order!) || r.body.includes(ids.customer!));
    for (const url of ["/v1/orders?q=", "/v1/customers?q="]) {
      expect(await finds("sales_agent", url), url).toBe(true);
      for (const role of ["finance", "viewer"]) expect(await finds(role, url), `${role} ${url}`).toBe(false);
    }
  });

  it("lets only those with the export right download, and leaves hidden phones out", async () => {
    const downloads = (url: string) => who(async (role) => (await call(role, "GET", url)).statusCode === 200);
    expect(await downloads("/v1/exports/customers.csv")).toEqual(["owner", "manager"]);
    const orders = await downloads("/v1/exports/orders.csv");
    expect(orders).toContain("finance_manager");
    for (const role of ["support", "customer_service", "supervisor", "viewer", "warehouse"]) expect(orders).not.toContain(role);
    expect((await call("owner", "GET", "/v1/exports/orders.csv")).body).toContain("customer_phone");
    for (const role of ["finance", "finance_manager"]) {
      const file = (await call(role, "GET", "/v1/exports/orders.csv")).body;
      expect(file).toContain("order_number");
      expect(file).not.toMatch(/phone|customer_name|Buyer/);
    }
    // Other files with rows of single orders or customers follow the same rights, and are written down.
    const range = "from=2026-12-01&to=2026-12-31";
    expect(await downloads(`/v1/report-library/stuck-orders/export?${range}&format=csv`)).toEqual(orders.filter((r) => r !== "procurement"));
    expect(await downloads(`/v1/report-library/best-customers/export?${range}&format=csv`)).toEqual(["owner", "manager"]);
    expect((await call("finance", "GET", `/v1/report-library/stuck-orders/export?${range}&format=csv&lang=en`)).body).not.toContain("Customer");
    expect(await downloads("/v1/fulfillment/breaches?format=csv")).toEqual(orders);
    expect((await db.query("select count(*)::int as n from audit_log where organization_id = $1 and after->>'resource' = 'report-stuck-orders'", [ORG])).rows[0].n).toBeGreaterThan(2);
    // A courier label shows the whole phone, so it is only for who sends parcels.
    for (const role of ["viewer", "finance", "support"]) expect((await call(role, "POST", "/v1/shipping/bosta/labels", { trackingNumbers: ["123456"] })).statusCode, role).toBe(403);
    // The filters are kept in the audit log, the words searched for are not.
    expect((await call("owner", "GET", "/v1/exports/orders.csv?channel=manual&q=01012345678")).statusCode).toBe(200);
    const kept = (await db.query("select after from audit_log where organization_id = $1 and action = 'export.created' order by created_at desc limit 1", [ORG])).rows[0].after;
    expect(kept.filters).toEqual({ channel: "manual", q: "(search)" });
    expect((await call("owner", "GET", "/v1/exports/orders.csv?statsu=pending")).statusCode).toBe(422);
    const saved = (await db.query("select after from audit_log where organization_id = $1 and action = 'export.created' order by created_at desc limit 1", [ORG])).rows[0];
    expect(saved.after.columns).toContain("order_number");
  });

  it("carries out a customer's refusal, and sends other reasons to an approver", async () => {
    const outcome = async (role: string, cancelReason: string) => {
      const order = await newOrder();
      const r = await call(role, "POST", `/v1/orders/${order}/transition`, { to: "cancelled", cancelReason });
      return r.statusCode === 200 ? { done: "done", waiting_approval: "asks" }[r.json().cancellation.status as string] ?? "?" : "no";
    };
    const table = async (reason: string) => {
      const out: Record<string, string[]> = {};
      for (const role of ROLES) (out[await outcome(role, reason)] ??= []).push(role);
      return out;
    };
    const others = ROLES.filter((r) => !FULL.includes(r));
    expect(await table("changed_mind")).toEqual({ done: inOrder(FULL), no: others });
    expect(await table("out_of_stock")).toEqual({ done: ["owner", "manager"], asks: ["sales_agent", "support", "customer_service", "supervisor"], no: others });
  }, 60_000);

  it("keeps who, when and from where, and closes the call", async () => {
    const order = await newOrder();
    const task = await newTask(order);
    const r = await call("support", "POST", `/v1/confirmations/${task}/calls`, { result: "cancelled", cancelReason: "price", requestId: randomUUID() });
    expect(r.json()).toMatchObject({ orderStatus: "cancelled", cancellation: { status: "done", kind: "refusal", source: "call" } });
    expect(await waiting(order)).toMatchObject({ actor_id: people.support, reason: "price", source: "call" });
    expect((await waiting(order)).source_ref).toBeTruthy();
  });

  it("approves only by another person with the right; a rejection reopens the call", async () => {
    const order = await newOrder();
    const task = await newTask(order);
    await call("sales_agent", "POST", `/v1/confirmations/${task}/calls`, { result: "cancelled", cancelReason: "suspected_fake" });
    expect(await status(order)).toBe("pending");
    const request = (await waiting(order)).approval_id;
    const decide = (role: string, decision: string) => call(role, "POST", `/v1/approvals/${request}/decide`, { decision, reason: "checked" });
    for (const role of ["sales_agent", "support", "customer_service", "finance", "finance_manager"]) expect((await decide(role, "approved")).statusCode, role).toBeGreaterThanOrEqual(400);
    // Nobody sends it out meanwhile.
    expect((await call("sales_agent", "POST", `/v1/orders/${order}/transition`, { to: "cancelled", cancelReason: "duplicate" })).statusCode).toBe(409);
    expect((await decide("manager", "rejected")).statusCode).toBe(200);
    expect((await waiting(order)).status).toBe("rejected");
    expect((await db.query("select status, outcome from cod_tasks where id = $1", [task])).rows[0]).toEqual({ status: "needs_agent", outcome: null });

    await call("sales_agent", "POST", `/v1/orders/${order}/transition`, { to: "cancelled", cancelReason: "unreachable" });
    const second = (await waiting(order)).approval_id;
    const yes = await call("supervisor", "POST", `/v1/approvals/${second}/decide`, { decision: "approved" });
    expect(yes.json()).toMatchObject({ status: "approved", cancellation: { status: "done" } });
    expect(await status(order)).toBe("cancelled");
    // A supervisor's own request waits for someone else, and other kinds of approval are not theirs.
    const own = await newOrder();
    await call("supervisor", "POST", `/v1/orders/${own}/transition`, { to: "cancelled", cancelReason: "out_of_stock" });
    expect((await call("supervisor", "POST", `/v1/approvals/${(await waiting(own)).approval_id}/decide`, { decision: "approved" })).statusCode).toBeGreaterThanOrEqual(400);
    expect(await status(own)).toBe("pending");
    const quote = (await db.query("insert into approval_requests (organization_id, kind, subject_type, subject_id, summary, payload, requested_by) values ($1, 'quote.discount', 'quote', gen_random_uuid(), 'x', '{}', $2) returning id", [ORG, people.sales_agent])).rows[0].id;
    expect((await call("supervisor", "POST", `/v1/approvals/${quote}/decide`, { decision: "approved" })).statusCode).toBe(403);
  });

  it("does not cancel while Bosta may be making a parcel", async () => {
    const order = await newOrder();
    await db.query("insert into shipment_requests (organization_id, idempotency_key, order_id, status, unique_reference) values ($1, $2, $3, 'unknown', $2)", [ORG, randomUUID(), order]);
    expect((await call("owner", "POST", `/v1/orders/${order}/transition`, { to: "cancelled", cancelReason: "price" })).json().cancellation.blockers).toEqual(["parcel_unknown"]);
    // Bosta said yes and the parcel is not saved here yet, or one was found that may be this order's.
    const made = await newOrder();
    await db.query("insert into shipment_requests (organization_id, idempotency_key, order_id, status, unique_reference, response_body) values ($1, $2, $3, 'succeeded', $2, $4)", [ORG, randomUUID(), made, JSON.stringify({ id: "x", trackingNumber: "777001" })]);
    const cancel = async (id: string) => (await call("owner", "POST", `/v1/orders/${id}/transition`, { to: "cancelled", cancelReason: "price" })).json().cancellation;
    expect((await cancel(made)).blockers).toEqual(["parcel_unknown"]);
    await db.query("insert into shipments (organization_id, order_id, carrier, status, tracking_number) values ($1, $2, 'bosta', 'cancelled', '777001')", [ORG, made]);
    expect((await call("owner", "POST", `/v1/cancellations/${(await waiting(made)).id}/retry`)).json().status).toBe("done");
    const conflict = await newOrder();
    await db.query("insert into exceptions (organization_id, order_id, reason_code, status, due_at) values ($1, $2, 'SHIPMENT_MATCH_CONFLICT', 'open', now())", [ORG, conflict]);
    expect((await cancel(conflict)).blockers).toEqual(["parcel_unknown"]);
  });

  it("looks once more in the moment of cancelling", async () => {
    const store = new PgOrderStore(pool);
    const customer = { actor: null, can: () => false };
    const during = async (change: (order: string, id: () => Promise<string>) => Promise<unknown>) => {
      const order = await newOrder();
      const service = new CancellationService({
        pool, approvals: new ApprovalService(pool), shopifyNow: async () => { await change(order, async () => (await waiting(order)).id); return null; },
        lifecycle: { transition: async (tenant, id, to, actor, note, event) => {
          if (!(await store.updateStatus(tenant, id, to as string, actor, note, event))) throw new OrderError("invalid-transition", "moved", 409);
          return { from: "pending", to: "cancelled", releasedReservations: 0, shippedReservations: 0 };
        } },
      });
      const result = await service.ask(ORG, order, customer, { reason: "customer_reply", source: "message", sourceRef: randomUUID() });
      return { status: result.status, blockers: result.blockers, order: await status(order) };
    };
    expect(await during(async () => undefined)).toEqual({ status: "done", blockers: [], order: "cancelled" });
    expect(await during((o) => db.query("insert into shipments (organization_id, order_id, carrier, status, tracking_number) values ($1, $2, 'bosta', 'created', $3) on conflict do nothing", [ORG, o, o.slice(0, 8)])))
      .toEqual({ status: "blocked", blockers: ["parcel"], order: "pending" });
    expect(await during((o) => db.query("update payments set collected_minor = 100 where order_id = $1", [o]))).toEqual({ status: "blocked", blockers: ["paid"], order: "pending" });
    expect(await during(async (_o, id) => db.query("update order_cancellations set status = 'withdrawn', closed_at = now() where id = $1", [await id()])))
      .toEqual({ status: "withdrawn", blockers: [], order: "pending" });
  });

  it("the database itself refuses a cancellation or a bill step that skips a person", async () => {
    const asUser = async (role: string, work: (c: PoolClient) => Promise<unknown>) => {
      const c = await pool.connect();
      try {
        await c.query("begin");
        await c.query("select set_config('role', 'ops_app', true), set_config('request.jwt.claims', $1, true), set_config('app.user_id', $2, true)", [JSON.stringify({ sub: people[role] }), people[role]]);
        return await work(c);
      } finally {
        await c.query("rollback");
        c.release();
      }
    };
    const order = await newOrder();
    const row = (kind: string, state: string) => (c: PoolClient) => c.query(
      "insert into order_cancellations (organization_id, order_id, kind, source, reason, actor_type, actor_id, status) values ($1, $2, $3, 'console', 'out_of_stock', 'user', $4, $5)", [ORG, order, kind, people.supervisor, state]);
    await expect(asUser("supervisor", row("request", "authorized"))).rejects.toThrow(/needs an approval/);
    await expect(asUser("supervisor", row("request", "blocked"))).rejects.toThrow(/starts waiting/);
    await call("sales_agent", "POST", `/v1/orders/${order}/transition`, { to: "cancelled", cancelReason: "out_of_stock" });
    const { id, approval_id } = await waiting(order);
    await expect(asUser("sales_agent", (c) => c.query("update order_cancellations set kind = 'refusal' where id = $1", [id]))).rejects.toThrow(/can't be changed/);
    expect(await asUser("sales_agent", async (c) => (await c.query("update approval_requests set status = 'approved' where id = $1", [approval_id])).rowCount)).toBe(0);
    await expect(asUser("sales_agent", (c) => c.query("insert into approval_requests (organization_id, kind, subject_type, subject_id, summary, payload, requested_by, status) values ($1, 'order.cancel', 'order', $2, 'x', '{}', $3, 'approved')", [ORG, order, people.sales_agent]))).rejects.toThrow(/row-level security/);
    // Taking it back closes the question too, whoever does it.
    expect((await call("support", "POST", `/v1/cancellations/${id}/withdraw`, { reason: "wants it" })).statusCode).toBe(200);
    expect((await db.query("select status from approval_requests where id = $1", [approval_id])).rows[0].status).toBe("cancelled");

    const draft = (await db.query("insert into supplier_bill_drafts (organization_id, supplier_id, document_number, total_minor, body, submitted_by) values ($1, $2, 'DB-1', 100, '{}', $3) returning id", [ORG, ids.supplier, people.procurement])).rows[0].id;
    await expect(asUser("finance", (c) => c.query("update supplier_bill_drafts set status = 'approved' where id = $1", [draft]))).rejects.toThrow(/another approver/);
    await expect(asUser("finance", (c) => c.query("update supplier_bill_drafts set total_minor = 1 where id = $1", [draft]))).rejects.toThrow(/can't be changed/);
    await expect(asUser("finance", (c) => c.query("insert into supplier_entries (organization_id, supplier_id, kind, amount_minor, currency, occurred_on, document_number) values ($1, $2, 'bill', 100, 'EGP', '2026-12-01', 'DB-2')", [ORG, ids.supplier]))).rejects.toThrow(/not allowed/);
    await db.query("delete from supplier_bill_drafts where id = $1", [draft]);
  });

  it("does not cancel a prepaid order until the money is settled", async () => {
    const order = await newOrder("prepaid");
    const r = await call("owner", "POST", `/v1/orders/${order}/transition`, { to: "cancelled", cancelReason: "changed_mind" });
    expect(r.json().cancellation).toMatchObject({ status: "blocked", blockers: ["paid"] });
    const id = r.json().cancellation.id;
    expect((await call("support", "POST", `/v1/cancellations/${id}/payment`, { disposition: "refunded", reference: "R-1" })).statusCode).toBe(403);
    expect((await call("finance", "POST", `/v1/cancellations/${id}/payment`, { disposition: "refunded" })).statusCode).toBe(422);
    expect((await call("finance", "POST", `/v1/cancellations/${id}/payment`, { disposition: "refunded", reference: "R-1" })).json()).toMatchObject({ paymentDisposition: "refunded" });
    expect(await status(order)).toBe("pending");
    expect((await call("support", "POST", `/v1/cancellations/${id}/retry`)).json().status).toBe("done");
    expect(await status(order)).toBe("cancelled");
  });

  it("does not believe an old saved 'pending' about a prepaid order", async () => {
    const order = await newOrder("prepaid");
    await db.query("insert into shopify_order_imports (organization_id, shopify_order_id, status, order_id, payload, financial_status, shopify_status) values ($1, $2, 'imported', $3, '{}', 'pending', 'open')", [ORG, randomUUID(), order]);
    const r = await call("owner", "POST", `/v1/orders/${order}/transition`, { to: "cancelled", cancelReason: "changed_mind" });
    // No store is connected here, so Shopify can't be asked either.
    expect(r.json().cancellation.blockers).toEqual(["shopify_unknown", "paid"]);
  });

  it("does not cancel while a parcel is alive or the order is out, and never through a side door", async () => {
    const order = await newOrder();
    await db.query("insert into shipments (organization_id, order_id, carrier, status, tracking_number) values ($1, $2, 'bosta', 'created', $3)", [ORG, order, randomUUID().slice(0, 8)]);
    expect((await call("owner", "POST", `/v1/orders/${order}/transition`, { to: "cancelled", cancelReason: "price" })).json().cancellation.blockers).toEqual(["parcel"]);
    const id = (await waiting(order)).id;
    expect((await call("support", "POST", `/v1/cancellations/${id}/withdraw`, { reason: "wants it after all" })).json().status).toBe("withdrawn");
    const direct = await newOrder();
    const c = await pool.connect();
    try {
      await c.query("begin");
      await c.query("select set_config('role', 'ops_app', true), set_config('request.jwt.claims', $1, true), set_config('app.user_id', $2, true)", [JSON.stringify({ sub: people.support }), people.support]);
      await expect(c.query("update orders set status = 'cancelled' where id = $1", [direct])).rejects.toThrow(/not authorized/);
    } finally {
      await c.query("rollback");
      c.release();
    }
  });

  it("takes a supplier's bill through four hands, or the owner's written exception", async () => {
    const bill = (n: string, price: number) => ({ supplierId: ids.supplier, documentNumber: n, occurredOn: "2026-12-01", goods: [{ description: "Cloth", quantity: 1, unitCostMinor: price }] });
    expect(await who(async (role) => (await call(role, "POST", "/v1/supplier-bills", bill(`T-${role}`, 100))).statusCode === 201)).toEqual(["owner", "procurement"]);
    const id = (await call("procurement", "POST", "/v1/supplier-bills", bill("B-1", 50_000))).json().id;
    expect((await call("procurement", "POST", "/v1/supplier-bills", bill("b-1", 1))).statusCode).toBe(409);
    expect((await call("finance_manager", "POST", `/v1/finance/suppliers/${ids.supplier}/bills`, bill("B-9", 1))).body).toContain("supplier-bill-steps");
    expect((await call("finance_manager", "POST", `/v1/supplier-bills/${id}/approve`)).statusCode).toBe(409);
    expect((await call("finance", "POST", `/v1/supplier-bills/${id}/review`)).json().status).toBe("reviewed");
    expect((await call("finance", "POST", `/v1/supplier-bills/${id}/approve`)).statusCode).toBe(403);
    expect((await call("finance_manager", "PUT", "/v1/supplier-bills/limit", { limitMinor: 1 })).statusCode).toBe(403);
    expect((await call("owner", "GET", "/v1/supplier-bills")).json().limitMinor).toBeNull();
    await owner("PUT", "/v1/supplier-bills/limit", { limitMinor: 40_000 });
    expect((await call("finance_manager", "POST", `/v1/supplier-bills/${id}/approve`)).statusCode).toBe(403);
    const entries = async () => (await db.query("select count(*)::int as n from supplier_entries where organization_id = $1", [ORG])).rows[0].n;
    expect(await entries()).toBe(0);
    // Without a limit every bill is the owner's.
    await owner("PUT", "/v1/supplier-bills/limit", { limitMinor: null });
    expect((await call("finance_manager", "POST", `/v1/supplier-bills/${id}/approve`)).body).toContain("supplier-no-limit");
    await owner("PUT", "/v1/supplier-bills/limit", { limitMinor: 60_000 });
    const approved = (await call("finance_manager", "POST", `/v1/supplier-bills/${id}/approve`)).json();
    expect(approved.status).toBe("approved");
    expect(await entries()).toBe(1);
    const pay = (role: string, extra = {}) => call(role, "POST", `/v1/finance/suppliers/${ids.supplier}/payments`,
      { amountMinor: 20_000, occurredOn: "2026-12-02", allocations: [{ debitId: approved.entryId, amountMinor: 20_000 }], confirmSame: true, ...extra });
    expect((await pay("finance_manager")).statusCode).toBe(403);
    // Nor past the rule: by naming no bill, or by writing a debt by hand.
    expect((await pay("finance_manager", { allocations: [] })).body).toContain("supplier-same-person");
    const byHand = { kind: "adjustment", amountMinor: 5_000, occurredOn: "2026-12-02", note: "we owe them" };
    expect((await call("finance", "POST", `/v1/finance/suppliers/${ids.supplier}/corrections`, byHand)).body).toContain("supplier-owner-adds");
    // A repeated approval answers the same and is written down once.
    expect((await call("finance_manager", "POST", `/v1/supplier-bills/${id}/approve`)).statusCode).toBe(200);
    expect((await db.query("select count(*)::int as n from audit_log where organization_id = $1 and action = 'supplier_bill.approved' and object_id = $2", [ORG, id])).rows[0].n).toBe(1);
    expect((await pay("finance")).statusCode).toBe(201);
    // Paying first and approving afterwards is the same thing.
    const other = (await db.query("insert into suppliers (organization_id, name) values ($1, 'Buttons') returning id", [ORG])).rows[0].id;
    const early = (await call("procurement", "POST", "/v1/supplier-bills", { ...bill("C-1", 700), supplierId: other })).json().id;
    await call("finance", "POST", `/v1/supplier-bills/${early}/review`);
    const ahead = await call("finance_manager", "POST", `/v1/finance/suppliers/${other}/payments`, { amountMinor: 700, occurredOn: "2026-12-02" });
    expect(ahead.statusCode, ahead.body).toBe(201);
    expect((await call("finance_manager", "POST", `/v1/supplier-bills/${early}/approve`)).body).toContain("supplier-same-person");
    const own = (await owner("POST", "/v1/supplier-bills", bill("B-2", 900))).id;
    expect((await call("owner", "POST", `/v1/supplier-bills/${own}/review`)).statusCode).toBe(409);
    await owner("POST", `/v1/supplier-bills/${own}/review`, { overrideReason: "I work alone today" });
    const mine = await owner("POST", `/v1/supplier-bills/${own}/approve`, { overrideReason: "I work alone today" });
    expect(mine).toMatchObject({ status: "approved", overrideReason: "I work alone today" });
  });

  it("does not cancel blind when Shopify does not answer, or against what it says", async () => {
    const service = (now: () => Promise<ShopifyOrderNow | null>) => new CancellationService({
      pool, approvals: new ApprovalService(pool), shopifyNow: now,
      lifecycle: { transition: () => Promise.reject(new Error("must not be reached")) },
    });
    const customer = { actor: null, can: () => false };
    const ask = async (now: () => Promise<ShopifyOrderNow | null>) =>
      (await service(now).ask(ORG, await newOrder(), customer, { reason: "customer_reply", source: "message", sourceRef: randomUUID() }));
    expect(await ask(() => Promise.reject(new Error("down")))).toMatchObject({ status: "blocked", kind: "refusal", source: "message", blockers: ["shopify_unknown"] });
    expect((await ask(() => Promise.resolve({ cancelled: false, fulfilled: true, paid: true, settled: false }))).blockers).toEqual(["shopify_fulfilled", "paid"]);
    // A store that was disconnected can't be asked, so its order is not cancelled.
    const order = await newOrder();
    await db.query("insert into shopify_order_imports (organization_id, shopify_order_id, status, order_id, payload, financial_status, shopify_status) values ($1, $2, 'imported', $3, '{}', 'pending', 'open')", [ORG, randomUUID(), order]);
    expect((await call("owner", "POST", `/v1/orders/${order}/transition`, { to: "cancelled", cancelReason: "price" })).json().cancellation.blockers).toEqual(["shopify_unknown"]);
  });

  it("reads Shopify's words, and takes an unknown one for no answer", () => {
    const base = { cancelledAt: null, displayFulfillmentStatus: "UNFULFILLED", displayFinancialStatus: "PENDING", fulfillments: [] };
    expect(orderFacts(base)).toEqual({ cancelled: false, fulfilled: false, paid: false, settled: false });
    expect(orderFacts({ ...base, displayFinancialStatus: "PAID", displayFulfillmentStatus: "IN_PROGRESS" })).toMatchObject({ paid: true, fulfilled: true });
    expect(orderFacts({ ...base, displayFinancialStatus: "VOIDED" })).toMatchObject({ paid: false, settled: true });
    for (const word of [null, "SOMETHING_NEW"]) expect(() => orderFacts({ ...base, displayFinancialStatus: word })).toThrow(/not known/);
  });

  it("lets only the owner make roles, with exact rights, and give them after looking", async () => {
    const role = { nameAr: "متابعة التحصيل", nameEn: "COD desk", rights: ["orders:read", "customers:read", "customers:read_phone_masked"] };
    expect(await who(async (r) => (await call(r, "GET", "/v1/roles")).statusCode === 200)).toEqual(["owner"]);
    for (const r of ["manager", "finance_manager"]) expect((await call(r, "POST", "/v1/roles", role)).statusCode, r).toBe(403);
    const bad = async (change: object) => (await call("owner", "POST", "/v1/roles", { ...role, ...change })).body;
    for (const right of ["roles:manage", "settings:manage", "orders:cancel", "supplier_bills:override"]) expect(await bad({ rights: ["orders:read", right] }), right).toContain("role-right-reserved");
    expect(await bad({ rights: ["orders:export"] })).toContain("role-rights-missing");
    expect(await bad({ rights: [] })).toContain("role-rights");
    const made = await owner("POST", "/v1/roles", role);
    expect(made).toMatchObject({ system: false, active: true, version: 1, people: [], key: expect.stringMatching(/^custom_[0-9a-f]{12}$/) });
    expect(await bad({ nameEn: "cod DESK", nameAr: "حاجة تانية" })).toContain("role-name-taken");

    // Given by the owner only, and only as it was shown.
    const id = await member("viewer");
    expect((await call("manager", "GET", "/v1/users")).json().assignableRoles.map((r: { role: string }) => r.role)).not.toContain(made.key);
    expect((await call("manager", "PATCH", `/v1/users/${id}`, { role: made.key })).body).toContain("role-owner-gives");
    expect((await call("owner", "PATCH", `/v1/users/${id}`, { role: made.key })).body).toContain("role-look-first");
    const seen = (await call("owner", "GET", `/v1/users/${id}/role-change?role=${made.key}`)).json();
    const change = (version: number, body: object) => call("owner", "PATCH", `/v1/roles/${made.id}`, { version, ...body });
    const wider = [...role.rights, "orders:export"];
    expect((await change(1, { rights: wider })).body).toContain("role-adds-rights");
    expect((await change(1, { rights: wider, addedRights: ["orders:export"] })).json()).toMatchObject({ version: 2, rights: [...wider].sort() });
    expect((await change(1, { nameEn: "Old copy" })).body).toContain("role-changed");
    expect((await call("owner", "PATCH", `/v1/users/${id}`, { role: made.key, seen: seen.seen })).body).toContain("role-look-first");
    const given = await give("owner", "viewer", made.key);
    expect(given.added).toEqual(["customers:read_phone_masked", "orders:export"]);
    expect(given.removed).toContain("reports:read");

    // It works through the real routes: exactly these rights, at once after a change.
    const orders = await call("viewer", "GET", "/v1/orders");
    expect(orders.body).toContain(`•••${LOCAL.slice(-4)}`);
    expect(orders.body).not.toContain(LOCAL);
    expect((await call("viewer", "GET", "/v1/exports/orders.csv")).statusCode).toBe(200);
    for (const url of ["/v1/reports/daily", "/v1/users", "/v1/roles", "/v1/inventory/balances"]) expect((await call("viewer", "GET", url)).statusCode, url).toBe(403);
    expect((await change(2, { rights: role.rights })).statusCode).toBe(200);
    expect((await call("viewer", "GET", "/v1/exports/orders.csv")).statusCode).toBe(403);
    expect((await call("owner", "GET", "/v1/users")).json().members.find((m: { id: string }) => m.id === id)).toMatchObject({ role: made.key, roleNameEn: "COD desk", roleSystem: false });

    // Not switched off or deleted under people; also not in the database itself.
    expect((await change(3, { active: false })).body).toContain("role-in-use");
    expect((await call("owner", "DELETE", `/v1/roles/${made.id}`)).body).toContain("role-in-use");
    await give("owner", "viewer", "viewer");
    expect((await change(3, { active: false })).statusCode).toBe(200);
    expect((await call("owner", "GET", `/v1/users/${id}/role-change?role=${made.key}`)).body).toContain("role-switched-off");
    await expect(db.query("update memberships set role = $1 where id = $2", [made.key, id])).rejects.toThrow(/role_switched_off/);
    expect((await call("owner", "DELETE", `/v1/roles/${made.id}`)).statusCode).toBe(204);

    const manager = (await call("owner", "GET", "/v1/roles")).json().roles.find((r: { key: string }) => r.key === "manager");
    expect((await call("owner", "PATCH", `/v1/roles/${manager.id}`, { version: manager.version, nameEn: "Boss" })).body).toContain("role-system");
    expect((await call("owner", "DELETE", `/v1/roles/${manager.id}`)).body).toContain("role-system");
    const log = (await db.query("select action, before, after from audit_log where organization_id = $1 and object_id = $2 order by created_at", [ORG, made.id])).rows;
    expect(log.map((r) => r.action)).toEqual(["role.created", "role.updated", "role.updated", "role.deactivated", "role.deleted"]);
    expect(log[1].after).toMatchObject({ added: ["orders:export"], removed: [] });
    expect(log[2].after).toMatchObject({ added: [], removed: ["orders:export"], people: 1 });
  });

  it("hides the new rights and roles in the console until the switch", async () => {
    expect((await call("owner", "GET", "/v1/auth/me")).json().user).toMatchObject({ accessPolicy: "approved", permissions: expect.arrayContaining(["supplier_bills:override"]) });
    expect((await call("owner", "GET", "/v1/users")).json().assignableRoles).toContainEqual(expect.objectContaining({ role: "supervisor", system: true }));
    expect((await call("manager", "GET", "/v1/users")).json().assignableRoles.map((r: { role: string }) => r.role)).not.toContain("finance_manager");
  });

  it("goes back to today's access as it was", async () => {
    // Under today's rules the new roles would reach further than they say, so nobody may hold one.
    expect((await call("owner", "PUT", "/v1/access-policy", { policy: "current" })).body).toContain("people-on-new-roles");
    for (const role of TEMPLATES) await give("owner", role, "viewer");
    await owner("PUT", "/v1/access-policy", { policy: "current" });
    const early = await owner("POST", "/v1/roles", { nameEn: "Prepared", rights: ["orders:read"] });
    expect((await call("owner", "PATCH", `/v1/users/${await member("viewer")}`, { role: early.key })).body).toContain("role-needs-switch");
    const order = await newOrder();
    expect((await call("sales_agent", "POST", `/v1/orders/${order}/transition`, { to: "cancelled" })).json().to).toBe("cancelled");
    expect((await call("finance", "GET", "/v1/orders")).body).toContain(LOCAL);
    expect((await call("owner", "GET", "/v1/auth/me")).json().user.permissions).not.toContain("supplier_bills:override");
    expect((await call("owner", "GET", "/v1/users")).json().assignableRoles.map((r: { role: string }) => r.role)).not.toContain("supervisor");
  });
});
