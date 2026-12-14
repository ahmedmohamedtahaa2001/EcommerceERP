import { describe, expect, it } from "vitest";

import {
  isMaterialSku,
  mayPushProductKind,
  splitReservedSkus,
} from "../src/contexts/integration/integrations/shopify/material-guard";

describe("factory materials never reach Shopify", () => {
  it("never pushes a material product", () => {
    expect(mayPushProductKind("material")).toBe(false);
    expect(mayPushProductKind("simple")).toBe(true);
    expect(mayPushProductKind("bundle")).toBe(true);
    expect(mayPushProductKind(undefined)).toBe(true);
  });

  it("sets aside Shopify variants whose SKU is reserved for materials", () => {
    const { usable, reserved } = splitReservedSkus([
      { sku: "HOODIE-BLK-M" },
      { sku: "MAT-FLEECE" },
      { sku: "mat-thread" },
      { sku: "MATTE-CAP" },
    ]);
    expect(usable.map((v) => v.sku)).toEqual(["HOODIE-BLK-M", "MATTE-CAP"]);
    expect(reserved.map((v) => v.sku)).toEqual(["MAT-FLEECE", "mat-thread"]);
  });

  it("uses the same prefix rule as the domain", () => {
    expect(isMaterialSku("MAT-X")).toBe(true);
    expect(isMaterialSku("X-MAT")).toBe(false);
  });
});
