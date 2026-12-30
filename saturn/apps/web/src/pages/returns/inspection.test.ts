import { describe, expect, it } from "vitest";

import { openUnits } from "./inspection";

const line = { orderLineId: "a", quantity: 3, amountMinor: 0, sku: "S", nameAr: null, nameEn: null };
const seen = (outcome: string, quantity: number, afterRepair = false) => ({ orderLineId: "a", outcome, quantity, afterRepair, note: null, cause: null, createdAt: "" });

describe("units left to decide in a return", () => {
  it("is every unit before the first inspection", () => {
    expect(openUnits({ lines: [line], inspections: [] })).toMatchObject({ afterRepair: false, lines: [{ open: 3 }] });
  });
  it("is only the units still in repair afterwards", () => {
    const inspections = [seen("sellable", 1), seen("needs_repair", 2)];
    expect(openUnits({ lines: [line], inspections })).toMatchObject({ afterRepair: true, lines: [{ open: 2 }] });
    expect(openUnits({ lines: [line], inspections: [...inspections, seen("damaged", 2, true)] }).lines).toEqual([]);
  });
});
