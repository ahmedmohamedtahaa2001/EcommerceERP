import type { PoolClient } from "pg";
import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { SourcingError, SourcingService } from "../src/contexts/inventory/suppliers/service";

/** Every check here runs before the database is touched, so the pool must never be used. */
const pool = new Proxy({}, { get: () => { throw new Error("database used"); } }) as unknown as Pool;
const service = new SourcingService({ pool, clock: { now: () => new Date("2026-12-21T00:00:00Z") } });
const tenant = "fb6bce8b-1609-413e-bfdf-e0b3bbf55077";
const variantId = "b0ccc75c-e57f-499b-b931-c44fe981bbf5";

describe("supplier input", () => {
  it("refuses an empty or blank name", async () => {
    await expect(service.createSupplier(tenant, { name: "" })).rejects.toBeInstanceOf(SourcingError);
    await expect(service.createSupplier(tenant, { name: "   " })).rejects.toThrow("supplier's name");
  });

  it("refuses negative or fractional terms", async () => {
    await expect(service.createSupplier(tenant, { name: "A", leadTimeDays: -1 })).rejects.toThrow("leadTimeDays");
    await expect(service.createSupplier(tenant, { name: "A", moq: 1.5 })).rejects.toThrow("moq");
    await expect(service.createSupplier(tenant, { name: "A", paymentTermsDays: Number.NaN })).rejects.toThrow("paymentTermsDays");
  });
});

describe("purchase order lines", () => {
  const po = (quantity: number, unitCostMinor = 100) =>
    service.createPurchaseOrder(tenant, { supplierId: "s", lines: [{ variantId, quantity, unitCostMinor }] });

  it("refuses a quantity below 1 or not whole", async () => {
    await expect(po(0)).rejects.toThrow("at least 1");
    await expect(po(-3)).rejects.toThrow("at least 1");
    await expect(po(2.5)).rejects.toThrow("at least 1");
  });

  it("refuses a negative unit cost", async () => {
    await expect(po(1, -1)).rejects.toThrow("negative");
  });
});

describe("receiving on a purchase order", () => {
  it("refuses a quantity below 1 or not whole, before anything is read", async () => {
    for (const quantity of [0, -1, 1.5, Number.NaN]) {
      await expect(service.receiveLineWith({} as PoolClient, tenant, { poId: "p", poLineId: "l", quantity })).rejects.toThrow("at least 1");
    }
  });
});
