import { randomUUID } from "node:crypto";

import Redis from "ioredis";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as XLSX from "xlsx";

import { argon2Hasher } from "../src/contexts/platform/auth/passwords";
import { OperixPool } from "../src/infrastructure/supabase/pool";
import { buildFullApp } from "../src/wiring";

/** Quotations and approvals end to end, over HTTP, with real roles. */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const ORG = "00000000-0000-4000-8000-0000000d0e01";
const PASSWORD = "correct-horse-battery";

describe.skipIf(!runDbTests)("quotes and approvals", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  let app: ReturnType<typeof buildFullApp>;
  let redis: Redis;
  const tokens: Record<string, string> = {};
  const ids: Record<string, string> = {};
  const sku = `QT-${randomUUID().slice(0, 6)}`;
  const as = (who: string) => ({ authorization: `Bearer ${tokens[who]}` });

  async function member(who: string, role: string) {
    const id = randomUUID();
    ids[who] = id;
    const email = `${who}-${id}@qt.test`;
    await client.query("insert into users (id, email, password_hash, full_name) values ($1, $2, $3, $4)",
      [id, email, await argon2Hasher.hash(PASSWORD), who]);
    await client.query("insert into memberships (organization_id, user_id, role) values ($1, $2, $3)", [ORG, id, role]);
    tokens[who] = (await app.inject({ method: "POST", url: "/v1/auth/login", payload: { email, password: PASSWORD } }))
      .json<{ token: string }>().token;
  }

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("insert into organizations (id, slug, name) values ($1, 'qt-test', 'QT')", [ORG]);
    redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 1 });
    app = buildFullApp(pool, redis, { logger: false });
    await app.ready();
    await member("owner", "owner");
    await member("manager", "manager");
    await member("sales", "sales_agent");
    const product = await app.inject({ method: "POST", url: "/v1/products", headers: as("owner"), payload: { nameAr: "كرسي", nameEn: "Chair" } });
    const productId = product.json<{ id: string }>().id;
    await app.inject({ method: "PATCH", url: `/v1/products/${productId}`, headers: as("owner"), payload: { status: "active" } });
    const variant = await app.inject({ method: "POST", url: "/v1/variants", headers: as("owner"), payload: { productId, sku, priceMinor: 50_000 } });
    expect(variant.statusCode, variant.body).toBe(201);
    ids.customer = (await client.query<{ id: string }>(
      "insert into customers (organization_id, phone, full_name) values ($1, '+201077788899', 'شركة النيل') returning id", [ORG])).rows[0]!.id;
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await client.query("delete from organizations where id = $1", [ORG]);
    await client.query("delete from users where email like '%@qt.test'");
    await client.end();
    await pool.end();
    redis?.disconnect();
  });

  it("builds a quote from the catalogue price, with the next number", async () => {
    const res = await app.inject({ method: "POST", url: "/v1/quotes", headers: as("sales"),
      payload: { customerId: ids.customer, lines: [{ sku, quantity: 10 }], discountMinor: 100_000 } });
    expect(res.statusCode, res.body).toBe(201);
    const quote = res.json<{ id: string; quoteNumber: string; subtotalMinor: number; totalMinor: number; status: string }>();
    ids.quote = quote.id;
    expect(quote).toMatchObject({ subtotalMinor: 500_000, totalMinor: 400_000, status: "draft" });
    expect(quote.quoteNumber).toMatch(/^Q-\d{4}-0001$/);
  });

  it("a 20% discount needs approval; the requester can't approve it, a manager can", async () => {
    const sent = await app.inject({ method: "POST", url: `/v1/quotes/${ids.quote}/send`, headers: as("sales") });
    expect(sent.json<{ status: string }>().status).toBe("pending_approval");
    const list = await app.inject({ method: "GET", url: "/v1/approvals?status=pending", headers: as("manager") });
    const approval = list.json<{ approvals: { id: string; kind: string; summary: string }[] }>().approvals[0]!;
    expect(approval.kind).toBe("quote.discount");
    ids.approval = approval.id;
    const self = await app.inject({ method: "POST", url: `/v1/approvals/${approval.id}/decide`, headers: as("sales"), payload: { decision: "approved" } });
    expect(self.statusCode).toBe(403);
    const noReason = await app.inject({ method: "POST", url: `/v1/approvals/${approval.id}/decide`, headers: as("manager"), payload: { decision: "rejected" } });
    expect(noReason.statusCode).toBe(422);
    const ok = await app.inject({ method: "POST", url: `/v1/approvals/${approval.id}/decide`, headers: as("manager"), payload: { decision: "approved" } });
    expect(ok.json(), ok.body).toMatchObject({ status: "approved" });
    const quote = await app.inject({ method: "GET", url: `/v1/quotes/${ids.quote}`, headers: as("sales") });
    expect(quote.json<{ status: string }>().status).toBe("approved");
    const again = await app.inject({ method: "POST", url: `/v1/approvals/${approval.id}/decide`, headers: as("owner"), payload: { decision: "rejected", reason: "x" } });
    expect(again.statusCode).toBe(409);
  });

  it("sends the approved quote and exports it as an Arabic Excel offer", async () => {
    const sent = await app.inject({ method: "POST", url: `/v1/quotes/${ids.quote}/send`, headers: as("sales") });
    expect(sent.json<{ status: string }>().status).toBe("sent");
    const xlsx = await app.inject({ method: "GET", url: `/v1/quotes/${ids.quote}/export?lang=ar`, headers: as("sales") });
    expect(xlsx.statusCode).toBe(200);
    const book = XLSX.read(xlsx.rawPayload, { type: "buffer" });
    const rows = XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[book.SheetNames[0]!]!, { header: 1 });
    expect(rows[0]).toEqual(["عرض سعر"]);
    expect(JSON.stringify(rows)).toContain("4000"); // total after discount, in pounds
  });

  it("accepting turns it into one order with the discount spread over the lines", async () => {
    const payload = { address: { line1: "5 Industrial Zone, 6th October", governorate: "Giza" }, payment: "cod" };
    const accepted = await app.inject({ method: "POST", url: `/v1/quotes/${ids.quote}/accept`, headers: as("sales"), payload });
    expect(accepted.json(), accepted.body).toMatchObject({ status: "accepted" });
    const orderId = accepted.json<{ orderId: string }>().orderId;
    const { rows } = await client.query<{ total: number; channel: string; price: number }>(
      `select o.total_minor as total, o.channel, ol.unit_price_minor as price
         from orders o join order_lines ol on ol.order_id = o.id where o.id = $1`, [orderId]);
    expect(rows[0]).toEqual({ total: 400_000, channel: "quote", price: 40_000 });
    const repeat = await app.inject({ method: "POST", url: `/v1/quotes/${ids.quote}/accept`, headers: as("sales"), payload });
    expect(repeat.json<{ orderId: string }>().orderId).toBe(orderId);
  });

  it("a viewer can't decide approvals", async () => {
    await member("viewer", "viewer");
    const res = await app.inject({ method: "POST", url: `/v1/approvals/${ids.approval}/decide`, headers: as("viewer"), payload: { decision: "approved" } });
    expect(res.statusCode).toBe(403);
  });
});
