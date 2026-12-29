import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { Client } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { PgShipmentStore } from "../src/contexts/fulfillment/shipments/pg-store";
import { BostaClient } from "../src/contexts/integration/integrations/bosta/client";
import { BostaService } from "../src/contexts/integration/integrations/bosta/service";
import { ExceptionService } from "../src/contexts/sales/orders/exception-service";
import { PgExceptionStore } from "../src/contexts/sales/orders/pg-exception-store";
import { OperixPool } from "../src/infrastructure/supabase/pool";

/**
 * One order, one parcel. A real HTTP server plays Bosta, so connections are
 * really cut and answers really late. The services share no lock: only the
 * database may keep them apart, as with two servers or a lost lock.
 * This proves SATURN's side. How the real Bosta behaves is in
 * docs/integrations/BOSTA_CREATE_GUARANTEES.md.
 */
const databaseUrl = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
type Mode = "redirect" | "ok" | "cut-after" | "slow" | "500-after" | "refuse" | "no-tracking" | "html-200";

describe.skipIf(process.env.RUN_DB_TESTS !== "1")("creating Bosta parcels, whatever goes wrong", () => {
  const org = randomUUID();
  const userId = randomUUID();
  const pool = new OperixPool({ connectionString: databaseUrl });
  const db = new Client({ connectionString: databaseUrl });
  let bosta: Server;
  let base = "";
  let mode: Mode = "ok";
  let listDown = false;
  /** What a lookup by number answers instead of the truth. */
  let lookup: [status: number, body: string] | null = null;
  let listed = true;
  /** Whether Bosta's search by reference finds new parcels. */
  let findable = false;
  let references: string[] = [];
  let parcels: { _id: string; trackingNumber: string; businessReference: string; createdAt: string; state: { code: number; value: string } }[] = [];
  let next = 100000;
  let orderId = "";
  let number = "";

  const readBody = (req: IncomingMessage) => new Promise<Record<string, unknown>>((resolve) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => resolve(JSON.parse(raw || "{}")));
  });
  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const make = (ref: string, code = 10) => {
    const p = { _id: `b${next}`, trackingNumber: String(next++), businessReference: ref, createdAt: new Date().toISOString(), state: { code, value: "x" } };
    parcels.unshift(p);
    return p;
  };
  /** A SATURN server: its own service object, client and (missing) locks. */
  const server = (url = base) =>
    new BostaService(
      pool, new PgShipmentStore(pool),
      { transition: (t: string, id: string, status: string) => db.query("update orders set status = $3 where organization_id = $1 and id = $2", [t, id, status]) } as never,
      (key) => new BostaClient(key, url, ((u: string, init: RequestInit) => fetch(u, { ...init, signal: AbortSignal.timeout(400) })) as typeof fetch),
    );
  const create = (s = server(), ids = [orderId]) => s.createDeliveries(org, ids, { type: "user", id: userId }, () => "Cairo");
  const atBosta = (ref = number) => parcels.filter((p) => p.businessReference === ref).length;
  const requests = async () => (await db.query("select status from shipment_requests where order_id = $1 order by created_at", [orderId])).rows.map((r) => r.status);
  const age = (interval: string) => db.query("update shipment_requests set created_at = now() - $2::interval where order_id = $1", [orderId, interval]);
  const open = async () => (await db.query("select reason_code from exceptions where order_id = $1 and status = 'open'", [orderId])).rows.map((r) => r.reason_code);
  const newOrder = async (status = "confirmed") => {
    const [id, customer, address] = [randomUUID(), randomUUID(), randomUUID()];
    const ref = `CS-${id.slice(0, 8)}`;
    await db.query("insert into customers (id, organization_id, phone) values ($1, $2, $3)", [customer, org, `+2010${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`]);
    await db.query("insert into addresses (id, organization_id, customer_id, line1, governorate_code, city) values ($1, $2, $3, '12 Some Street', 'CAI', 'Cairo')", [address, org, customer]);
    await db.query(
      `insert into orders (id, organization_id, order_number, customer_id, address_id, status, currency, subtotal_minor, total_minor)
       values ($1, $2, $3, $4, $5, $6, 'EGP', 10000, 10000)`, [id, org, ref, customer, address, status]);
    return { id, ref };
  };

  beforeAll(async () => {
    await db.connect();
    await db.query("insert into organizations (id, slug, name) values ($1, $2, 'Create safety')", [org, `cs-${org}`]);
    await db.query("insert into users (id, email) values ($1, $2)", [userId, `${userId}@create-safety.test`]);
    bosta = createServer((req, res) => void (async () => {
      const body = await readBody(req);
      if (req.url?.startsWith("/api/v2/deliveries/search")) {
        if (listDown) return req.socket.destroy();
        const ref = body.businessReference;
        const hits = ref === undefined ? (listed ? parcels.slice(0, 50) : []) : findable ? parcels.filter((p) => p.businessReference === ref) : [];
        return send(res, 200, { success: true, data: { deliveries: hits } });
      }
      if (req.method === "POST") {
        references.push(String(body.uniqueBusinessReference));
        if (mode === "refuse") return send(res, 400, { success: false, message: "City Not Found" });
        const p = make(String(body.businessReference));
        if (mode === "cut-after") return req.socket.destroy();
        if (mode === "redirect") { res.writeHead(302, { location: `${base}/gone` }); return res.end(); }
        if (mode === "500-after") return send(res, 500, { message: "oops" });
        if (mode === "no-tracking") return send(res, 200, { success: true, data: {} });
        if (mode === "html-200") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<html>"); }
        if (mode === "slow") await new Promise((r) => setTimeout(r, 900));
        return send(res, 200, { success: true, data: p });
      }
      if (lookup) { res.writeHead(lookup[0], { "content-type": "application/json" }); return res.end(lookup[1]); }
      const p = parcels.find((x) => req.url?.endsWith(x.trackingNumber));
      return p ? send(res, 200, { success: true, data: p }) : send(res, 400, { success: false, message: "Delivery not found." });
    })());
    await new Promise<void>((r) => bosta.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(bosta.address() as AddressInfo).port}`;
    await db.query("insert into bosta_connections (organization_id, api_key, webhook_secret, active) values ($1, 'k', 's', true)", [org]);
  });
  beforeEach(async () => {
    mode = "ok"; listDown = false; lookup = null; listed = true; findable = false; parcels = []; references = [];
    ({ id: orderId, ref: number } = await newOrder());
  });
  afterAll(async () => {
    await db.query("delete from organizations where id = $1", [org]);
    await db.query("delete from users where id = $1", [userId]);
    await db.end();
    await pool.end();
    bosta.close();
  });

  it.each<Mode>(["redirect", "cut-after", "slow", "500-after", "no-tracking", "html-200"])("%s: never sent twice, however long people wait and click", async (bad) => {
    mode = bad;
    listed = false; // and Bosta's list doesn't show the parcel yet
    expect((await create())[0]).toMatchObject({ ok: false });
    expect(await requests()).toEqual(["unknown"]);
    expect(await open()).toEqual(["SHIPMENT_CREATE_UNCLEAR"]);
    mode = "ok";
    for (const waited of ["1 minute", "31 minutes", "3 days", "1 year"]) {
      await age(waited);
      const again = (await create())[0]!;
      expect(again).toMatchObject({ ok: false });
      expect(again.error).toContain(number);
    }
    expect(atBosta()).toBe(1);
    expect((await server().toShip(org, 1, orderId))[0]!.unclearSince).not.toBeNull();
    // Bosta lists it at last: the next click links it instead of sending.
    listed = true;
    expect((await create())[0]).toMatchObject({ ok: true, trackingNumber: parcels[0]!.trackingNumber });
    expect(await requests()).toEqual(["succeeded"]);
    expect(await open()).toEqual([]);
    expect(atBosta()).toBe(1);
  });

  it("twenty clicks at once on several servers without a shared lock make one parcel", async () => {
    listed = false;
    const results = (await Promise.all(Array.from({ length: 20 }, () => create()))).flat();
    expect(atBosta()).toBe(1);
    expect(results.filter((r) => r.ok).length).toBeGreaterThanOrEqual(1);
    expect((await db.query("select count(*)::int n from shipments where order_id = $1", [orderId])).rows[0].n).toBe(1);
  });

  it("the same while the first answer is late", async () => {
    mode = "slow"; listed = false;
    await Promise.all([create(), create(), create()]);
    await create();
    expect(atBosta()).toBe(1);
  });

  it("the database refuses a second open request even without the code's checks", async () => {
    const add = () => db.query("insert into shipment_requests (organization_id, idempotency_key, order_id, status) values ($1, $2, $3, 'pending')", [org, `bosta-create:${orderId}`, orderId]);
    await add();
    await expect(add()).rejects.toThrow("shipment_requests_one_open");
  });

  it("a server that died after sending leaves a request nobody repeats; the sync finds the parcel", async () => {
    // The process stopped between Bosta's work and saving the answer.
    await db.query("insert into shipment_requests (organization_id, idempotency_key, order_id, status) values ($1, $2, $3, 'pending')", [org, `bosta-create:${orderId}`, orderId]);
    make(number); listed = false;
    expect((await create())[0]!.error).toContain("being sent");
    await age("10 minutes");
    expect((await create())[0]!.ok).toBe(false);
    await server().sync(org);
    expect(await open()).toEqual(["SHIPMENT_CREATE_UNCLEAR"]);
    listed = true;
    await server().sync(org);
    expect(await open()).toEqual([]);
    expect(await requests()).toEqual(["succeeded"]);
    expect(atBosta()).toBe(1);
  });

  it("a server that died after saving Bosta's answer: the parcel is recorded, not made again", async () => {
    const p = make(number); listed = false;
    await db.query("insert into shipment_requests (organization_id, idempotency_key, order_id, status, response_body) values ($1, $2, $3, 'succeeded', $4)",
      [org, `bosta-create:${orderId}`, orderId, JSON.stringify({ id: p._id, trackingNumber: p.trackingNumber })]);
    expect((await create())[0]).toMatchObject({ ok: true, trackingNumber: p.trackingNumber });
    expect(atBosta()).toBe(1);
  });

  it("a clear refusal, or no connection at all, may be tried again", async () => {
    mode = "refuse";
    expect((await create())[0]!.error).toContain("City Not Found");
    expect(await requests()).toEqual(["failed"]);
    mode = "ok";
    expect((await create())[0]!.ok).toBe(true);
    const nobody = new BostaClient("k", "http://127.0.0.1:65431");
    await expect(nobody.getDelivery("1")).rejects.toMatchObject({ outcomeUnknown: false });
    const cut = new BostaClient("k", base, (async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }); }) as typeof fetch);
    await expect(cut.getDelivery("1")).rejects.toMatchObject({ outcomeUnknown: true });
  });

  it.each([408, 409, 425, 500, 504, 302])("an answer of %i to a create is not a refusal", async (status) => {
    const c = new BostaClient("k", base, (async () => new Response("{}", { status })) as typeof fetch);
    await expect(c.getDelivery("1")).rejects.toMatchObject({ outcomeUnknown: true });
  });

  it("links a parcel made outside SATURN (Bosta's Shopify app) instead of making another", async () => {
    make(`my-store:${number}`);
    make(number);
    parcels.splice(0, 1);
    expect((await create())[0]).toMatchObject({ ok: true, trackingNumber: parcels[0]!.trackingNumber });
    expect(atBosta()).toBe(0);
    expect(parcels).toHaveLength(1);
  });

  it("finds a lost parcel by its reference, although Bosta's newest list doesn't show it", async () => {
    mode = "cut-after"; listed = false;
    await create();
    findable = true;
    expect(await server().recheckCreate(org, orderId)).toEqual({ trackingNumber: parcels[0]!.trackingNumber, doubtful: false });
    expect(await requests()).toEqual(["succeeded"]);
    expect(atBosta()).toBe(1);
  });

  it("a refusal after an unclear try is not 'no parcel': Bosta may be refusing the repeated reference", async () => {
    mode = "cut-after"; listed = false;
    await create();
    await age("31 minutes");
    await server().allowResend(org, orderId, userId);
    mode = "refuse";
    expect((await create())[0]!.ok).toBe(false);
    expect(await requests()).toEqual(["released", "unknown"]);
    // The same reference both times, so Bosta can recognise it.
    expect(new Set(references)).toEqual(new Set([`SATURN-${orderId}-1`]));
  });

  it("a cancelled order whose parcel still travels, or may exist, stays visible", async () => {
    await create();
    await db.query("update orders set status = 'cancelled' where id = $1", [orderId]);
    await server().sync(org);
    expect(await open()).toEqual(["SHIPMENT_OF_CANCELLED_ORDER"]);
    const lost = await newOrder();
    mode = "cut-after"; listed = false;
    await create(server(), [lost.id]);
    await db.query("update orders set status = 'cancelled' where id = $1", [lost.id]);
    expect((await server().toShip(org)).map((o) => o.orderId)).toContain(lost.id);
    expect((await server().toShip(org)).map((o) => o.orderId)).not.toContain(orderId);
    mode = "ok";
    expect((await create(server(), [lost.id]))[0]!.ok).toBe(false);
  });

  it("sends nothing when Bosta can't be asked first", async () => {
    listDown = true;
    expect((await create())[0]!.error).toContain("Nothing was sent");
    expect(parcels).toHaveLength(0);
    expect(await requests()).toEqual([]);
  });

  it("stops the batch after an unclear answer", async () => {
    const second = await newOrder();
    mode = "cut-after"; listed = false;
    const r = await create(server(), [orderId, second.id]);
    expect(r[1]!.error).toContain("Not sent");
    expect(parcels).toHaveLength(1);
  });

  it("doesn't send an order that was cancelled while the batch was running, or that Shopify shows with a number", async () => {
    await db.query("update orders set status = 'cancelled' where id = $1", [orderId]);
    expect((await create())[0]!.ok).toBe(false);
    const other = await newOrder();
    await db.query("insert into shopify_order_imports (organization_id, shopify_order_id, status, payload, order_id, tracking_number) values ($1, $2, 'imported', '{}', $3, '555000111')", [org, other.id, other.id]);
    expect((await create(server(), [other.id]))[0]!.error).toContain("555000111");
    expect(parcels).toHaveLength(0);
    await server().allowResend(org, other.id, userId);
    expect((await create(server(), [other.id]))[0]!.ok).toBe(true);
  });

  it.each(["paid", "partially_paid", "authorized"])("an order Shopify shows as %s isn't sent with the full cash to collect", async (paid) => {
    await db.query("insert into payments (organization_id, order_id, method, amount_minor, currency, status) values ($1, $2, 'cod', 10000, 'EGP', 'pending')", [org, orderId]);
    await db.query("insert into shopify_order_imports (organization_id, shopify_order_id, status, payload, order_id) values ($1, $2, 'imported', $3, $4)", [org, orderId, JSON.stringify({ financial_status: paid }), orderId]);
    expect((await create())[0]!.error).toContain(paid);
    expect(parcels).toHaveLength(0);
    // Unpaid at Shopify now: the newer status counts.
    await db.query("update shopify_order_imports set financial_status = 'pending' where order_id = $1", [orderId]);
    expect((await create())[0]!.ok).toBe(true);
  });

  describe("a person decides", () => {
    it("not too early, and never over a parcel Bosta shows", async () => {
      mode = "cut-after"; listed = false;
      await create();
      mode = "ok";
      await expect(server().allowResend(org, orderId, userId)).rejects.toMatchObject({ code: "bosta-too-early" });
      await age("31 minutes");
      listed = true;
      await expect(server().allowResend(org, orderId, userId)).rejects.toMatchObject({ code: "bosta-parcel-exists" });
      expect((await create())[0]!.ok).toBe(true);
      expect(atBosta()).toBe(1);
    });

    it("allows exactly one more, and is recorded", async () => {
      mode = "cut-after"; listed = false;
      await create();
      parcels = []; // Bosta really has nothing
      mode = "ok";
      await age("31 minutes");
      await server().allowResend(org, orderId, userId);
      expect(await open()).toEqual([]);
      const row = (await db.query("select decided_by, decided_at from shipment_requests where order_id = $1", [orderId])).rows[0];
      expect(row.decided_by).toBe(userId);
      expect(row.decided_at).not.toBeNull();
      await Promise.all([create(), create(), create()]);
      expect(atBosta()).toBe(1);
    });

    it("can't close the problem without deciding it", async () => {
      mode = "cut-after"; listed = false;
      await create();
      const { id } = (await db.query("select id from exceptions where order_id = $1 and status = 'open'", [orderId])).rows[0];
      const service = new ExceptionService({ store: new PgExceptionStore(pool), clock: { now: () => new Date() } });
      await expect(service.resolve(org, id, "done", { outcome: "other", by: userId })).rejects.toThrow("To ship");
    });
  });

  describe("another parcel of the same order", () => {
    const webhook = (p: { trackingNumber: string; _id: string }, code: number) =>
      server().applyWebhook(org, { trackingNumber: p.trackingNumber, _id: p._id, state: code, businessReference: number, timeStamp: Date.now() });

    it("doesn't answer an unclear request, and its cancellation doesn't allow a second one", async () => {
      const older = make(number);
      older.createdAt = new Date(Date.now() - 86_400_000).toISOString();
      mode = "cut-after"; listed = false;
      await create();
      mode = "ok";
      await webhook(older, 30);
      expect(await requests()).toEqual(["unknown"]);
      await server().sync(org);
      expect(await open()).toContain("SHIPMENT_CREATE_UNCLEAR");
      await db.query("update shipments set status = 'cancelled' where order_id = $1", [orderId]);
      expect((await create())[0]!.ok).toBe(false);
      expect(atBosta()).toBe(2);
    });

    it("a timeout is recorded although another parcel was linked meanwhile", async () => {
      const other = make(number);
      mode = "slow"; listed = false;
      const sending = create();
      await new Promise((r) => setTimeout(r, 200));
      await webhook(other, 30);
      expect((await sending)[0]!.ok).toBe(false);
      expect(await requests()).toEqual(["unknown"]);
    });

    it("a parcel that was only matched and then cancelled reopens the question", async () => {
      mode = "cut-after"; listed = false;
      await create();
      mode = "ok"; listed = true;
      expect((await create())[0]!.ok).toBe(true);
      expect(await requests()).toEqual(["succeeded"]);
      parcels[0]!.state.code = 49;
      await server().sync(org);
      expect((await create())[0]!.error).toContain("another parcel may exist");
      expect(await requests()).toEqual(["unknown"]);
      expect(atBosta()).toBe(1);
      await age("31 minutes");
      await server().allowResend(org, orderId, userId);
      expect((await create())[0]!.ok).toBe(true);
      expect(atBosta()).toBe(2);
    });

    it("an old unclear request whose parcel was linked long ago is settled by the sync or by checking again", async () => {
      for (const how of ["sync", "recheck"] as const) {
        const o = await newOrder();
        const p = make(o.ref);
        await db.query("insert into shipments (organization_id, order_id, sequence, carrier, tracking_number, status) values ($1, $2, 1, 'bosta', $3, 'delivered')", [org, o.id, p.trackingNumber]);
        await db.query("insert into shipment_requests (organization_id, idempotency_key, status, created_at) values ($1, $2, 'unknown', now() - interval '1 minute')", [org, `bosta-create:${o.id}`]);
        // Written without its order, as the old version does: the page shows it all the same.
        expect((await server().toShip(org, 1, o.id))[0]!.unclearSince).not.toBeNull();
        if (how === "sync") await server().sync(org);
        else expect(await server().recheckCreate(org, o.id)).toEqual({ trackingNumber: p.trackingNumber, doubtful: false });
        expect((await db.query("select status from shipment_requests where order_id = $1", [o.id])).rows).toEqual([{ status: "succeeded" }]);
      }
    });

    it("a person can close the question when the linked parcel is an older one, or the order was cancelled", async () => {
      const older = make(number);
      older.createdAt = new Date(Date.now() - 86_400_000).toISOString();
      await db.query("insert into shipments (organization_id, order_id, sequence, carrier, tracking_number, status) values ($1, $2, 1, 'bosta', $3, 'delivered')", [org, orderId, older.trackingNumber]);
      const cancelled = await newOrder("cancelled");
      make(cancelled.ref);
      for (const id of [orderId, cancelled.id]) {
        await db.query("insert into shipment_requests (organization_id, idempotency_key, status, created_at) values ($1, $2, 'unknown', now() - interval '1 hour')", [org, `bosta-create:${id}`]);
        await server().allowResend(org, id, userId);
        expect((await db.query("select status from shipment_requests where order_id = $1", [id])).rows).toEqual([{ status: "released" }]);
        expect((await create(server(), [id]))[0]).not.toMatchObject({ ok: false, error: expect.stringContaining("being sent") });
      }
      expect(references).toEqual([]);
    });
  });

  it("a decision needs a question, and covers only the number that was ruled out", async () => {
    await expect(server().allowResend(org, orderId, userId)).rejects.toMatchObject({ code: "bosta-nothing-to-decide" });
    await db.query("insert into shopify_order_imports (organization_id, shopify_order_id, status, payload, order_id, tracking_number) values ($1, $2, 'imported', '{}', $3, '555000222')", [org, orderId, orderId]);
    await server().allowResend(org, orderId, userId);
    expect((await server().toShip(org, 1, orderId))[0]!.shopifyNumber).toBeNull();
    // Nothing was sent before, so a plain refusal is a refusal.
    mode = "refuse";
    expect((await create())[0]!.error).toContain("City Not Found");
    expect((await requests()).sort()).toEqual(["failed", "released"]);
    // The refusal didn't make the decision void.
    expect((await create())[0]!.error).toContain("City Not Found");
    mode = "ok";
    await db.query("update shopify_order_imports set tracking_number = '555000333' where order_id = $1", [orderId]);
    expect((await server().toShip(org, 1, orderId))[0]!.shopifyNumber).toBe("555000333");
    expect((await create())[0]!.error).toContain("555000333");
    expect(parcels).toHaveLength(0);
  });

  it("a number from Shopify that Bosta knows can't be called 'no parcel'; two unknown ones are ruled out one by one", async () => {
    const other = make("SOMETHING-ELSE", 30);
    listed = false; // neither search finds it, only its own number does
    const shopify = (tn: string) => db.query("insert into shopify_order_imports (organization_id, shopify_order_id, status, payload, order_id, tracking_number) values ($1, $2, 'imported', '{}', $3, $4)", [org, `${orderId}-${tn}`, orderId, tn]);
    await shopify(other.trackingNumber);
    await expect(server().allowResend(org, orderId, userId)).rejects.toMatchObject({ code: "bosta-parcel-doubtful" });
    expect((await create())[0]).toMatchObject({ ok: false });
    expect(await open()).toEqual(["SHIPMENT_MATCH_CONFLICT"]);
    const exceptions = new ExceptionService({ store: new PgExceptionStore(pool), clock: { now: () => new Date() } });
    const id = (await db.query("select id from exceptions where order_id = $1", [orderId])).rows[0].id;
    await exceptions.resolve(org, id, "another shop's", { outcome: "not_this_order", by: userId });
    await shopify("555000902");
    for (const left of [1, 0]) {
      await server().allowResend(org, orderId, userId);
      expect((await server().toShip(org, 1, orderId))[0]!.shopifyNumber !== null).toBe(left === 1);
    }
    await expect(server().allowResend(org, orderId, userId)).rejects.toMatchObject({ code: "bosta-nothing-to-decide" });
    expect((await create())[0]).toMatchObject({ ok: true });
    expect(atBosta()).toBe(1);
  });

  it.each<[number, string]>([[302, ""], [408, "{}"], [409, "{}"], [404, "<html>"], [200, '{"success":false}'], [500, "{}"], [403, "{}"]])(
    "an unclear answer (%s) about Shopify's number never counts as 'no parcel'", async (status, body) => {
      const other = make("SOMETHING-ELSE", 30);
      listed = false;
      await db.query("insert into shopify_order_imports (organization_id, shopify_order_id, status, payload, order_id, tracking_number) values ($1, $2, 'imported', '{}', $3, $4)", [org, orderId, orderId, other.trackingNumber]);
      lookup = [status, body];
      await expect(server().allowResend(org, orderId, userId)).rejects.toThrow();
      lookup = null;
      expect((await create())[0]).toMatchObject({ ok: false });
      expect(references).toEqual([]); // nothing was sent
      // An odd answer leaves a question a person can close; an outage only asks to try again.
      expect(await open()).toEqual(status === 500 || status === 403 ? [] : ["SHIPMENT_MATCH_CONFLICT"]);
    });

  it("another courier's number can be ruled out even while Bosta is down", async () => {
    await db.query("insert into shopify_order_imports (organization_id, shopify_order_id, status, payload, order_id, tracking_number) values ($1, $2, 'imported', '{}', $3, 'ARX-77/1')", [org, orderId, orderId]);
    lookup = [500, "{}"];
    await server().allowResend(org, orderId, userId);
    expect((await server().toShip(org, 1, orderId))[0]!.shopifyNumber).toBeNull();
  });

  it("a linked number that Bosta doesn't know doesn't keep the question open for ever", async () => {
    mode = "cut-after"; listed = false;
    await create();
    await age("31 minutes");
    await db.query("insert into shipments (organization_id, order_id, carrier, tracking_number, status) values ($1, $2, 'bosta', $3, 'in_transit')", [org, orderId, `9${Date.now()}`]);
    expect(await server().recheckCreate(org, orderId)).toMatchObject({ trackingNumber: null });
    await server().allowResend(org, orderId, userId);
    expect(await requests()).toEqual(["released"]);
    expect(atBosta()).toBe(1);
  });

  it("a parcel that may be this order's stops it until someone says it isn't", async () => {
    const { rows } = await db.query("select cu.phone from orders o join customers cu on cu.id = o.customer_id where o.id = $1", [orderId]);
    // Same phone, no reference of ours, another amount.
    parcels.unshift({ ...make("X-1", 30), receiver: { phone: rows[0].phone }, cod: 1 } as never);
    parcels.splice(1, 1);
    const exceptions = new ExceptionService({ store: new PgExceptionStore(pool), clock: { now: () => new Date() } });
    const question = async () => (await db.query("select id from exceptions where order_id = $1 and status = 'open' and reason_code = 'SHIPMENT_MATCH_CONFLICT'", [orderId])).rows;
    expect((await create())[0]).toMatchObject({ ok: false });
    // An answer that doesn't rule it out: still stopped, and asked again.
    await exceptions.resolve(org, (await question())[0].id, "looked", { outcome: "in_transit", by: userId });
    expect((await create())[0]).toMatchObject({ ok: false });
    expect(await question()).toHaveLength(1);
    await exceptions.resolve(org, (await question())[0].id, "someone else's", { outcome: "not_this_order", by: userId });
    expect((await create())[0]).toMatchObject({ ok: true });
    expect(atBosta()).toBe(1);
    expect(await question()).toHaveLength(0);
  });

  it("two parcels on their way for one order raise an alarm", async () => {
    await create();
    make(number, 30);
    parcels[1]!.state.code = 30;
    await server().sync(org);
    expect(await open()).toContain("SHIPMENT_DUPLICATE");
  });

  it("after a parcel is cancelled at Bosta a new one may be made, once", async () => {
    await create();
    parcels[0]!.state.code = 49;
    await server().sync(org);
    await Promise.all([create(), create()]);
    expect(parcels.filter((p) => p.state.code !== 49)).toHaveLength(1);
  });
});
