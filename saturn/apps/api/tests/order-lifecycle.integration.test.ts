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
    const reservations = new ReservationService({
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
