import { OperixPool } from "../src/infrastructure/supabase/pool";
import { randomUUID } from "node:crypto";

import { systemClock } from "@saturn/shared";
import Redis from "ioredis";
import { Client} from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { PgProductStore, PgVariantStore } from "../src/contexts/catalog/catalog/pg-store";
import {
  BostaApiError,
  BostaClient,
  type BostaDelivery,
} from "../src/contexts/integration/integrations/bosta/client";
import {
  BostaInvalidTrackingError,
  BostaOrderCancelledError,
  BostaService,
  BostaSettingsError,
  BostaTrackingTakenError,
} from "../src/contexts/integration/integrations/bosta/service";
import {
  BOSTA_STATES,
  orderTargetFor,
  pathTo,
} from "../src/contexts/integration/integrations/bosta/status";
import { PgExceptionStore } from "../src/contexts/sales/orders/pg-exception-store";
import { FinanceService } from "../src/contexts/finance/finance/service";
import { PgOrderStore } from "../src/contexts/sales/orders/pg-store";
import { OrderLifecycleService } from "../src/contexts/sales/orders/lifecycle-service";
import { OrderService } from "../src/contexts/sales/orders/service";
import { OrderValidationService } from "../src/contexts/sales/orders/validation-service";
import { PgShipmentStore } from "../src/contexts/fulfillment/shipments/pg-store";
import {
  PgReservationBalanceReader,
  PgReservationStore,
} from "../src/contexts/inventory/stock/pg-reservation-store";
import { PgStockStore } from "../src/contexts/inventory/stock/pg-store";
import { RedisLock } from "../src/contexts/inventory/stock/redis-lock";
import { ReservationService } from "../src/contexts/inventory/stock/reservation-service";
import { StockService } from "../src/contexts/inventory/stock/service";
import { businessCurrencyReader } from "../src/contexts/platform/company/business-currency";

describe("Bosta status mapping", () => {
  it("maps Bosta's real state codes", () => {
    expect(BOSTA_STATES[10]).toBe("label_created");
    expect(BOSTA_STATES[21]).toBe("carrier_accepted");
    expect(BOSTA_STATES[41]).toBe("out_for_delivery");
    expect(BOSTA_STATES[45]).toBe("delivered");
    expect(BOSTA_STATES[46]).toBe("returned_to_sender");
    expect(BOSTA_STATES[104]).toBeUndefined();
    expect(orderTargetFor("in_transit")).toBe("shipped");
    expect(orderTargetFor("delivery_exception")).toBeNull();
  });

  it("walks an order through its normal steps, never skipping validation", () => {
    expect(pathTo("validated", "shipped")).toEqual([
      "confirmed",
      "allocated",
      "label_created",
      "shipped",
    ]);
    expect(pathTo("shipped", "delivered")).toEqual([
      "out_for_delivery",
      "delivered",
    ]);
    expect(pathTo("delivered", "delivered")).toEqual([]);
    expect(pathTo("pending", "shipped")).toEqual([]);
    expect(pathTo("cancelled", "delivered")).toEqual([]);
    expect(pathTo("delivered", "shipped")).toEqual([]);
  });
});

describe("Bosta client", () => {
  function fakeFetch(status: number, body: unknown) {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const impl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(body), { status });
    }) as unknown as typeof fetch;
    return { impl, calls };
  }

  it("waits out Bosta's rate limit (429) and tries again", async () => {
    let calls = 0;
    const impl = (async () => {
      calls += 1;
      return calls === 1
        ? new Response(JSON.stringify({ message: "Too many requests" }), { status: 429, headers: { "retry-after": "1" } })
        : new Response(JSON.stringify({ success: true, data: { _id: "a", trackingNumber: 1, state: { code: 45, value: "Delivered" } } }), { status: 200 });
    }) as unknown as typeof fetch;
    const delivery = await new BostaClient("KEY", "https://bosta.test", impl).getDelivery("1");
    expect(calls).toBe(2);
    expect(delivery.stateCode).toBe(45);
  });

  it("sends the key as-is and reads Bosta's delivery shape", async () => {
    const { impl, calls } = fakeFetch(200, {
      success: true,
      data: {
        _id: "abc",
        trackingNumber: 5141234567,
        state: { code: 45, value: "Delivered" },
        businessReference: "store:#1001",
        updatedAt: "2026-11-13T10:00:00Z",
        timeline: [
          { code: 10, value: "new", date: "2026-11-12T10:00:00Z", done: true },
        ],
      },
    });
    const delivery = await new BostaClient(
      "KEY",
      "https://bosta.test",
      impl,
    ).getDelivery("5141234567");
    expect(calls[0]!.url).toBe(
      "https://bosta.test/api/v2/deliveries/business/5141234567",
    );
    expect(
      (calls[0]!.init.headers as Record<string, string>).Authorization,
    ).toBe("KEY");
    expect(delivery).toMatchObject({
      trackingNumber: "5141234567",
      stateCode: 45,
      businessReference: "store:#1001",
    });
  });

  it("knows a refusal of one number from Bosta not answering", async () => {
    const ask = (status: number, body: unknown) => new BostaClient("KEY", "https://bosta.test", fakeFetch(status, body).impl).getDelivery("1");
    await expect(ask(400, { message: "Delivery not found." })).rejects.toMatchObject({ code: "bosta-not-found", refused: true });
    await expect(ask(404, { message: "Invalid tracking number" })).rejects.toMatchObject({ refused: true });
    await expect(ask(500, { message: "oops" })).rejects.toMatchObject({ refused: false });
    await expect(ask(401, {})).rejects.toMatchObject({ code: "bosta-unauthorized", refused: false });
  });

  it("explains a rejected key and an unknown tracking number", async () => {
    const unauthorized = fakeFetch(401, {
      success: false,
      message: "Invalid authorization token or API key.",
    });
    await expect(
      new BostaClient(
        "bad",
        "https://bosta.test",
        unauthorized.impl,
      ).getDelivery("1"),
    ).rejects.toMatchObject({ code: "bosta-unauthorized" });
    const missing = fakeFetch(400, {
      success: false,
      message: "Delivery not found.",
      errorCode: 1066,
    });
    await expect(
      new BostaClient("k", "https://bosta.test", missing.impl).getDelivery("1"),
    ).rejects.toBeInstanceOf(BostaApiError);
  });
});

const databaseUrl =
  process.env.DATABASE_URL ??
  "postgres://saturn:saturn@localhost:5432/saturn";
const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const tenantId = "00000000-0000-4000-8000-00000000c601";
const otherTenantId = "00000000-0000-4000-8000-00000000c602";

describe.skipIf(!runDbTests)("Bosta tracking against Postgres", () => {
  const pool = new OperixPool({ connectionString: databaseUrl });
  const client = new Client({ connectionString: databaseUrl });
  let redis: Redis;
  let service: BostaService;
  let orders: OrderService;
  let validation: OrderValidationService;
  let locationId: string;
  let variantId: string;
  const sku = "BOSTA-TEST-SKU";

  /** Bosta, as the test controls it. */
  const bosta = new Map<string, BostaDelivery>();
  const created: { businessReference: string; city: string; codAmount: number; receiverPhone: string }[] = [];
  let timeoutAfterCreate = false;
  let samePageEveryTime: BostaDelivery[] | null = null;
  const pagesAsked: number[] = [];
  /** Parcels Bosta knows by number but leaves out of its list. */
  const hiddenFromList = new Set<string>();
  /** Numbers Bosta answers with an error that isn't "not found". */
  const refusedNumbers = new Set<string>();
  let unreachable = false;
  let pages: ((page: number) => BostaDelivery[]) | null = null;
  const fakeClient = {
    async getDelivery(tn: string) {
      if (unreachable) throw new BostaApiError("bosta-unavailable", "Bosta could not be reached.", true);
      if (refusedNumbers.has(tn)) throw new BostaApiError("bosta-unavailable", "Bosta answered 422: Invalid tracking number.", false, true);
      const d = bosta.get(tn);
      if (!d)
        throw new BostaApiError(
          "bosta-not-found",
          "Bosta has no delivery with that tracking number.",
        );
      return d;
    },
    async searchDeliveries(page: number) {
      pagesAsked.push(page);
      // Live Bosta answered every page with the same newest deliveries.
      if (samePageEveryTime) return samePageEveryTime;
      if (pages) return pages(page);
      return page === 1 ? [...bosta.values()].filter((d) => !hiddenFromList.has(d.trackingNumber)) : [];
    },
    async searchByReference(ref: string) {
      return [...bosta.values()].filter((d) => d.businessReference === ref);
    },
    async createDelivery(input: { businessReference: string; city: string; codAmount: number; receiverPhone: string }) {
      created.push(input);
      if (timeoutAfterCreate) {
        // Bosta made the parcel, but the answer never reached SATURN.
        timeoutAfterCreate = false;
        const tn = `77${String(created.length).padStart(6, "0")}`;
        bosta.set(tn, delivery(tn, 10, input.businessReference));
        throw new BostaApiError("bosta-unavailable", "Bosta could not be reached.", true);
      }
      if (input.city !== "Cairo") throw new BostaApiError("bosta-unavailable", "City Not Found");
      const tn = `77${String(created.length).padStart(6, "0")}`;
      bosta.set(tn, delivery(tn, 10, input.businessReference));
      return { id: `bosta-${tn}`, trackingNumber: tn };
    },
    async massAwb(trackingNumbers: string[]) {
      return Buffer.from(`%PDF-fake ${trackingNumbers.join(",")}`);
    },
  };

  function delivery(
    tn: string,
    stateCode: number,
    ref: string | null,
  ): BostaDelivery {
    return {
      id: `bosta-${tn}`,
      trackingNumber: tn,
      stateCode,
      stateValue: `state ${stateCode}`,
      businessReference: ref,
      updatedAt: new Date(),
      timeline: [],
    };
  }

  async function newValidatedOrder(phone: string) {
    const created = await orders.createOrder(tenantId, randomUUID(), {
      customer: { phone, fullName: "Bosta Test" },
      address: { line1: "1 St", governorate: "Cairo" },
      lines: [{ sku, quantity: 2, unitPriceMinor: 1000, currency: "EGP" }],
      payment: { method: "cod" },
    });
    const id = created.result.order.id;
    await validation.validate(tenantId, id, locationId, null);
    return { id, number: created.result.order.orderNumber };
  }

  async function orderStatus(id: string) {
    return (await client.query("select status from orders where id = $1", [id]))
      .rows[0].status;
  }
  async function onHand() {
    return (
      await client.query(
        "select quantity from stock_balances where organization_id=$1 and variant_id=$2 and bucket='on_hand'",
        [tenantId, variantId],
      )
    ).rows[0].quantity;
  }

  async function cleanup() {
    for (const t of [tenantId, otherTenantId]) {
      for (const table of [
        "bosta_connections",
        "shipment_requests",
        "shipment_events",
        "shipments",
        "shopify_order_imports",
        "exceptions",
        "stock_reservations",
        "stock_movements",
        "stock_balances",
        "order_events",
        "order_lines",
        "payments",
        "orders",
        "order_number_counters",
        "addresses",
        "customers",
        "locations",
        "variants",
        "products",
      ]) {
        await client.query(`delete from ${table} where organization_id = $1`, [t]);
      }
    }
  }

  beforeAll(async () => {
    await client.connect();
    redis = new Redis(redisUrl, { maxRetriesPerRequest: 1 });
    await cleanup();
    for (const [id, slug] of [
      [tenantId, "bosta-test"],
      [otherTenantId, "bosta-other"],
    ]) {
      await client.query("delete from organizations where id = $1", [id]);
      await client.query(
        "insert into organizations (id, slug, name) values ($1, $2, $2)",
        [id, slug],
      );
    }
    const productId = randomUUID();
    variantId = randomUUID();
    locationId = randomUUID();
    await client.query(
      `insert into products (id, organization_id, kind, name_ar, name_en, status) values ($1, $2, 'simple', 'منتج', 'Product', 'active')`,
      [productId, tenantId],
    );
    await client.query(
      `insert into variants (id, organization_id, product_id, sku, price_minor, currency) values ($1, $2, $3, $4, 1000, 'EGP')`,
      [variantId, tenantId, productId, sku],
    );
    await client.query(
      `insert into locations (id, organization_id, type, name) values ($1, $2, 'warehouse', 'WH')`,
      [locationId, tenantId],
    );
    await client.query(
      `insert into stock_balances (organization_id, variant_id, location_id, bucket, quantity) values ($1, $2, $3, 'on_hand', 100)`,
      [tenantId, variantId, locationId],
    );

    const orderStore = new PgOrderStore(pool);
    const stock = new StockService({
      store: new PgStockStore(pool),
      clock: systemClock,
    });
    const reservations = new ReservationService({
      store: new PgReservationStore(pool),
      balances: new PgReservationBalanceReader(pool),
      movements: stock,
      lock: new RedisLock(redis),
      clock: systemClock,
    });
    orders = new OrderService({
      store: orderStore,
      variants: new PgVariantStore(pool), businessCurrency: businessCurrencyReader(pool),
    });
    validation = new OrderValidationService({
      store: orderStore,
      exceptions: new PgExceptionStore(pool),
      variants: new PgVariantStore(pool),
      products: new PgProductStore(pool),
      reservations,
      clock: systemClock,
    });
    service = new BostaService(
      pool,
      new PgShipmentStore(pool),
      new OrderLifecycleService({ store: orderStore, stock: reservations }),
      () => fakeClient,
    );
  });

  afterAll(async () => {
    await cleanup();
    await client.query("delete from organizations where id in ($1, $2)", [
      tenantId,
      otherTenantId,
    ]);
    redis.disconnect();
    await client.end();
    await pool.end();
  });

  it("needs a key to connect, checks it with Bosta, and only shows the secret to admins", async () => {
    await expect(service.saveConnection(tenantId, {})).rejects.toBeInstanceOf(
      BostaSettingsError,
    );
    await service.saveConnection(tenantId, { apiKey: "real-key" });
    const admin = await service.getConnection(tenantId, true);
    expect(admin).toMatchObject({ active: true, hasApiKey: true });
    expect(admin!.webhookSecret).toMatch(/^[0-9a-f]{48}$/);
    expect(
      (await service.getConnection(tenantId, false))!.webhookSecret,
    ).toBeNull();
    expect(JSON.stringify(admin)).not.toContain("real-key");
    expect(await service.connectedTenants()).toContain(tenantId);
  });

  it("links a delivery to its order by the order number and moves the order along, deducting stock on ship", async () => {
    const order = await newValidatedOrder("01011111111");
    const before = await onHand();
    bosta.set("5000000001", delivery("5000000001", 21, order.number));

    const summary = await service.sync(tenantId);
    expect(summary).toMatchObject({ linked: 1, updated: 1 });
    expect(await orderStatus(order.id)).toBe("shipped");
    expect(await onHand()).toBe(before - 2);

    bosta.set("5000000001", delivery("5000000001", 45, order.number));
    await service.sync(tenantId);
    expect(await orderStatus(order.id)).toBe("delivered");

    const again = await service.sync(tenantId);
    expect(again.updated).toBe(0);
    const events = await client.query(
      "select carrier_status from shipment_events where organization_id=$1 order by occurred_at",
      [tenantId],
    );
    expect(events.rows.map((r) => r.carrier_status)).toEqual(["21", "45"]);
  });

  it("links a delivery made by Bosta's Shopify app through the imported Shopify order", async () => {
    const order = await newValidatedOrder("01022222222");
    await client.query(
      `insert into shopify_order_imports (organization_id, shopify_order_id, shopify_order_name, status, order_id, payload)
       values ($1, '777', '#1777', 'imported', $2, '{}')`,
      [tenantId, order.id],
    );
    bosta.set("5000000002", delivery("5000000002", 41, "my-store:#1777"));
    await service.sync(tenantId);
    expect(await orderStatus(order.id)).toBe("out_for_delivery");
  });

  it("lists a page of deliveries with the order each names and whether it is linked (batched lookups)", async () => {
    const own = await newValidatedOrder("01077777777");
    const viaShopify = await newValidatedOrder("01088888888");
    await client.query(
      `insert into shopify_order_imports (organization_id, shopify_order_id, shopify_order_name, status, order_id, payload)
       values ($1, '888', '#1888', 'imported', $2, '{}')`,
      [tenantId, viaShopify.id],
    );
    bosta.set("5100000001", delivery("5100000001", 10, own.number));
    bosta.set("5100000002", delivery("5100000002", 10, "my-store:#1888"));
    bosta.set("5100000003", delivery("5100000003", 10, "nobody:#404"));
    await service.sync(tenantId); // links the first two
    bosta.set("5100000004", delivery("5100000004", 10, own.number)); // a second parcel, not linked yet
    const page = await service.listDeliveries(tenantId, 1);
    const row = (tn: string) => page.deliveries.find((d) => d.trackingNumber === tn)!;
    expect(row("5100000001")).toMatchObject({ orderId: own.id, linked: true });
    expect(row("5100000002")).toMatchObject({ orderId: viaShopify.id, linked: true });
    expect(row("5100000003")).toMatchObject({ orderId: null, linked: false });
    expect(row("5100000004")).toMatchObject({ orderId: own.id, linked: false });
  });

  it("a repeated page leaves the history partial, never complete, and isn't walked again", async () => {
    // A full page of 50, never matched to an order: only paging is tested.
    samePageEveryTime = Array.from({ length: 50 }, (_, i) => delivery(`59000000${String(i).padStart(2, "0")}`, 10, `nobody:#${i}`));
    await client.query("update bosta_connections set history_done = false, history_status = 'not_started', history_page = 5 where organization_id = $1", [tenantId]);
    pagesAsked.length = 0;
    try {
      const summary = await service.sync(tenantId);
      expect(summary).toMatchObject({ historyComplete: false, historyStatus: "partial" });
      expect(summary.checked).toBeGreaterThanOrEqual(50); // plus shipments still on their way
      // Page 1, then page 2 repeats it: stop. Never the minute-long walk.
      expect(pagesAsked).toEqual([1, 2]);
      const row = await client.query<{ history_done: boolean; history_status: string }>("select history_done, history_status from bosta_connections where organization_id = $1", [tenantId]);
      expect(row.rows[0]).toEqual({ history_done: false, history_status: "partial" });
      pagesAsked.length = 0;
      await service.sync(tenantId);
      expect(pagesAsked).toEqual([1, 2]);
    } finally {
      samePageEveryTime = null;
    }
  });

  describe("reading older deliveries", () => {
    const pageOf = (n: number, size = 50) => Array.from({ length: size }, (_, i) => delivery(`58${String(n).padStart(4, "0")}${String(i).padStart(4, "0")}`, 10, null));
    const saved = async () => (await client.query<{ history_page: number; history_status: string }>(
      "select history_page, history_status from bosta_connections where organization_id = $1", [tenantId])).rows[0];
    const start = (page: number) => client.query("update bosta_connections set history_done = false, history_status = 'partial', history_page = $2 where organization_id = $1", [tenantId, page]);
    afterEach(() => { pages = null; });

    it("is complete only after an empty page follows the last one", async () => {
      pages = (n) => (n <= 6 ? pageOf(n, n === 6 ? 7 : 50) : []);
      await start(1);
      pagesAsked.length = 0;
      expect(await service.sync(tenantId)).toMatchObject({ historyStatus: "complete" });
      expect(pagesAsked).toEqual([1, 2, 3, 4, 5, 6, 7]);
    }, 20_000);

    it("a short page that repeats is not the end", async () => {
      pages = () => pageOf(1, 20);
      await start(1);
      expect(await service.sync(tenantId)).toMatchObject({ historyStatus: "partial" });
    });

    it("a saved place past the end proves nothing: it starts again", async () => {
      pages = (n) => (n <= 7 ? pageOf(n) : []);
      await start(900);
      expect(await service.sync(tenantId)).toMatchObject({ historyStatus: "partial" });
      expect((await saved())!.history_page).toBe(5);
      expect(await service.sync(tenantId)).toMatchObject({ historyStatus: "complete" });
    }, 20_000);

    it("a delivery that failed to save doesn't stop the reading, is asked again, and nothing is complete before that", async () => {
      const order = await newValidatedOrder("01012340020");
      const bad = { ...delivery("6100000020", 30, order.number), updatedAt: new Date(NaN) };
      pages = (n) => (n > 6 ? [] : n === 5 ? [...pageOf(5, 49), bad] : pageOf(n));
      await start(1);
      pagesAsked.length = 0;
      expect(await service.sync(tenantId)).toMatchObject({ failed: 1, historyStatus: "partial" });
      expect(pagesAsked).toEqual([1, 2, 3, 4, 5, 6, 7]);
      // Bosta's list no longer shows it, but its number was kept.
      pages = (n) => (n > 6 ? [] : pageOf(n));
      bosta.set("6100000020", delivery("6100000020", 30, order.number));
      expect(await service.sync(tenantId)).toMatchObject({ failed: 0, historyStatus: "complete" });
      expect(await orderStatus(order.id)).toBe("shipped");
    }, 20_000);
  });

  it("counts deliveries that match no order without touching anything", async () => {
    bosta.set("5000000003", delivery("5000000003", 10, "someone-else:#9"));
    const summary = await service.sync(tenantId);
    expect(summary.unmatched).toBeGreaterThanOrEqual(1);
  });

  it("attaches a tracking number by hand, and refuses one already on another order", async () => {
    const order = await newValidatedOrder("01033333333");
    bosta.set("5000000004", {
      ...delivery("5000000004", 24, null),
      timeline: [
        {
          code: 10,
          value: "new",
          date: new Date("2026-11-10T09:00:00Z"),
          done: true,
        },
        {
          code: 21,
          value: "picked_up",
          date: new Date("2026-11-11T09:00:00Z"),
          done: true,
        },
        {
          code: 24,
          value: "received_at_warehouse",
          date: new Date("2026-11-12T09:00:00Z"),
          done: true,
        },
        { code: 45, value: "delivered", date: null, done: false },
      ],
    });
    const shipment = await service.trackOrder(tenantId, order.id, "5000000004");
    const history = await client.query(
      "select carrier_status from shipment_events where shipment_id = $1 order by occurred_at",
      [shipment.id],
    );
    expect(history.rows.map((r) => r.carrier_status)).toEqual([
      "10",
      "21",
      "24",
    ]);
    expect(shipment).toMatchObject({
      carrier: "bosta",
      trackingNumber: "5000000004",
      status: "arrived_hub",
    });
    expect(await orderStatus(order.id)).toBe("shipped");

    const other = await newValidatedOrder("01044444444");
    await expect(
      service.trackOrder(tenantId, other.id, "5000000004"),
    ).rejects.toBeInstanceOf(BostaTrackingTakenError);
    await expect(
      service.trackOrder(tenantId, other.id, "abc"),
    ).rejects.toBeInstanceOf(BostaInvalidTrackingError);

    // Another customer's phone, or another order's name: a person must say so.
    bosta.set("5000000098", { ...delivery("5000000098", 10, null), receiverPhone: "+201099999999" });
    await expect(service.trackOrder(tenantId, other.id, "5000000098")).rejects.toMatchObject({ code: "bosta-parcel-other-phone" });
    expect(await service.trackOrder(tenantId, other.id, "5000000098", true)).toMatchObject({ trackingNumber: "5000000098" });
    // Linked now: no more questions.
    expect(await service.trackOrder(tenantId, other.id, "5000000098")).toMatchObject({ trackingNumber: "5000000098" });

    // A cancelled order never gets a delivery.
    const cancelled = await newValidatedOrder("01046666666");
    await client.query("update orders set status = 'cancelled' where id = $1", [cancelled.id]);
    await expect(
      service.trackOrder(tenantId, cancelled.id, "5000000099"),
    ).rejects.toBeInstanceOf(BostaOrderCancelledError);
  });

  it("accepts a webhook only with the business's secret and applies it", async () => {
    const order = await newValidatedOrder("01055555555");
    const { webhookSecret } = (await service.getConnection(tenantId, true))!;
    bosta.delete("5000000005");
    const body = {
      _id: "x5",
      trackingNumber: 5000000005,
      state: 21,
      timeStamp: Date.now(),
      businessReference: order.number,
    };

    expect(await service.receiveWebhook(tenantId, "wrong", body)).toBe(
      "unauthorized",
    );
    expect(
      await service.receiveWebhook(otherTenantId, webhookSecret!, body),
    ).toBe("not-connected");
    expect(
      await service.receiveWebhook(tenantId, webhookSecret!, { state: 21 }),
    ).toBe("invalid");
    expect(await service.receiveWebhook(tenantId, webhookSecret!, body)).toBe(
      "applied",
    );
    expect(await orderStatus(order.id)).toBe("shipped");
    expect(
      await service.receiveWebhook(tenantId, webhookSecret!, {
        ...body,
        trackingNumber: 1,
        businessReference: "nope",
      }),
    ).toBe("unmatched");
  });

  it("leaves an order that was never validated where it is, but still records the delivery", async () => {
    const created = await orders.createOrder(tenantId, randomUUID(), {
      customer: { phone: "01066666666" },
      address: { line1: "1 St", governorate: "Cairo" },
      lines: [{ sku, quantity: 1, unitPriceMinor: 1000, currency: "EGP" }],
      payment: { method: "cod" },
    });
    bosta.set(
      "5000000006",
      delivery("5000000006", 45, created.result.order.orderNumber),
    );
    await service.sync(tenantId);
    expect(await orderStatus(created.result.order.id)).toBe("pending");
    const shipment = await client.query(
      "select status from shipments where tracking_number = '5000000006'",
    );
    expect(shipment.rows[0].status).toBe("delivered");
  });

  it("ships confirmed orders to Bosta in bulk: one delivery each, order moves to label created, labels print", async () => {
    await service.saveConnection(tenantId, { apiKey: "real-key" });
    const a = await newValidatedOrder("01012300001");
    const b = await newValidatedOrder("01012300002");
    // Confirmation happened (customer said yes).
    await client.query("update orders set status = 'confirmed' where id = any($1)", [[a.id, b.id]]);
    const queue = await service.toShip(tenantId);
    expect(queue.map((r) => r.orderId)).toEqual(expect.arrayContaining([a.id, b.id]));

    const results = await service.createDeliveries(tenantId, [a.id, b.id, randomUUID()], null, (code) =>
      code === "CAI" ? "Cairo" : null);
    expect(results.filter((r) => r.ok)).toHaveLength(2);
    expect(results[2]).toMatchObject({ ok: false });
    expect(created.at(-1)).toMatchObject({ city: "Cairo", codAmount: 20, businessReference: b.number });
    expect(await orderStatus(a.id)).toBe("label_created");

    // Running it again doesn't create a second delivery.
    const again = await service.createDeliveries(tenantId, [a.id], null, () => "Cairo");
    expect(again[0]).toMatchObject({ ok: true, trackingNumber: results[0]!.trackingNumber });
    expect(created.filter((c) => c.businessReference === a.number)).toHaveLength(1);

    const pdf = await service.labels(tenantId, [results[0]!.trackingNumber!], "ar");
    expect(pdf.toString()).toContain(results[0]!.trackingNumber!);
  });

  it("never makes a second parcel after a timeout: the next click links the one Bosta made", async () => {
    await service.saveConnection(tenantId, { apiKey: "real-key" });
    const order = await newValidatedOrder("01012300009");
    await client.query("update orders set status = 'confirmed' where id = $1", [order.id]);
    timeoutAfterCreate = true;
    const first = await service.createDeliveries(tenantId, [order.id], null, () => "Cairo");
    expect(first[0]).toMatchObject({ ok: false });
    // The next click asks Bosta first, finds the parcel by its reference and links it.
    const third = await service.createDeliveries(tenantId, [order.id], null, () => "Cairo");
    expect(third[0]).toMatchObject({ ok: true, trackingNumber: [...bosta.values()].find((d) => d.businessReference === order.number)!.trackingNumber });
    expect(created.filter((c) => c.businessReference === order.number)).toHaveLength(1);
  });

  it("keeps a late webhook in the history without moving the shipment back", async () => {
    const order = await newValidatedOrder("01055555588");
    const { webhookSecret } = (await service.getConnection(tenantId, true))!;
    const base = { _id: "x8", trackingNumber: 5000000088, businessReference: order.number };
    const now = Date.now();
    expect(await service.receiveWebhook(tenantId, webhookSecret!, { ...base, state: 41, timeStamp: now })).toBe("applied");
    // "Picked up" (21) from an hour earlier arrives after "out for delivery".
    expect(await service.receiveWebhook(tenantId, webhookSecret!, { ...base, state: 21, timeStamp: now - 3_600_000 })).toBe("applied");
    const shipment = await client.query(
      "select s.status, count(e.*)::int as events from shipments s left join shipment_events e on e.shipment_id = s.id where s.tracking_number = '5000000088' group by s.status",
    );
    expect(shipment.rows[0]).toMatchObject({ status: "out_for_delivery", events: 2 });
    expect(await orderStatus(order.id)).toBe("out_for_delivery");
  });

  /** A Shopify order SATURN took as shipped; `days` old, with the number Shopify saved. */
  async function shopifyShipped(phone: string, tracking: string | null, days: number) {
    const order = await newValidatedOrder(phone);
    await client.query("update orders set status = 'shipped', created_at = now() - make_interval(days => $2) where id = $1", [order.id, days]);
    await client.query(
      `insert into shopify_order_imports (organization_id, shopify_order_id, shopify_order_name, status, shopify_status, order_id, tracking_number, payload)
       values ($1, $2, $3, 'imported', 'fulfilled', $4, $5, '{}')`,
      [tenantId, `S-${order.id}`, `#S${order.id.slice(0, 8)}`, order.id, tracking],
    );
    return order;
  }
  const review = async (orderId: string) =>
    (await client.query<{ reason_code: string; status: string; resolution: string | null }>(
      "select reason_code, status, resolution from exceptions where order_id = $1 order by created_at", [orderId])).rows;
  const cash = async () => {
    const c = await new FinanceService(pool).cashPosition(tenantId);
    return { courier: c.withCourierOrders + c.outForDeliveryOrders, unconfirmed: c.unconfirmedOrders };
  };

  it("Shopify's \"fulfilled\" alone is not a parcel: no courier cash, one review, closed when the parcel is linked", async () => {
    const before = await cash();
    const order = await shopifyShipped("01012340001", null, 1);
    await service.sync(tenantId);
    await service.sync(tenantId);
    expect(await review(order.id)).toEqual([{ reason_code: "SHIPMENT_NOT_LINKED", status: "open", resolution: null }]);
    expect(await cash()).toEqual({ courier: before.courier, unconfirmed: before.unconfirmed + 1 });

    bosta.set("6100000001", delivery("6100000001", 30, null));
    await service.trackOrder(tenantId, order.id, "6100000001");
    await service.trackOrder(tenantId, order.id, "6100000001");
    expect((await review(order.id)).map((r) => r.status)).toEqual(["resolved"]);
    expect(await cash()).toEqual({ courier: before.courier + 1, unconfirmed: before.unconfirmed });
    const { rows } = await client.query("select link_method from shipments where order_id = $1", [order.id]);
    expect(rows).toEqual([{ link_method: "manual" }]);
  });

  it("a review a person resolved is not opened again for the same facts", async () => {
    const order = await shopifyShipped("01012340002", null, 1);
    await service.sync(tenantId);
    await client.query("update exceptions set status = 'resolved', resolution = 'sent with another courier' where order_id = $1", [order.id]);
    await service.sync(tenantId);
    expect(await review(order.id)).toHaveLength(1);
  });

  it("finds a recent order's parcel by the number Shopify saved, although Bosta's list doesn't show it", async () => {
    const order = await shopifyShipped("01012340003", "6100000003", 3);
    hiddenFromList.add("6100000003");
    bosta.set("6100000003", delivery("6100000003", 41, null));
    await service.sync(tenantId);
    expect(await orderStatus(order.id)).toBe("out_for_delivery");
    const { rows } = await client.query("select link_method from shipments where order_id = $1", [order.id]);
    expect(rows).toEqual([{ link_method: "shopify_tracking" }]);
  });

  it("an old order is never changed by the sync; a person checks (nothing saved) and then links", async () => {
    const order = await shopifyShipped("01012340004", "6100000004", 500);
    bosta.set("6100000004", delivery("6100000004", 45, null));
    const summary = await service.sync(tenantId);
    expect(summary.toReview).toBeGreaterThanOrEqual(1);
    expect(await orderStatus(order.id)).toBe("shipped");

    const snapshot = async () => (await client.query(
      `select (select count(*) from shipments where organization_id = $1) as s, (select count(*) from order_events where organization_id = $1) as e,
              (select count(*) from exceptions where organization_id = $1) as x`, [tenantId])).rows[0];
    const before = await snapshot();
    expect(await service.checkOrder(tenantId, order.id)).toMatchObject({
      result: "found", trackingNumber: "6100000004", alreadyLinked: false, bosta: { outcome: "delivered" } });
    expect(await snapshot()).toEqual(before);
    expect(await service.checkOrder(tenantId, order.id, "6999999999")).toMatchObject({ result: "not_found", bosta: null });

    await service.trackOrder(tenantId, order.id, "6100000004");
    expect(await orderStatus(order.id)).toBe("delivered");
    // Delivered is not collected.
    const paid = await client.query("select collected_minor, status from payments where order_id = $1", [order.id]);
    expect(paid.rows[0]).toMatchObject({ collected_minor: 0 });
    const queued = await client.query("select 1 from shopify_pending_writes where organization_id = $1", [tenantId]);
    expect(queued.rows).toHaveLength(0);
  });

  it.each(["validated", "confirmed", "allocated", "label_created"])("an old %s order keeps its status and stock", async (status) => {
    const order = await newValidatedOrder("01012340030");
    await client.query("update orders set status = $2, created_at = now() - interval '200 days' where id = $1", [order.id, status]);
    const tn = `62000000${["validated", "confirmed", "allocated", "label_created"].indexOf(status)}0`;
    bosta.set(tn, delivery(tn, 45, order.number));
    const before = await onHand();
    await service.sync(tenantId);
    expect(await orderStatus(order.id)).toBe(status);
    expect(await onHand()).toBe(before);
    // Linked, so it can't be sent twice, and a person is asked.
    expect((await client.query("select 1 from shipments where order_id = $1", [order.id])).rows).toHaveLength(1);
    expect((await review(order.id)).filter((r) => r.status === "open")).toHaveLength(1);
    bosta.delete(tn);
  });

  it("an old order sent from SATURN never gets a second parcel after a timeout, and follows the first", async () => {
    const order = await newValidatedOrder("01012340040");
    await client.query("update orders set status = 'confirmed', created_at = now() - interval '70 days' where id = $1", [order.id]);
    timeoutAfterCreate = true;
    const [lost] = await service.createDeliveries(tenantId, [order.id], null, () => "Cairo");
    expect(lost!.ok).toBe(false);
    const parcels = created.length;
    await service.sync(tenantId);
    await client.query("update shipment_requests set created_at = now() - interval '2 hours' where organization_id = $1", [tenantId]);
    expect((await service.createDeliveries(tenantId, [order.id], null, () => "Cairo"))[0]!.ok).toBe(true);
    expect(created.length).toBe(parcels);
    const tn = (await client.query("select tracking_number from shipments where order_id = $1", [order.id])).rows[0].tracking_number;
    bosta.set(tn, delivery(tn, 30, order.number));
    await service.sync(tenantId);
    expect(await orderStatus(order.id)).toBe("shipped");
  });

  it("an old order sent again after the first parcel came back is no conflict while the second travels", async () => {
    const order = await shopifyShipped("01012340041", null, 90);
    await client.query(
      `insert into shipments (organization_id, order_id, sequence, carrier, tracking_number, status) values
         ($1, $2, 1, 'bosta', '6500000001', 'returned_to_sender'), ($1, $2, 2, 'bosta', '6500000002', 'in_transit')`, [tenantId, order.id]);
    await client.query("insert into shipment_events (organization_id, shipment_id, carrier_status, status, occurred_at) select organization_id, id, '30', 'in_transit', now() from shipments where tracking_number = '6500000002'");
    await service.sync(tenantId);
    expect((await review(order.id)).filter((r) => r.status === "open")).toEqual([]);
  });

  it("an old order the sync itself linked late waits for a person; one linked in time is followed", async () => {
    const add = async (phone: string, tn: string, linkedDaysAgo: number) => {
      const order = await shopifyShipped(phone, null, 200);
      await client.query(
        `insert into shipments (organization_id, order_id, sequence, carrier, tracking_number, status, created_at)
         values ($1, $2, 1, 'bosta', $3, 'in_transit', now() - make_interval(days => $4))`, [tenantId, order.id, tn, linkedDaysAgo]);
      bosta.set(tn, delivery(tn, 45, null));
      return order;
    };
    const late = await add("01012340031", "6300000001", 1);
    const inTime = await add("01012340032", "6300000002", 195);
    await service.sync(tenantId);
    expect(await orderStatus(inTime.id)).toBe("delivered");
    expect(await orderStatus(late.id)).toBe("shipped");
    expect((await review(late.id)).map((r) => [r.reason_code, r.status])).toEqual([["DELIVERY_RESULT_CONFLICT", "open"]]);
    await service.trackOrder(tenantId, late.id, "6300000001");
    expect(await orderStatus(late.id)).toBe("delivered");
    expect((await review(late.id)).map((r) => r.status)).toEqual(["resolved"]);
  });

  it("one number Bosta refuses doesn't stop the others, the refresh or the checks", async () => {
    const bad = await shopifyShipped("01012340033", "6400000001", 1);
    const good = await shopifyShipped("01012340034", "6400000002", 2);
    refusedNumbers.add("6400000001");
    hiddenFromList.add("6400000002");
    bosta.set("6400000002", delivery("6400000002", 41, null));
    const summary = await service.sync(tenantId);
    expect(summary.failed).toBeGreaterThanOrEqual(1);
    expect(await orderStatus(good.id)).toBe("out_for_delivery");
    expect((await review(bad.id)).map((r) => r.reason_code)).toEqual(["SHIPMENT_NOT_LINKED"]);
    const row = (await client.query("select tracking_check, tracking_checked_at from shopify_order_imports where order_id = $1", [bad.id])).rows[0];
    expect(row.tracking_check).toBeNull();
    expect(row.tracking_checked_at).not.toBeNull();
    expect((await service.sync(tenantId)).failed).toBe(0);
  });

  it("when Bosta stops answering, the run fails but people still see what to check", async () => {
    const order = await shopifyShipped("01012340035", "6400000003", 1);
    unreachable = true;
    try {
      await expect(service.sync(tenantId)).rejects.toThrow("could not be reached");
    } finally {
      unreachable = false;
    }
    expect((await review(order.id)).map((r) => r.reason_code)).toEqual(["SHIPMENT_NOT_LINKED"]);
    // The number that got no answer waits its turn; it doesn't block the next sync.
    const row = (await client.query("select tracking_checked_at from shopify_order_imports where order_id = $1", [order.id])).rows[0];
    expect(row.tracking_checked_at).not.toBeNull();
  });

  it("one number saved on two orders links neither and asks a person, once", async () => {
    const a = await shopifyShipped("01012340005", "6100000005", 2);
    const b = await shopifyShipped("01012340006", "6100000005", 2);
    bosta.set("6100000005", delivery("6100000005", 30, null));
    await service.sync(tenantId);
    await service.sync(tenantId);
    expect((await client.query("select 1 from shipments where tracking_number = '6100000005'")).rows).toHaveLength(0);
    for (const o of [a, b]) {
      expect((await review(o.id)).filter((r) => r.reason_code === "SHIPMENT_MATCH_CONFLICT")).toHaveLength(1);
    }
    // The person picks one: both questions close.
    await service.trackOrder(tenantId, a.id, "6100000005");
    for (const o of [a, b]) {
      expect((await review(o.id)).filter((r) => r.reason_code === "SHIPMENT_MATCH_CONFLICT" && r.status === "open")).toHaveLength(0);
    }
  });

  it("finishes an order an interrupted run left behind its parcel, but not from an older parcel", async () => {
    const order = await newValidatedOrder("01012340007");
    bosta.set("6100000007", delivery("6100000007", 30, order.number));
    await service.sync(tenantId);
    await client.query("update orders set status = 'allocated' where id = $1", [order.id]);
    await service.sync(tenantId);
    expect(await orderStatus(order.id)).toBe("shipped");

    const again = await newValidatedOrder("01012340008");
    await client.query("update orders set status = 'shipped' where id = $1", [again.id]);
    await client.query(
      `insert into shipments (organization_id, order_id, sequence, carrier, tracking_number, status) values
         ($1, $2, 1, 'bosta', '6100000081', 'in_transit'), ($1, $2, 2, 'bosta', '6100000082', 'in_transit')`, [tenantId, again.id]);
    bosta.set("6100000081", delivery("6100000081", 46, null));
    await service.sync(tenantId);
    expect(await orderStatus(again.id)).toBe("shipped");
  });

  it("an update saved just before the server stopped is finished: the parcel first, then its order", async () => {
    const order = await newValidatedOrder("01011114441");
    bosta.set("5000004441", delivery("5000004441", 41, order.number));
    await service.sync(tenantId);
    expect(await orderStatus(order.id)).toBe("out_for_delivery");
    // Delivered: only the history line was saved.
    const parcel = (await client.query("select id from shipments where organization_id = $1 and tracking_number = '5000004441'", [tenantId])).rows[0].id;
    await client.query(
      `insert into shipment_events (organization_id, shipment_id, carrier_status, status, occurred_at) values ($1, $2, '45', 'delivered', now())`, [tenantId, parcel]);
    bosta.set("5000004441", delivery("5000004441", 45, order.number));
    await service.sync(tenantId);
    expect((await client.query("select status from shipments where id = $1", [parcel])).rows[0].status).toBe("delivered");
    expect(await orderStatus(order.id)).toBe("delivered");
    expect((await client.query("select count(*)::int as n from shipment_events where shipment_id = $1 and carrier_status = '45'", [parcel])).rows[0].n).toBe(1);
  });

  it("a finished parcel is asked about again once a day, and a correction is taken", async () => {
    const order = await newValidatedOrder("01011114442");
    bosta.set("5000004442", delivery("5000004442", 45, order.number));
    await service.sync(tenantId);
    expect(await orderStatus(order.id)).toBe("delivered");
    const parcel = () => client.query("select status, checked_at from shipments where organization_id = $1 and tracking_number = '5000004442'", [tenantId]).then((r) => r.rows[0]);
    // No longer in the newest list, and Bosta corrects itself.
    const returned = { ...delivery("5000004442", 46, order.number), updatedAt: new Date(Date.now() + 1000) };
    hiddenFromList.add("5000004442");
    await client.query("update shipments set checked_at = now() where organization_id = $1", [tenantId]);
    bosta.set("5000004442", returned);
    await service.sync(tenantId);
    expect((await parcel()).status).toBe("delivered"); // asked today already
    await client.query("update shipments set checked_at = now() - interval '25 hours' where organization_id = $1 and tracking_number = '5000004442'", [tenantId]);
    await service.sync(tenantId);
    expect((await parcel()).status).toBe("returned_to_sender");
    // The order is not turned around by itself: a person is asked.
    const review = await client.query("select count(*)::int as n from exceptions where organization_id = $1 and order_id = $2 and reason_code = 'DELIVERY_RESULT_CONFLICT' and status = 'open'", [tenantId, order.id]);
    expect([await orderStatus(order.id), review.rows[0].n]).toEqual(["delivered", 1]);
    hiddenFromList.clear();
  });

  it("a lost parcel opens one problem on its order", async () => {
    const order = await newValidatedOrder("01011114443");
    bosta.set("5000004443", delivery("5000004443", 41, order.number));
    await service.sync(tenantId);
    bosta.set("5000004443", delivery("5000004443", 100, order.number));
    await service.sync(tenantId);
    await service.sync(tenantId);
    const lost = await client.query("select status, metadata -> 'trackingNumbers' as numbers from exceptions where organization_id = $1 and order_id = $2 and reason_code = 'SHIPMENT_LOST'", [tenantId, order.id]);
    expect(lost.rows).toEqual([{ status: "open", numbers: ["5000004443"] }]);
  });

  it("a parcel Bosta answered for but SATURN could not save is asked again, also when it is finished by then", async () => {
    const order = await newValidatedOrder("01011114444");
    bosta.set("5000004444", delivery("5000004444", 41, order.number));
    await service.sync(tenantId);
    hiddenFromList.add("5000004444");
    bosta.set("5000004444", { ...delivery("5000004444", 45, order.number), updatedAt: new Date(Date.now() + 1000) });
    await client.query("alter table order_events add constraint bosta_test_stop check (order_id <> '" + order.id + "' or to_status <> 'delivered') not valid");
    try {
      expect((await service.sync(tenantId)).failed).toBe(1);
    } finally {
      await client.query("alter table order_events drop constraint bosta_test_stop");
    }
    expect((await client.query("select history_unsaved from bosta_connections where organization_id = $1", [tenantId])).rows[0].history_unsaved).toContain("5000004444");
    // Known by its number, so the old pages need not be read again for it.
    expect((await client.query("select history_status from bosta_connections where organization_id = $1", [tenantId])).rows[0].history_status).toBe("complete");
    await service.sync(tenantId);
    expect(await orderStatus(order.id)).toBe("delivered");
    expect((await client.query("select history_unsaved from bosta_connections where organization_id = $1", [tenantId])).rows[0].history_unsaved).not.toContain("5000004444");
    hiddenFromList.clear();
  });

  it("a parcel cancelled at Bosta doesn't block a new one", async () => {
    const order = await newValidatedOrder("01012340009");
    await client.query("update orders set status = 'confirmed' where id = $1", [order.id]);
    const [first] = await service.createDeliveries(tenantId, [order.id], null, () => "Cairo");
    bosta.set(first!.trackingNumber!, delivery(first!.trackingNumber!, 49, order.number));
    await service.sync(tenantId);
    const [second] = await service.createDeliveries(tenantId, [order.id], null, () => "Cairo");
    expect(second!.ok).toBe(true);
    expect(second!.trackingNumber).not.toBe(first!.trackingNumber);
  });

  it("one delivery that can't be saved doesn't stop the others, and the sync says so", async () => {
    const good = await newValidatedOrder("01012340010");
    bosta.set("6100000010", { ...delivery("6100000010", 30, good.number), updatedAt: new Date(NaN) });
    const other = await newValidatedOrder("01012340011");
    bosta.set("6100000011", delivery("6100000011", 30, other.number));
    const summary = await service.sync(tenantId);
    expect(summary.failed).toBeGreaterThanOrEqual(1);
    expect(await orderStatus(other.id)).toBe("shipped");
    expect((await service.getConnection(tenantId, false))!.lastSyncError).toContain("could not be saved");
    bosta.delete("6100000010");
  });

  it("a late Shopify update never replaces a newer courier state", async () => {
    const order = await newValidatedOrder("01012340012");
    const store = new PgOrderStore(pool);
    await client.query("update orders set status = 'delivered' where id = $1", [order.id]);
    expect(await store.updateStatus(tenantId, order.id, "shipped", null, "late", { source: "shopify", at: null, expectedFrom: "allocated" })).toBe(false);
    expect(await orderStatus(order.id)).toBe("delivered");
  });

  it("stores the Bosta key encrypted when the server has a key, and still works", async () => {
    const previous = process.env.OPERIX_SECRETS_KEY;
    process.env.OPERIX_SECRETS_KEY = (await import("node:crypto")).randomBytes(32).toString("base64");
    try {
      await service.saveConnection(tenantId, { apiKey: "real-key" });
      const raw = await client.query<{ api_key: string }>(
        "select api_key from bosta_connections where organization_id = $1", [tenantId]);
      expect(raw.rows[0]!.api_key.startsWith("enc:v1.")).toBe(true);
      expect(await service.getConnection(tenantId, true)).toMatchObject({ hasApiKey: true });
      await expect(service.toShip(tenantId)).resolves.toBeInstanceOf(Array);
      // A secret saved before encryption is upgraded in place and still opens.
      await client.query("update bosta_connections set webhook_secret = 'legacy-plain-secret' where organization_id = $1", [tenantId]);
      const { encryptLegacyColumns } = await import("../src/contexts/integration/connections/legacy");
      // Only this test's business: other test files share the database.
      expect(await encryptLegacyColumns(pool, tenantId)).toBeGreaterThan(0);
      const view = await service.getConnection(tenantId, true);
      expect(view?.webhookSecret).toBe("legacy-plain-secret");
    } finally {
      if (previous === undefined) delete process.env.OPERIX_SECRETS_KEY;
      else process.env.OPERIX_SECRETS_KEY = previous;
    }
  });
});

describe("Bosta reference forms", () => {
  it("names the Shopify order however Bosta stores it", async () => {
    const { referenceNames } = await import("../src/contexts/integration/integrations/bosta/service");
    expect(referenceNames("je-x-store:#1250")).toEqual(expect.arrayContaining(["#1250", "1250"]));
    expect(referenceNames("#1250")).toEqual(expect.arrayContaining(["#1250", "1250"]));
    expect(referenceNames("1250")).toEqual(expect.arrayContaining(["#1250", "1250"]));
    expect(referenceNames("Order 1250")).toEqual(expect.arrayContaining(["#1250"]));
    expect(referenceNames("OP-10012")).toEqual(expect.arrayContaining(["OP-10012"]));
  });
});
