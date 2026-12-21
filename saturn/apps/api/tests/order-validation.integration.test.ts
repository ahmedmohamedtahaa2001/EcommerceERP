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
const tenantA = "00000000-0000-4000-8000-000000001201";

const pool = new OperixPool({ connectionString: databaseUrl });
const client = new Client({ connectionString: databaseUrl });
let redis: Redis;
let orderService: OrderService;
let validationService: OrderValidationService;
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

describe.skipIf(!runDbTests)(
  "Order validation pipeline against Postgres",
  () => {
    beforeAll(async () => {
      await client.connect();
      redis = new Redis(redisUrl, { maxRetriesPerRequest: 1 });
      await cleanup();
      await client.query("delete from organizations where id = $1", [tenantA]);
      await client.query(
        "insert into organizations (id, slug, name) values ($1, 'order-validation-a', 'Order Validation A')",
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
       values ($1, (select id from variants where organization_id = $1 and sku = $2), $3, 'on_hand', 5)`,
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
    });

    afterAll(async () => {
      await cleanup();
      await client.query("delete from organizations where id = $1", [tenantA]);
      await client.end();
      await pool.end();
      redis.disconnect();
    });

    async function createOrder(overrides: Record<string, unknown> = {}) {
      const { result } = await orderService.createOrder(tenantA, randomUUID(), {
        customer: { phone: "01012345678" },
        address: { line1: "1 Test St", governorate: "Giza" },
        lines: [{ sku, quantity: 2, unitPriceMinor: 1000, currency: "EGP" }],
        payment: { method: "cod" },
        ...overrides,
      });
      return result;
    }

    it("validates a clean order: status -> validated, no exception", async () => {
      const order = await createOrder();
      const result = await validationService.validate(
        tenantA,
        order.order.id,
        locationId,
        null,
      );

      expect(result).toEqual({
        status: "validated",
        reasonCode: null,
        exceptionId: null,
      });

      const stored = await client.query<{ status: string }>(
        "select status from orders where id = $1",
        [order.order.id],
      );
      expect(stored.rows[0]?.status).toBe("validated");

      // Stock was actually reserved, not just checked.
      const reservationCount = await client.query<{ count: string }>(
        "select count(*) from stock_reservations where organization_id = $1 and status = 'active'",
        [tenantA],
      );
      expect(Number(reservationCount.rows[0]?.count)).toBeGreaterThanOrEqual(1);
    });

    it("ADDRESS_INCOMPLETE: unresolvable governorate holds the order with an exception", async () => {
      const order = await createOrder({
        address: { line1: "1 Test St", governorate: "Nowhereland" },
      });
      const result = await validationService.validate(
        tenantA,
        order.order.id,
        locationId,
        null,
      );

      expect(result.status).toBe("on_hold");
      expect(result.reasonCode).toBe("ADDRESS_INCOMPLETE");
      expect(result.exceptionId).not.toBeNull();

      const exceptionRow = await client.query<{ reason_code: string }>(
        "select reason_code from exceptions where id = $1",
        [result.exceptionId],
      );
      expect(exceptionRow.rows[0]?.reason_code).toBe("ADDRESS_INCOMPLETE");
    });

    it("INSUFFICIENT_STOCK: requesting more than available holds the order and releases any partial reservation", async () => {
      const order = await createOrder({
        lines: [{ sku, quantity: 999, unitPriceMinor: 1000, currency: "EGP" }],
      });
      const result = await validationService.validate(
        tenantA,
        order.order.id,
        locationId,
        null,
      );

      expect(result.status).toBe("on_hold");
      expect(result.reasonCode).toBe("INSUFFICIENT_STOCK");

      const activeReservations = await client.query<{ count: string }>(
        `select count(*) from stock_reservations
        where organization_id = $1 and status = 'active'
          and quantity = 999`,
        [tenantA],
      );
      expect(Number(activeReservations.rows[0]?.count)).toBe(0);
    });

    it("validating an already on_hold order moves it back to validated when the problem is fixed", async () => {
      const order = await createOrder({
        lines: [{ sku, quantity: 999, unitPriceMinor: 1000, currency: "EGP" }],
      });
      const first = await validationService.validate(
        tenantA,
        order.order.id,
        locationId,
        null,
      );
      expect(first.status).toBe("on_hold");

      await client.query(
        `update order_lines set quantity = 1 where order_id = $1`,
        [order.order.id],
      );
      const second = await validationService.validate(
        tenantA,
        order.order.id,
        locationId,
        null,
      );
      expect(second.status).toBe("validated");

      // The hold's problem is closed by the successful validation, not left open.
      const { rows } = await client.query<{ status: string; resolution: string | null }>(
        "select status, resolution from exceptions where id = $1",
        [first.exceptionId],
      );
      expect(rows[0]).toEqual({ status: "resolved", resolution: "auto: order validated" });
    });

    it("PRODUCT_NOT_ACTIVE: a draft or archived product can't be sold", async () => {
      const draftSku = `DRAFT-${randomUUID().slice(0, 6)}`;
      const { rows } = await client.query<{ id: string }>(
        `insert into products (organization_id, name_ar, name_en, status)
         values ($1, 'مسودة', 'Draft', 'draft') returning id`,
        [tenantA],
      );
      await client.query(
        "insert into variants (organization_id, product_id, sku, price_minor, currency) values ($1, $2, $3, 1000, 'EGP')",
        [tenantA, rows[0]!.id, draftSku],
      );
      const order = await createOrder({
        lines: [{ sku: draftSku, quantity: 1, unitPriceMinor: 1000, currency: "EGP" }],
      });
      const result = await validationService.validate(tenantA, order.order.id, locationId, null);
      expect(result.status).toBe("on_hold");
      expect(result.reasonCode).toBe("PRODUCT_NOT_ACTIVE");
    });
  },
);
