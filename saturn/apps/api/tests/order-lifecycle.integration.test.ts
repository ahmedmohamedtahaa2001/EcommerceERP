import { OperixPool } from "../src/infrastructure/supabase/pool";
import { randomUUID } from "node:crypto";

import { systemClock } from "@saturn/shared";
import Redis from "ioredis";
import { Client} from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PgProductStore, PgVariantStore } from "../src/contexts/catalog/catalog/pg-store";
import { PgExceptionStore } from "../src/contexts/sales/orders/pg-exception-store";
import { PgOrderStore } from "../src/contexts/sales/orders/pg-store";
import { OrderService } from "../src/contexts/sales/orders/service";
import { OrderValidationService } from "../src/contexts/sales/orders/validation-service";
import {
  InvalidOrderTransitionError,
  OrderLifecycleService,
  ShipmentRequiredError,
} from "../src/contexts/sales/orders/lifecycle-service";
import { PgShipmentStore } from "../src/contexts/fulfillment/shipments/pg-store";
import { OrderValidationError } from "../src/contexts/sales/orders/errors";
import {
  PgReservationBalanceReader,
  PgReservationStore,
} from "../src/contexts/inventory/stock/pg-reservation-store";
import { PgStockStore } from "../src/contexts/inventory/stock/pg-store";
import { RedisLock } from "../src/contexts/inventory/stock/redis-lock";
import { ReservationService } from "../src/contexts/inventory/stock/reservation-service";
import { StockService } from "../src/contexts/inventory/stock/service";
import { businessCurrencyReader } from "../src/contexts/platform/company/business-currency";

const databaseUrl =
  process.env.DATABASE_URL ??
  "postgres://saturn:saturn@localhost:5432/saturn";
const redisUrl = process.env.REDIS_URL ?? "redis://localhost:6379";
const runDbTests = process.env.RUN_DB_TESTS === "1";

// Distinct from the other integration suites so parallel workers never
// clobber each other's fixture tenants.
const tenantA = "00000000-0000-4000-8000-000000001203";

const pool = new OperixPool({ connectionString: databaseUrl });
const client = new Client({ connectionString: databaseUrl });
let redis: Redis;
let orderService: OrderService;
let validationService: OrderValidationService;
let lifecycle: OrderLifecycleService;
let reservations: ReservationService;
let locationId: string;
let sku: string;

async function cleanup() {
  await client.query("delete from exceptions where organization_id = $1", [tenantA]);
  await client.query("delete from stock_reservations where organization_id = $1", [
    tenantA,
  ]);
  await client.query("delete from stock_movements where organization_id = $1", [
    tenantA,
  ]);
  await client.query("delete from stock_balances where organization_id = $1", [
    tenantA,
  ]);
  await client.query("delete from order_lines where organization_id = $1", [tenantA]);
  await client.query("delete from payments where organization_id = $1", [tenantA]);
  await client.query("delete from orders where organization_id = $1", [tenantA]);
  await client.query("delete from order_number_counters where organization_id = $1", [
    tenantA,
  ]);
  await client.query("delete from addresses where organization_id = $1", [tenantA]);
  await client.query("delete from customers where organization_id = $1", [tenantA]);
  await client.query("delete from locations where organization_id = $1", [tenantA]);
  await client.query("delete from variants where organization_id = $1", [tenantA]);
  await client.query("delete from products where organization_id = $1", [tenantA]);
}

describe.skipIf(!runDbTests)("Order lifecycle against Postgres", () => {
  beforeAll(async () => {
    await client.connect();
    redis = new Redis(redisUrl, { maxRetriesPerRequest: 1 });
    await cleanup();
    await client.query("delete from organizations where id = $1", [tenantA]);
    await client.query(
      "insert into organizations (id, slug, name) values ($1, 'order-lifecycle-a', 'Order Lifecycle A')",
      [tenantA],
    );

    const productId = randomUUID();
    await client.query(
      `insert into products (id, organization_id, kind, name_ar, name_en, status)
       values ($1, $2, 'simple', 'منتج', 'Product', 'active')`,
      [productId, tenantA],
    );
    sku = "VALIDATE-" + Date.now();
    await client.query(
      `insert into variants (id, organization_id, product_id, sku, price_minor, currency) values ($1, $2, $3, $4, 1000, 'EGP')`,
      [randomUUID(), tenantA, productId, sku],
    );
    locationId = randomUUID();
    await client.query(
      `insert into locations (id, organization_id, type, name) values ($1, $2, 'warehouse', 'Validation WH')`,
      [locationId, tenantA],
    );
    await client.query(
      `insert into stock_balances (organization_id, variant_id, location_id, bucket, quantity)
       values ($1, (select id from variants where organization_id = $1 and sku = $2), $3, 'on_hand', 20)`,
      [tenantA, sku, locationId],
    );

    const stockStore = new PgStockStore(pool);
    const stock = new StockService({ store: stockStore, clock: systemClock });
    reservations = new ReservationService({
      store: new PgReservationStore(pool),
      balances: new PgReservationBalanceReader(pool),
      movements: stock,
      lock: new RedisLock(redis),
      clock: systemClock,
    });
    const orderStore = new PgOrderStore(pool);
    orderService = new OrderService({
      store: orderStore,
      variants: new PgVariantStore(pool), businessCurrency: businessCurrencyReader(pool),
    });
    validationService = new OrderValidationService({
      store: orderStore,
      exceptions: new PgExceptionStore(pool),
      variants: new PgVariantStore(pool),
      products: new PgProductStore(pool),
      reservations,
      clock: systemClock,
    });
    lifecycle = new OrderLifecycleService({
      store: orderStore,
      stock: reservations,
    });
  });

  afterAll(async () => {
    await cleanup();
    await client.query("delete from organizations where id = $1", [tenantA]);
    await client.end();
    await pool.end();
    redis.disconnect();
  });

  async function createOrder() {
    const { result } = await orderService.createOrder(tenantA, randomUUID(), {
      customer: { phone: "01012345678" },
      address: { line1: "1 Test St", governorate: "Giza" },
      lines: [{ sku, quantity: 2, unitPriceMinor: 1000, currency: "EGP" }],
      payment: { method: "cod" },
    });
    return result.order.id;
  }

  async function reservedBalance(): Promise<number> {
    const r = await client.query<{ quantity: number }>(
      `select quantity from stock_balances
          where organization_id = $1 and location_id = $2 and bucket = 'reserved'`,
      [tenantA, locationId],
    );
    return r.rows[0]?.quantity ?? 0;
  }

  async function status(orderId: string): Promise<string> {
    const r = await client.query<{ status: string }>(
      `select status from orders where id = $1`,
      [orderId],
    );
    return r.rows[0]!.status;
  }

  describe("stock of an order that leaves", () => {
    const onHand = async () => (await client.query<{ q: number }>("select sum(quantity)::int as q from stock_balances where organization_id = $1 and bucket = 'on_hand'", [tenantA])).rows[0]!.q;
    const leftHeld = async (id: string) => (await client.query("select 1 from stock_reservations where order_id = $1 and status = 'active'", [id])).rowCount;
    /** The order is shipped, and its stock could not be taken: the server stopped in between. */
    async function halfShipped(source: string | null) {
      const id = await createOrder();
      await validationService.validate(tenantA, id, locationId, null);
      await client.query("update orders set status = 'shipped' where id = $1", [id]);
      await client.query(
        `insert into order_events (organization_id, order_id, event_type, from_status, to_status, source, recorded_at)
         values ($1, $2, 'status_changed', 'label_created', 'shipped', $3, now() - interval '10 minutes')`, [tenantA, id, source]);
      return id;
    }

    it("is freed later when the order was cancelled and the server stopped before freeing it", async () => {
      const id = await createOrder();
      await validationService.validate(tenantA, id, locationId, null);
      const [reserved, stock] = [await reservedBalance(), await onHand()];
      await client.query("update orders set status = 'cancelled' where id = $1", [id]);
      await client.query(
        `insert into order_events (organization_id, order_id, event_type, from_status, to_status, recorded_at)
         values ($1, $2, 'status_changed', 'validated', 'cancelled', now() - interval '10 minutes')`, [tenantA, id]);
      await reservations.finishShipped();
      expect([await reservedBalance(), await onHand(), await leftHeld(id)]).toEqual([reserved - 2, stock, 0]);
    });

    it("goes completely or not at all", async () => {
      const id = await halfShipped(null);
      const [reserved, stock] = [await reservedBalance(), await onHand()];
      await client.query("alter table stock_movements add constraint ship_test_stop check (reference <> '" + id + "') not valid");
      try {
        await expect(reservations.fulfillForOrder(tenantA, id, null)).rejects.toThrow(/ship_test_stop/);
      } finally {
        await client.query("alter table stock_movements drop constraint ship_test_stop");
      }
      expect([await reservedBalance(), await onHand(), await leftHeld(id)]).toEqual([reserved, stock, 1]);
      expect(await reservations.fulfillForOrder(tenantA, id, null)).toBe(1);
      expect([await reservedBalance(), await onHand(), await leftHeld(id)]).toEqual([reserved - 2, stock - 2, 0]);
      expect(await reservations.fulfillForOrder(tenantA, id, null)).toBe(0);
      expect(await onHand()).toBe(stock - 2);
    });

    it("is refused for an order that has not left", async () => {
      const id = await createOrder();
      await validationService.validate(tenantA, id, locationId, null);
      await expect(reservations.fulfillForOrder(tenantA, id, null)).rejects.toThrow(/has not been shipped/);
      expect(await leftHeld(id)).toBe(1);
      await reservations.releaseForOrder(tenantA, id, null);
    });

    it("is only freed when Shopify's lower number is already here", async () => {
      const id = await halfShipped("carrier");
      const stock = await onHand();
      await client.query(`insert into shopify_order_imports (organization_id, shopify_order_id, order_id, status, shopify_status, payload) values ($1, '77001', $2, 'imported', 'fulfilled', '{}')`, [tenantA, id]);
      await client.query(
        `with m as (insert into stock_movements (organization_id, variant_id, location_id, bucket, delta, reason, reference, actor_type)
                    select organization_id, variant_id, location_id, 'on_hand', -quantity, 'CORRECTION', 'shopify-stock-sync', 'system'
                      from stock_reservations where order_id = $1 and status = 'active' returning variant_id, location_id, delta)
         update stock_balances b set quantity = b.quantity + m.delta from m
          where b.variant_id = m.variant_id and b.location_id = m.location_id and b.bucket = 'on_hand'`, [id]);
      await client.query("insert into shopify_connections (organization_id, shop_domain, webhook_secret, active) values ($1, 'both.myshopify.com', '', true) on conflict do nothing", [tenantA]);
      await reservations.finishShipped();
      expect([await onHand(), await leftHeld(id)]).toEqual([stock - 2, 0]);
      // Merged both ways, that lower number was somebody else's sale: this order still takes its own.
      await client.query("update stock_reservations set status = 'active', released_at = null where order_id = $1", [id]);
      await client.query("update stock_balances set quantity = quantity + 2 where organization_id = $1 and bucket = 'reserved' and variant_id = (select variant_id from stock_reservations where order_id = $2)", [tenantA, id]);
      await reservations.finishShipped(undefined, (shop) => shop === "both.myshopify.com");
      expect([await onHand(), await leftHeld(id)]).toEqual([stock - 4, 0]);
      await client.query("delete from shopify_connections where organization_id = $1", [tenantA]);
    });

    it("is put right later: taken when it left here, only freed when Shopify sent it, untouched when old", async () => {
      const here = await halfShipped("carrier");
      const there = await halfShipped("shopify");
      const old = await halfShipped("carrier");
      await client.query("update order_events set recorded_at = now() - interval '3 days' where order_id = $1", [old]);
      const stock = await onHand();
      const problems: unknown[] = [];
      expect(await reservations.finishShipped((_t, e) => problems.push(e))).toBeGreaterThanOrEqual(2);
      expect(problems).toEqual([]);
      expect(await onHand()).toBe(stock - 2);
      expect([await leftHeld(here), await leftHeld(there), await leftHeld(old)]).toEqual([0, 0, 1]);
      await reservations.releaseForOrder(tenantA, old, null);
    });
  });

  it("confirms a validated order and cancelling it gives the reserved stock back", async () => {
    const orderId = await createOrder();
    const before = await reservedBalance();
    await validationService.validate(tenantA, orderId, locationId, null);
    expect(await reservedBalance()).toBe(before + 2);

    const confirmed = await lifecycle.transition(
      tenantA,
      orderId,
      "confirmed",
      null,
    );
    expect(confirmed).toMatchObject({
      from: "validated",
      to: "confirmed",
      releasedReservations: 0,
    });

    const cancelled = await lifecycle.transition(
      tenantA,
      orderId,
      "cancelled",
      null,
      "Customer asked to cancel",
    );
    expect(cancelled.releasedReservations).toBe(1);
    expect(await status(orderId)).toBe("cancelled");
    expect(await reservedBalance()).toBe(before);

    const event = await client.query<{
      to_status: string;
      note: string | null;
    }>(
      `select to_status, note from order_events where order_id = $1 order by created_at desc limit 1`,
      [orderId],
    );
    expect(event.rows[0]).toEqual({
      to_status: "cancelled",
      note: "Customer asked to cancel",
    });
  });

  it("refuses a move the state machine does not allow", async () => {
    const orderId = await createOrder();
    await expect(
      lifecycle.transition(tenantA, orderId, "delivered", null),
    ).rejects.toBeInstanceOf(InvalidOrderTransitionError);
    expect(await status(orderId)).toBe("pending");
  });

  it("sends validation through its own action and rejects unknown statuses", async () => {
    const orderId = await createOrder();
    await expect(
      lifecycle.transition(tenantA, orderId, "validated", null),
    ).rejects.toBeInstanceOf(OrderValidationError);
    await expect(
      lifecycle.transition(tenantA, orderId, "teleported", null),
    ).rejects.toBeInstanceOf(OrderValidationError);
  });

  it("walks an order all the way to closed", async () => {
    const orderId = await createOrder();
    await validationService.validate(tenantA, orderId, locationId, null);
    for (const to of [
      "confirmed",
      "allocated",
      "label_created",
      "shipped",
      "out_for_delivery",
      "delivered",
      "closed",
    ]) {
      await lifecycle.transition(tenantA, orderId, to, null);
    }
    expect(await status(orderId)).toBe("closed");
  });

  it("takes shipped units off on-hand and out of reserved", async () => {
    const onHand = async () =>
      (
        await client.query<{ quantity: number }>(
          `select quantity from stock_balances where organization_id = $1 and location_id = $2 and bucket = 'on_hand'`,
          [tenantA, locationId],
        )
      ).rows[0]!.quantity;
    const orderId = await createOrder();
    const onHandBefore = await onHand();
    const reservedBefore = await reservedBalance();
    await validationService.validate(tenantA, orderId, locationId, null);
    for (const to of ["confirmed", "allocated", "label_created"]) {
      await lifecycle.transition(tenantA, orderId, to, null);
    }
    const shipped = await lifecycle.transition(
      tenantA,
      orderId,
      "shipped",
      null,
    );
    expect(shipped.shippedReservations).toBe(1);
    expect(await onHand()).toBe(onHandBefore - 2);
    expect(await reservedBalance()).toBe(reservedBefore);
  });

  it("refuses 'label created' until a real shipment exists, as the app is wired", async () => {
    const shipmentStore = new PgShipmentStore(pool);
    const guarded = new OrderLifecycleService({
      store: new PgOrderStore(pool),
      stock: { releaseForOrder: async () => 0, fulfillForOrder: async () => 0 },
      shipments: {
        hasShipment: async (tenantId, orderId) =>
          (await shipmentStore.list(tenantId, { orderId, limit: 1 })).length > 0,
      },
    });
    const orderId = await createOrder();
    await validationService.validate(tenantA, orderId, locationId, null);
    for (const to of ["confirmed", "allocated"]) {
      await guarded.transition(tenantA, orderId, to, null);
    }
    await expect(guarded.transition(tenantA, orderId, "label_created", null)).rejects.toBeInstanceOf(
      ShipmentRequiredError,
    );
    expect(await status(orderId)).toBe("allocated");

    await shipmentStore.create(tenantA, {
      orderId,
      sequence: 1,
      carrier: "bosta",
      carrierShipmentId: "BOSTA-1",
      trackingNumber: "5141234567",
      status: "label_created",
      serviceLevel: null,
      labelUrl: null,
    });
    await guarded.transition(tenantA, orderId, "label_created", null);
    expect(await status(orderId)).toBe("label_created");
  });
});
