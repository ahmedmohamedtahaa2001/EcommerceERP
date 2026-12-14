import { describe, expect, it } from "vitest";

import {
  checkMaterialMove,
  fromStockUnits,
  isMaterialSku,
  materialProgress,
  materialSku,
  stockFactor,
  toStockUnits,
} from "../src/manufacturing";

describe("material SKUs", () => {
  it("builds MAT-<CODE> in upper case", () => {
    expect(materialSku(" fab-fleece-blk ")).toBe("MAT-FAB-FLEECE-BLK");
  });

  it("recognises the reserved prefix whatever the case", () => {
    expect(isMaterialSku("MAT-THREAD-1")).toBe(true);
    expect(isMaterialSku("mat-thread-1")).toBe(true);
    expect(isMaterialSku("MATTE-HOODIE")).toBe(false);
    expect(isMaterialSku("HOODIE-MAT-1")).toBe(false);
    expect(isMaterialSku(null)).toBe(false);
  });
});

describe("stock units", () => {
  it("keeps fabric in cm, weight in g, other units as they are", () => {
    expect(stockFactor("m")).toBe(100);
    expect(stockFactor("kg")).toBe(1000);
    expect(stockFactor("liter")).toBe(1000);
    expect(stockFactor("piece")).toBe(1);
    expect(stockFactor("cone")).toBe(1);
  });

  it("converts exactly and rounds up to a whole unit", () => {
    expect(toStockUnits("132.3", "m")).toBe(13230);
    expect(toStockUnits("0.3", "m")).toBe(30);
    expect(toStockUnits("1.2345", "m")).toBe(124); // 123.45 cm, rounded up
    expect(toStockUnits("2.5", "kg")).toBe(2500);
    expect(toStockUnits("3", "piece")).toBe(3);
    expect(toStockUnits("0.5", "piece")).toBe(1);
    expect(toStockUnits("-1", "m")).toBeNull();
    expect(toStockUnits("abc", "m")).toBeNull();
    expect(fromStockUnits(13230, "m")).toBe(132.3);
  });
});

describe("issuing and returning", () => {
  it("refuses a return of more than is still out on the order", () => {
    expect(checkMaterialMove("return", 50, { issued: 100, returned: 60 })).toBe("return-exceeds-issued");
    expect(checkMaterialMove("return", 40, { issued: 100, returned: 60 })).toBeNull();
  });

  it("refuses zero, negative and fractional quantities", () => {
    expect(checkMaterialMove("issue", 0, { issued: 0, returned: 0 })).toBe("quantity-not-positive");
    expect(checkMaterialMove("issue", -5, { issued: 0, returned: 0 })).toBe("quantity-not-positive");
    expect(checkMaterialMove("issue", 1.5, { issued: 0, returned: 0 })).toBe("quantity-not-positive");
  });

  it("lets an issue go beyond the requirement (stock decides)", () => {
    expect(checkMaterialMove("issue", 99999, { issued: 0, returned: 0 })).toBeNull();
  });

  it("reports what is still to issue, never negative", () => {
    expect(materialProgress(1000, { issued: 700, returned: 100 })).toEqual({ net: 600, outstanding: 400 });
    expect(materialProgress(1000, { issued: 1200, returned: 0 })).toEqual({ net: 1200, outstanding: 0 });
  });
});
