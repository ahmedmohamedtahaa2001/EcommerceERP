import { describe, expect, it } from "vitest";

import { parseImageUrls, parseTags, sortProducts } from "./product-attributes";

describe("parseTags", () => {
  it("splits on commas, trims, drops blanks and removes duplicates", () => {
    expect(parseTags(" summer, cotton ,, summer ")).toEqual([
      "summer",
      "cotton",
    ]);
  });

  it("returns an empty list for an empty field", () => {
    expect(parseTags("")).toEqual([]);
  });
});

describe("sortProducts", () => {
  const products = [
    { id: "a", nameEn: "Bag", createdAt: "2026-12-01" },
    { id: "b", nameEn: "Apron", createdAt: "2026-12-03" },
    { id: "c", nameEn: "Cap", createdAt: "2026-12-02" },
  ];
  const sales = new Map([
    ["a", { units: 5, orders: 1, revenueMinor: 100 }],
    ["c", { units: 9, orders: 4, revenueMinor: 50 }],
  ]);
  it("sorts by sales, newest and name", () => {
    expect(sortProducts(products, sales, "units").map((p) => p.id)).toEqual(["c", "a", "b"]);
    expect(sortProducts(products, sales, "revenue").map((p) => p.id)).toEqual(["a", "c", "b"]);
    expect(sortProducts(products, sales, "newest").map((p) => p.id)).toEqual(["b", "c", "a"]);
    expect(sortProducts(products, sales, "name").map((p) => p.id)).toEqual(["b", "a", "c"]);
  });
});

describe("parseImageUrls", () => {
  it("keeps unique http(s) URLs from lines or commas", () => {
    expect(
      parseImageUrls("https://a.com/1.jpg\n ftp://x, https://a.com/1.jpg, http://b.com/2.png"),
    ).toEqual(["https://a.com/1.jpg", "http://b.com/2.png"]);
  });
});
