import { describe, expect, it } from "vitest";

import { fillDays, rankProducts, resolveRange } from "../src/contexts/catalog/catalog/sales";

const row = (id: string, units: number, revenueMinor: number, orders: number, category: string | null = null) => ({
  productId: id,
  nameEn: id,
  nameAr: id,
  image: null,
  category,
  orders,
  units,
  revenueMinor,
});

describe("rankProducts", () => {
  const context = {
    from: new Date("2026-12-01T00:00:00Z"),
    to: new Date("2026-12-09T00:00:00Z"),
    limit: 2,
    orders: 7,
    currency: "EGP",
    notSelling: [],
    daily: [],
  };

  it("ranks best sellers by units, revenue and orders separately", () => {
    const perf = rankProducts(
      [row("a", 10, 1_000, 3, "Shirts"), row("b", 2, 9_000, 2, "Shoes"), row("c", 5, 500, 6, "Shirts")],
      context,
    );
    expect(perf.topByUnits.map((r) => r.productId)).toEqual(["a", "c"]);
    expect(perf.topByRevenue.map((r) => r.productId)).toEqual(["b", "a"]);
    expect(perf.topByOrders.map((r) => r.productId)).toEqual(["c", "a"]);
    expect(perf.totals).toEqual({ orders: 7, units: 17, revenueMinor: 10_500, productsSold: 3 });
    expect(perf.topByUnits[0]!.unitShare).toBeCloseTo(10 / 17);
    expect(perf.byCategory).toEqual([
      { category: "Shoes", units: 2, revenueMinor: 9_000 },
      { category: "Shirts", units: 15, revenueMinor: 1_500 },
    ]);
  });

  it("handles a period with no sales", () => {
    const perf = rankProducts([], context);
    expect(perf.totals.units).toBe(0);
    expect(perf.topByUnits).toEqual([]);
  });
});

describe("fillDays", () => {
  it("fills missing days with zero", () => {
    const days = fillDays(
      [{ date: "2026-12-02", units: 3, revenueMinor: 300 }],
      new Date("2026-12-01T10:00:00Z"),
      new Date("2026-12-03T09:00:00Z"),
    );
    expect(days.map((d) => [d.date, d.units])).toEqual([
      ["2026-12-01", 0],
      ["2026-12-02", 3],
      ["2026-12-03", 0],
    ]);
  });
});

describe("resolveRange", () => {
  const now = new Date("2026-12-09T12:00:00Z");
  it("defaults to the last 30 days", () => {
    const { from, to } = resolveRange({}, now);
    expect(to).toEqual(now);
    expect((to.getTime() - from.getTime()) / 86_400_000).toBe(30);
  });
  it("rejects bad input", () => {
    expect(() => resolveRange({ days: "0" }, now)).toThrow();
    expect(() => resolveRange({ from: "nope" }, now)).toThrow();
    expect(() => resolveRange({ from: "2026-12-09", to: "2026-12-01" }, now)).toThrow();
  });
});
