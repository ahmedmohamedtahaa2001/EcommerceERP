import { OperixPool } from "../src/infrastructure/supabase/pool";
import { randomUUID } from "node:crypto";

import { Client} from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  IdempotencyConflictError,
  IdempotencyKeyRequiredError,
  UnknownSkuError,
} from "../src/contexts/sales/orders/errors";
import { PgOrderStore } from "../src/contexts/sales/orders/pg-store";
import { OrderService } from "../src/contexts/sales/orders/service";
import { PgVariantStore } from "../src/contexts/catalog/catalog/pg-store";
import { businessCurrencyReader } from "../src/contexts/platform/company/business-currency";

const databaseUrl =
  process.env.DATABASE_URL ??
  "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";

// Distinct from the other integration suites so parallel workers never
// clobber each other's fixture tenants.
const tenantA = "00000000-0000-4000-8000-000000001101";

const pool = new OperixPool({ connectionString: databaseUrl });
const client = new Client({ connectionString: databaseUrl });
const service = new OrderService({
  store: new PgOrderStore(pool),
  variants: new PgVariantStore(pool), businessCurrency: businessCurrencyReader(pool),
});

let sku: string;

function samplePayload(overrides: Record<string, unknown> = {}) {
  return {
    customer: { phone: "01012345678", fullName: "Test Customer" },
    address: { line1: "12 Test St", governorate: "Giza" },
    lines: [{ sku, quantity: 2, unitPriceMinor: 15000, currency: "EGP" }],
    payment: { method: "cod" },
    ...overrides,
  };
}

describe.skipIf(!runDbTests)("Order intake against Postgres", () => {
  beforeAll(async () => {
    await client.connect();
    await client.query("delete from order_lines where organization_id = $1", [
      tenantA,
    ]);
    await client.query("delete from payments where organization_id = $1", [tenantA]);
    await client.query("delete from orders where organization_id = $1", [tenantA]);
    await client.query(
      "delete from order_number_counters where organization_id = $1",
      [tenantA],
    );
    await client.query("delete from addresses where organization_id = $1", [tenantA]);
    await client.query("delete from customers where organization_id = $1", [tenantA]);
    await client.query("delete from variants where organization_id = $1", [tenantA]);
    await client.query("delete from products where organization_id = $1", [tenantA]);
    await client.query("delete from organizations where id = $1", [tenantA]);
    await client.query(
      "insert into organizations (id, slug, name) values ($1, 'orders-a', 'Orders Tenant A')",
      [tenantA],
    );

    const productId = randomUUID();
    await client.query(
      `insert into products (id, organization_id, kind, name_ar, name_en)
       values ($1, $2, 'simple', 'منتج', 'Product')`,
      [productId, tenantA],
    );
    sku = "ORDER-TEST-" + Date.now();
    await client.query(
      `insert into variants (id, organization_id, product_id, sku, price_minor, currency) values ($1, $2, $3, $4, 15000, 'EGP')`,
      [randomUUID(), tenantA, productId, sku],
    );
  });

  afterAll(async () => {
    await client.query("delete from order_lines where organization_id = $1", [
      tenantA,
    ]);
    await client.query("delete from payments where organization_id = $1", [tenantA]);
    await client.query("delete from orders where organization_id = $1", [tenantA]);
    await client.query(
      "delete from order_number_counters where organization_id = $1",
      [tenantA],
    );
    await client.query("delete from addresses where organization_id = $1", [tenantA]);
    await client.query("delete from customers where organization_id = $1", [tenantA]);
    await client.query("delete from variants where organization_id = $1", [tenantA]);
    await client.query("delete from products where organization_id = $1", [tenantA]);
    await client.query("delete from organizations where id = $1", [tenantA]);
    await client.end();
    await pool.end();
  });

  it("requires an Idempotency-Key", async () => {
    await expect(
      service.createOrder(tenantA, undefined, samplePayload()),
    ).rejects.toThrow(IdempotencyKeyRequiredError);
  });

  it("rejects an order line referencing an unknown sku", async () => {
    await expect(
      service.createOrder(
        tenantA,
        randomUUID(),
        samplePayload({
          lines: [
            {
              sku: "NOPE-SKU",
              quantity: 1,
              unitPriceMinor: 100,
              currency: "EGP",
            },
          ],
        }),
      ),
    ).rejects.toThrow(UnknownSkuError);
  });

  it("creates an order, assigns an order number, and resolves the governorate", async () => {
    const key = randomUUID();
    const { result, created } = await service.createOrder(
      tenantA,
      key,
      samplePayload(),
    );

    expect(created).toBe(true);
    expect(result.order.orderNumber).toMatch(/^OP-\d+$/);
    expect(result.order.status).toBe("pending");
    expect(result.lines).toHaveLength(1);
    expect(result.payment.amountMinor).toBe(30000);

    const totals = await client.query<{
      subtotal_minor: number;
      total_minor: number;
    }>("select subtotal_minor, total_minor from orders where id = $1", [
      result.order.id,
    ]);
    expect(totals.rows[0]).toEqual({
      subtotal_minor: 30000,
      total_minor: 30000,
    });

    const addressRow = await client.query<{ governorate_code: string | null }>(
      "select governorate_code from addresses where id = $1",
      [result.order.addressId],
    );
    expect(addressRow.rows[0]?.governorate_code).toBe("GIZ");
  });

  it("same key twice returns the same order: 201 then 200 with an identical body", async () => {
    const key = randomUUID();
    const payload = samplePayload();

    const first = await service.createOrder(tenantA, key, payload);
    const second = await service.createOrder(tenantA, key, payload);

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.result.order.id).toBe(first.result.order.id);
    expect(second.result).toEqual(first.result);
  });

  it("same key with a different body is rejected", async () => {
    const key = randomUUID();
    await service.createOrder(tenantA, key, samplePayload());

    await expect(
      service.createOrder(
        tenantA,
        key,
        samplePayload({
          lines: [{ sku, quantity: 5, unitPriceMinor: 15000, currency: "EGP" }],
        }),
      ),
    ).rejects.toThrow(IdempotencyConflictError);
  });

  it("maps 01012345678 and +201012345678 to the same customer", async () => {
    const keyA = randomUUID();
    const keyB = randomUUID();

    const first = await service.createOrder(
      tenantA,
      keyA,
      samplePayload({
        customer: { phone: "01099988877", fullName: "Phone Format A" },
      }),
    );
    const second = await service.createOrder(
      tenantA,
      keyB,
      samplePayload({
        customer: { phone: "+201099988877", fullName: "Phone Format B" },
      }),
    );

    expect(first.result.order.customerId).toBe(second.result.order.customerId);

    const customerCount = await client.query<{ count: string }>(
      "select count(*) from customers where organization_id = $1 and phone = $2",
      [tenantA, "+201099988877"],
    );
    expect(customerCount.rows[0]?.count).toBe("1");
  });

  it("lists orders with the customer, governorate, total and payment shown in the orders table", async () => {
    const key = randomUUID();
    const created = await service.createOrder(
      tenantA,
      key,
      samplePayload({
        customer: { phone: "01055511122", fullName: "List Display" },
        address: { line1: "3 Lists St", governorate: "Giza" },
      }),
    );

    const rows = await service.list(tenantA, { limit: 100 });
    const row = rows.find((item) => item.id === created.result.order.id);

    expect(row).toBeDefined();
    expect(row!.customerName).toBe("List Display");
    expect(row!.customerPhone).toBe("+201055511122");
    expect(row!.governorate).toBe("Giza");
    expect(row!.totalMinor).toBe(30000);
    expect(row!.itemsCount).toBe(1);
    expect(row!.paymentMethod).toBe("cod");
  });
});
