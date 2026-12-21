import { OperixPool } from "../src/infrastructure/supabase/pool";
import { randomUUID } from "node:crypto";

import { systemClock } from "@saturn/shared";
import { Client} from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PgVariantStore } from "../src/contexts/catalog/catalog/pg-store";
import { DuplicateDetectionService } from "../src/contexts/sales/orders/duplicate-detection-service";
import {
  ExceptionAlreadyResolvedError,
  NotADuplicateExceptionError,
} from "../src/contexts/sales/orders/duplicate-errors";
import { PgExceptionStore } from "../src/contexts/sales/orders/pg-exception-store";
import { PgOrderStore } from "../src/contexts/sales/orders/pg-store";
import { OrderService } from "../src/contexts/sales/orders/service";
import { businessCurrencyReader } from "../src/contexts/platform/company/business-currency";

const databaseUrl =
  process.env.DATABASE_URL ??
  "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";

// Distinct from the other integration suites so parallel workers never
// clobber each other's fixture tenants.
const tenantA = "00000000-0000-4000-8000-000000001301";

const pool = new OperixPool({ connectionString: databaseUrl });
const client = new Client({ connectionString: databaseUrl });
let orderStore: PgOrderStore;
let exceptionStore: PgExceptionStore;
let duplicateDetection: DuplicateDetectionService;
let orderServiceWithDetection: OrderService;
let sku: string;
let sku2: string;

async function cleanup() {
  await client.query("delete from exceptions where organization_id = $1", [tenantA]);
  await client.query("delete from order_lines where organization_id = $1", [tenantA]);
  await client.query("delete from payments where organization_id = $1", [tenantA]);
  await client.query("delete from orders where organization_id = $1", [tenantA]);
  await client.query("delete from order_number_counters where organization_id = $1", [
    tenantA,
  ]);
  await client.query("delete from addresses where organization_id = $1", [tenantA]);
  await client.query("delete from customers where organization_id = $1", [tenantA]);
  await client.query("delete from variants where organization_id = $1", [tenantA]);
  await client.query("delete from products where organization_id = $1", [tenantA]);
}

describe.skipIf(!runDbTests)(
  "Order duplicate detection against Postgres",
  () => {
    beforeAll(async () => {
      await client.connect();
      await cleanup();
      await client.query("delete from organizations where id = $1", [tenantA]);
      await client.query(
        "insert into organizations (id, slug, name) values ($1, 'dup-detect-a', 'Dup Detect A')",
        [tenantA],
      );

      const productId = randomUUID();
      await client.query(
        `insert into products (id, organization_id, kind, name_ar, name_en)
       values ($1, $2, 'simple', 'منتج', 'Product')`,
        [productId, tenantA],
      );
      sku = "DUP-A-" + Date.now();
      sku2 = "DUP-B-" + Date.now();
      await client.query(
        `insert into variants (id, organization_id, product_id, sku, price_minor, currency) values ($1, $2, $3, $4, 1000, 'EGP'), ($5, $2, $3, $6, 1000, 'EGP')`,
        [randomUUID(), tenantA, productId, sku, randomUUID(), sku2],
      );

      orderStore = new PgOrderStore(pool);
      exceptionStore = new PgExceptionStore(pool);
      duplicateDetection = new DuplicateDetectionService(
        orderStore,
        exceptionStore,
        systemClock,
      );
      orderServiceWithDetection = new OrderService({
        store: orderStore,
        variants: new PgVariantStore(pool), businessCurrency: businessCurrencyReader(pool),
        duplicateDetection,
      });
    });

    afterAll(async () => {
      await cleanup();
      await client.query("delete from organizations where id = $1", [tenantA]);
      await client.end();
      await pool.end();
    });

    async function placeOrder(overrides: Record<string, unknown> = {}) {
      const { result, duplicate } = await orderServiceWithDetection.createOrder(
        tenantA,
        randomUUID(),
        {
          customer: { phone: "01012345678" },
          address: { line1: "1 Test St", governorate: "Giza" },
          lines: [{ sku, quantity: 1, unitPriceMinor: 1000, currency: "EGP" }],
          payment: { method: "cod" },
          ...overrides,
        },
      );
      return { result, duplicate };
    }

    it("flags a second order with the same phone and same SKU set as a suspected duplicate", async () => {
      const first = await placeOrder();
      expect(first.duplicate).toBeNull();

      const second = await placeOrder();
      expect(second.duplicate).not.toBeNull();
      expect(second.duplicate?.duplicateOfOrderId).toBe(first.result.order.id);
      expect(second.duplicate?.matchType).toBe("sku_set");

      // Both orders exist — never auto-merged.
      const countResult = await client.query<{ count: string }>(
        "select count(*) from orders where organization_id = $1 and customer_id = $2",
        [tenantA, first.result.order.customerId],
      );
      expect(Number(countResult.rows[0]?.count)).toBe(2);

      const exceptionRow = await client.query<{
        reason_code: string;
        status: string;
      }>("select reason_code, status from exceptions where id = $1", [
        second.duplicate!.exceptionId,
      ]);
      expect(exceptionRow.rows[0]).toMatchObject({
        reason_code: "DUPLICATE_SUSPECTED",
        status: "open",
      });
    });

    it("does NOT flag an order with a different SKU set for the same customer", async () => {
      await placeOrder({ customer: { phone: "01099988877" } });
      const different = await placeOrder({
        customer: { phone: "01099988877" },
        lines: [
          { sku: sku2, quantity: 1, unitPriceMinor: 1000, currency: "EGP" },
        ],
      });
      expect(different.duplicate).toBeNull();
    });

    it("never creates the same external order twice (same channel + external id), even with different lines", async () => {
      // Since 20261209000100 the database refuses a second order with the
      // same (business, channel, external_order_id): a race or resend cannot
      // create it twice, so there is nothing left to flag as a duplicate.
      const first = await placeOrder({
        customer: { phone: "01077788899" },
        channel: "shopify",
        externalOrderId: "SHOPIFY-1001",
      });
      await expect(
        placeOrder({
          customer: { phone: "01077788899" },
          channel: "shopify",
          externalOrderId: "SHOPIFY-1001",
          lines: [
            { sku: sku2, quantity: 1, unitPriceMinor: 1000, currency: "EGP" },
          ],
        }),
      ).rejects.toThrow(/orders_tenant_channel_external_key/);
      const count = await client.query<{ n: number }>(
        `select count(*)::int as n from orders where organization_id = $1 and channel = 'shopify' and external_order_id = 'SHOPIFY-1001'`,
        [tenantA],
      );
      expect(count.rows[0]!.n).toBe(1);
      expect(first.result.order.id).toBeTruthy();
    });

    it("review: accept keeps both orders and just resolves the exception", async () => {
      const first = await placeOrder({ customer: { phone: "01066655544" } });
      const second = await placeOrder({ customer: { phone: "01066655544" } });
      const exceptionId = second.duplicate!.exceptionId;

      const review = await duplicateDetection.review(
        tenantA,
        exceptionId,
        "accept",
      );
      expect(review).toEqual({ action: "accept", cancelledOrderId: null });

      const orderStatus = await client.query<{ status: string }>(
        "select status from orders where id = $1",
        [second.result.order.id],
      );
      expect(orderStatus.rows[0]?.status).toBe("pending");

      const exceptionRow = await client.query<{ status: string }>(
        "select status from exceptions where id = $1",
        [exceptionId],
      );
      expect(exceptionRow.rows[0]?.status).toBe("resolved");
      void first;
    });

    it("review: merge cancels the flagged (newer) order", async () => {
      await placeOrder({ customer: { phone: "01055544433" } });
      const second = await placeOrder({ customer: { phone: "01055544433" } });
      const exceptionId = second.duplicate!.exceptionId;

      const review = await duplicateDetection.review(
        tenantA,
        exceptionId,
        "merge",
      );
      expect(review).toEqual({
        action: "merge",
        cancelledOrderId: second.result.order.id,
      });

      const orderStatus = await client.query<{ status: string }>(
        "select status from orders where id = $1",
        [second.result.order.id],
      );
      expect(orderStatus.rows[0]?.status).toBe("cancelled");
    });

    it("review: rejects reviewing the same exception twice", async () => {
      await placeOrder({ customer: { phone: "01044433322" } });
      const second = await placeOrder({ customer: { phone: "01044433322" } });
      const exceptionId = second.duplicate!.exceptionId;

      await duplicateDetection.review(tenantA, exceptionId, "accept");
      await expect(
        duplicateDetection.review(tenantA, exceptionId, "accept"),
      ).rejects.toThrow(ExceptionAlreadyResolvedError);
    });

    it("review: rejects reviewing a non-duplicate exception as a duplicate", async () => {
      const exception = await exceptionStore.create(
        tenantA,
        (await placeOrder({ customer: { phone: "01033322211" } })).result.order
          .id,
        "ADDRESS_INCOMPLETE",
        new Date(Date.now() + 24 * 60 * 60 * 1000),
      );

      await expect(
        duplicateDetection.review(tenantA, exception.id, "accept"),
      ).rejects.toThrow(NotADuplicateExceptionError);
    });
  },
);
