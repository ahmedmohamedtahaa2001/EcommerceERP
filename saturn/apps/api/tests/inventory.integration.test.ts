import { OperixPool } from "../src/infrastructure/supabase/pool";
import { randomUUID } from "node:crypto";

import { systemClock } from "@saturn/shared";
import { Client} from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  DuplicateBinCodeError,
  LocationHasStockError,
  ShopifyLocationError,
  LocationNotFoundError,
} from "../src/contexts/inventory/inventory/errors";
import { PgBinStore, PgLocationStore } from "../src/contexts/inventory/inventory/pg-store";
import { InventoryService } from "../src/contexts/inventory/inventory/service";

const databaseUrl =
  process.env.DATABASE_URL ??
  "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";

// Distinct from the other integration suites so parallel workers never
// clobber each other's fixture tenants.
const tenantA = "00000000-0000-4000-8000-000000000501";

const pool = new OperixPool({ connectionString: databaseUrl });
const client = new Client({ connectionString: databaseUrl });
const service = new InventoryService({
  locations: new PgLocationStore(pool),
  bins: new PgBinStore(pool),
  clock: systemClock,
});

async function createVariant(tenantId: string, sku: string): Promise<string> {
  const productId = randomUUID();
  await client.query(
    `insert into products (id, organization_id, kind, name_ar, name_en)
     values ($1, $2, 'simple', 'منتج', 'Product')`,
    [productId, tenantId],
  );
  const variantId = randomUUID();
  await client.query(
    `insert into variants (id, organization_id, product_id, sku) values ($1, $2, $3, $4)`,
    [variantId, tenantId, productId, sku],
  );
  return variantId;
}

describe.skipIf(!runDbTests)("Inventory service against Postgres", () => {
  beforeAll(async () => {
    await client.connect();
    await client.query("delete from stock_balances where organization_id = $1", [
      tenantA,
    ]);
    await client.query("delete from bins where organization_id = $1", [tenantA]);
    await client.query("delete from locations where organization_id = $1", [tenantA]);
    await client.query("delete from variants where organization_id = $1", [tenantA]);
    await client.query("delete from products where organization_id = $1", [tenantA]);
    await client.query("delete from organizations where id = $1", [tenantA]);
    await client.query(
      "insert into organizations (id, slug, name) values ($1, 'inv-a', 'Inventory Tenant A')",
      [tenantA],
    );
  });

  afterAll(async () => {
    await client.query("delete from stock_balances where organization_id = $1", [
      tenantA,
    ]);
    await client.query("delete from bins where organization_id = $1", [tenantA]);
    await client.query("delete from locations where organization_id = $1", [tenantA]);
    await client.query("delete from variants where organization_id = $1", [tenantA]);
    await client.query("delete from products where organization_id = $1", [tenantA]);
    await client.query("delete from organizations where id = $1", [tenantA]);
    await client.end();
    await pool.end();
  });

  it("creates a location and reads it back", async () => {
    const location = await service.createLocation(
      { type: "warehouse", name: "Main Warehouse", code: "WH-1" },
      tenantA,
    );

    await expect(
      service.getLocation(tenantA, location.id),
    ).resolves.toMatchObject({
      name: "Main Warehouse",
      code: "WH-1",
    });
  });

  it("creates a bin under a location", async () => {
    const location = await service.createLocation(
      { type: "warehouse", name: "Bin Warehouse" },
      tenantA,
    );

    const bin = await service.createBin(
      { locationId: location.id, code: "A-01", zone: "A" },
      tenantA,
    );

    expect(bin.code).toBe("A-01");
  });

  it("rejects a duplicate bin code within the same location with 409 semantics", async () => {
    const location = await service.createLocation(
      { type: "warehouse", name: "Dup Bin Warehouse" },
      tenantA,
    );
    await service.createBin(
      { locationId: location.id, code: "DUP-01" },
      tenantA,
    );

    const duplicate = service.createBin(
      { locationId: location.id, code: "DUP-01" },
      tenantA,
    );
    await expect(duplicate).rejects.toThrow(DuplicateBinCodeError);
    await expect(duplicate).rejects.toMatchObject({ statusCode: 409 });
  });

  it("allows the same bin code in a different location", async () => {
    const locationA = await service.createLocation(
      { type: "warehouse", name: "Shared Code A" },
      tenantA,
    );
    const locationB = await service.createLocation(
      { type: "warehouse", name: "Shared Code B" },
      tenantA,
    );

    await service.createBin(
      { locationId: locationA.id, code: "SHARED" },
      tenantA,
    );
    await expect(
      service.createBin({ locationId: locationB.id, code: "SHARED" }, tenantA),
    ).resolves.toMatchObject({ code: "SHARED" });
  });

  it("deletes a location with no stock", async () => {
    const location = await service.createLocation(
      { type: "warehouse", name: "Empty Warehouse" },
      tenantA,
    );

    await service.deleteLocation(tenantA, location.id);
    await expect(service.getLocation(tenantA, location.id)).rejects.toThrow(
      LocationNotFoundError,
    );
  });

  it("rejects deleting a location that still has stock", async () => {
    const location = await service.createLocation(
      { type: "warehouse", name: "Stocked Warehouse" },
      tenantA,
    );
    const variantId = await createVariant(tenantA, "INV-STOCK-001");
    await client.query(
      `insert into stock_balances (organization_id, variant_id, location_id, bucket, quantity)
       values ($1, $2, $3, 'on_hand', 10)`,
      [tenantA, variantId, location.id],
    );

    const deletion = service.deleteLocation(tenantA, location.id);
    await expect(deletion).rejects.toThrow(LocationHasStockError);
    await expect(deletion).rejects.toMatchObject({ statusCode: 409 });

    await expect(
      service.getLocation(tenantA, location.id),
    ).resolves.toMatchObject({
      id: location.id,
    });
  });

  it("refuses to delete a location that mirrors Shopify, even when empty", async () => {
    const location = await service.createLocation(
      { type: "warehouse", name: "Shopify Shop", code: "SHOPIFY-123" },
      tenantA,
    );
    await expect(service.deleteLocation(tenantA, location.id)).rejects.toThrow(ShopifyLocationError);
    await expect(service.getLocation(tenantA, location.id)).resolves.toMatchObject({ code: "SHOPIFY-123" });
  });

  it("rejects an unknown location id on delete with 404 semantics", async () => {
    await expect(
      service.deleteLocation(tenantA, "00000000-0000-4000-8000-000000000999"),
    ).rejects.toThrow(LocationNotFoundError);
  });

  it("rejects creating a bin under an unknown location", async () => {
    await expect(
      service.createBin(
        { locationId: "00000000-0000-4000-8000-000000000999", code: "ORPHAN" },
        tenantA,
      ),
    ).rejects.toThrow(LocationNotFoundError);
  });
});
