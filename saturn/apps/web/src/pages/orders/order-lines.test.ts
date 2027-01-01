import { describe, expect, it } from "vitest";

import { lateDay, lineName, storeItemName } from "./order-lines";

describe("order lines", () => {
  const product = { id: "p", nameAr: "تيشيرت", nameEn: "Tee", options: "M", imageUrl: null, unknown: false };
  it("names a product in the reader's language, and nothing for who may not see products", () => {
    expect(lineName({ product }, "ar")).toBe("تيشيرت · M");
    expect(lineName({ product: { ...product, nameAr: "", options: "" } }, "ar")).toBe("Tee");
    expect(lineName({}, "en")).toBeUndefined();
  });
  it("tells the sizes of a store item apart", () => {
    expect(storeItemName({ title: "Shirt", size: "L" })).toBe("Shirt · L");
    expect(storeItemName({ title: "Shirt", size: null })).toBe("Shirt");
  });
  it("counts an order as late after three full days, across months", () => {
    expect(lateDay(new Date(2027, 0, 2, 9))).toBe("2026-12-29");
  });
});
