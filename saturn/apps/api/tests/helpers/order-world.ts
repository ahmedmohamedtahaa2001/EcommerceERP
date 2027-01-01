import { randomUUID } from "node:crypto";

import { systemClock } from "@saturn/shared";
import Redis from "ioredis";
import { Client } from "pg";

import { PgProductStore, PgVariantStore } from "../../src/contexts/catalog/catalog/pg-store";
import { PgReservationStore } from "../../src/contexts/inventory/stock/pg-reservation-store";
import { RedisLock } from "../../src/contexts/inventory/stock/redis-lock";
import { ReservationService } from "../../src/contexts/inventory/stock/reservation-service";
import { businessCurrencyReader } from "../../src/contexts/platform/company/business-currency";
import { OrderLifecycleService } from "../../src/contexts/sales/orders/lifecycle-service";
import { PgExceptionStore } from "../../src/contexts/sales/orders/pg-exception-store";
import { PgOrderStore } from "../../src/contexts/sales/orders/pg-store";
import { OrderService } from "../../src/contexts/sales/orders/service";
import { OrderValidationService, type OrderValidationDeps } from "../../src/contexts/sales/orders/validation-service";
import { OperixPool } from "../../src/infrastructure/supabase/pool";

/**
 * One invented business with a warehouse and one product, and the order
 * services on top of it. `orgId` must be a fixed id no other test file uses.
 */
export async function orderWorld(orgId: string) {
  const connectionString = process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
  const pool = new OperixPool({ connectionString });
  const client = new Client({ connectionString });
  const redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 1 });
  await client.connect();

  const wipe = async () => {
    await client.query("delete from stock_movements where organization_id = $1", [orgId]);
    await client.query("delete from organizations where id = $1", [orgId]);
  };
  await wipe();
  await client.query("insert into organizations (id, slug, name) values ($1, $2, $2)", [orgId, `world-${orgId.slice(-6)}`]);
  const locationId = randomUUID();
  await client.query("insert into locations (id, organization_id, type, name) values ($1, $2, 'warehouse', 'World WH')", [locationId, orgId]);

  /** A product on sale with `onHand` units in the warehouse. */
  async function product(sku: string, onHand = 20, priceMinor = 1000) {
    const { rows } = await client.query<{ id: string }>(
      `with p as (insert into products (organization_id, kind, name_ar, name_en, status) values ($1, 'simple', 'منتج', $2, 'active') returning id)
       insert into variants (organization_id, product_id, sku, price_minor, currency) select $1, id, $2, $3, 'EGP' from p returning id`, [orgId, sku, priceMinor]);
    await client.query("insert into stock_balances (organization_id, variant_id, location_id, bucket, quantity) values ($1, $2, $3, 'on_hand', $4)", [orgId, rows[0]!.id, locationId, onHand]);
    return rows[0]!.id;
  }

  const store = new PgOrderStore(pool);
  const variants = new PgVariantStore(pool);
  const reservationDeps = {
    store: new PgReservationStore(pool), lock: new RedisLock(redis), clock: systemClock,
  };
  const reservations = new ReservationService(reservationDeps);
  const orders = new OrderService({ store, variants, businessCurrency: businessCurrencyReader(pool) });
  const validationDeps: OrderValidationDeps = {
    store, exceptions: new PgExceptionStore(pool), variants, products: new PgProductStore(pool), reservations, clock: systemClock,
  };
  const validation = new OrderValidationService(validationDeps);
  const lifecycle = new OrderLifecycleService({ store, stock: reservations });

  return {
    orgId, pool, client, redis, locationId, store, reservations, orders, validation, validationDeps, lifecycle, product,
    /** The same checking, with something happening just before the order is moved and its stock held. */
    checkingAfter(first: () => Promise<unknown>) {
      let done = false;
      const inner = Object.assign(Object.create(store) as typeof store, {
        updateStatus: async (...args: Parameters<typeof store.updateStatus>) => {
          if (!done) { done = true; await first(); }
          return store.updateStatus(...args);
        },
      });
      return new OrderValidationService({ ...validationDeps, store: inner });
    },
    async order(sku: string, over: Record<string, unknown> = {}) {
      const { result } = await orders.createOrder(orgId, randomUUID(), {
        customer: { phone: `010${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}` },
        address: { line1: "1 Invented St", governorate: "Giza" },
        lines: [{ sku, quantity: 2, unitPriceMinor: 1000, currency: "EGP" }],
        payment: { method: "cod" }, ...over,
      });
      return result.order.id;
    },
    /** [units on hand, units reserved] of one product. */
    async stock(sku: string): Promise<[number, number]> {
      const { rows } = await client.query<{ bucket: string; q: number }>(
        `select b.bucket, sum(b.quantity)::int as q from stock_balances b join variants v on v.id = b.variant_id
          where b.organization_id = $1 and v.sku = $2 group by 1`, [orgId, sku]);
      const of = (bucket: string) => rows.find((r) => r.bucket === bucket)?.q ?? 0;
      return [of("on_hand"), of("reserved")];
    },
    async status(id: string) {
      return (await client.query<{ status: string }>("select status from orders where id = $1", [id])).rows[0]!.status;
    },
    async close() {
      await wipe();
      await client.end();
      await pool.end();
      redis.disconnect();
    },
  };
}
export type OrderWorld = Awaited<ReturnType<typeof orderWorld>>;
