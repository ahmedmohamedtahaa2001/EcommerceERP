import { describe, expect, it } from "vitest";

import { computeProfit } from "../src/contexts/finance/finance/order-profit";
import { costDecision } from "../src/contexts/integration/integrations/shopify/cost-sync";

describe("product cost between SATURN and Shopify", () => {
  it("in step: nothing to do", () => {
    expect(costDecision(4500, 4500, 4500)).toEqual({ take: null, send: null, agreed: 4500 });
  });
  it("only Shopify changed: SATURN takes it", () => {
    expect(costDecision(5000, 4500, 4500)).toEqual({ take: 5000, send: null, agreed: 5000 });
  });
  it("only SATURN changed: Shopify gets it", () => {
    expect(costDecision(4500, 5200, 4500)).toEqual({ take: null, send: 5200, agreed: 5200 });
  });
  it("both changed: SATURN wins", () => {
    expect(costDecision(5000, 5200, 4500)).toEqual({ take: null, send: 5200, agreed: 5200 });
  });
  it("first sync fills whichever side is empty", () => {
    expect(costDecision(3000, null, null)).toEqual({ take: 3000, send: null, agreed: 3000 });
    expect(costDecision(null, 3000, null)).toEqual({ take: null, send: 3000, agreed: 3000 });
  });
});

const est = { shippingMinor: 6000, codFeePercent: 1 };

describe("profit per order", () => {
  it("delivered COD order with no statement: estimated fees", () => {
    const p = computeProfit({ revenueMinor: 100000, refundsMinor: 0, productCostMinor: 40000, status: "delivered", paymentMethod: "cod", settled: null }, est);
    expect(p).toEqual({ shippingMinor: 6000, codFeeMinor: 1000, profitMinor: 53000, marginPercent: 53, feesEstimated: true });
  });
  it("uses the courier statement when there is one", () => {
    const p = computeProfit({ revenueMinor: 100000, refundsMinor: 0, productCostMinor: 40000, status: "delivered", paymentMethod: "cod", settled: { shippingMinor: 5500, codFeeMinor: 800 } }, est);
    expect(p.profitMinor).toBe(53700);
    expect(p.feesEstimated).toBe(false);
  });
  it("not shipped yet: no courier fees", () => {
    const p = computeProfit({ revenueMinor: 100000, refundsMinor: 0, productCostMinor: 40000, status: "allocated", paymentMethod: "cod", settled: null }, est);
    expect(p.profitMinor).toBe(60000);
  });
  it("refused at the door: earns nothing, still costs the trip", () => {
    const p = computeProfit({ revenueMinor: 100000, refundsMinor: 0, productCostMinor: 40000, status: "returned_to_sender", paymentMethod: "cod", settled: null }, est);
    expect(p.profitMinor).toBe(-6000);
    expect(p.codFeeMinor).toBe(0);
  });
  it("subtracts refunds", () => {
    const p = computeProfit({ revenueMinor: 100000, refundsMinor: 20000, productCostMinor: 40000, status: "allocated", paymentMethod: "prepaid", settled: null }, est);
    expect(p.profitMinor).toBe(40000);
    expect(p.marginPercent).toBe(50);
  });
});

describe("cost CSV import", () => {
  it("rejects a cost that isn't a number instead of saving 0", async () => {
    const { FinanceService } = await import("../src/contexts/finance/finance/service");
    const calls: number[] = [];
    const svc = Object.create(FinanceService.prototype) as InstanceType<typeof FinanceService>;
    Object.assign(svc, {
      run: async () => new Map([["a-1", "v1"], ["a-2", "v2"], ["a-3", "v3"]]),
      currentCostOf: async () => null,
      setVariantCost: async (_t: string, _a: string | null, _v: string, minor: number) => {
        calls.push(minor);
      },
    });
    const r = await svc.importCosts("t", null, 'sku,cost\nA-1,abc\nA-2,"1,250.50"\nA-3,EGP 99');
    expect(r.invalidRows).toEqual([2]);
    expect(calls).toEqual([125050, 9900]);
  });
});

describe("courier statement parser", () => {
  it("reads a Bosta-style export in pounds, one line per fee", async () => {
    const { csvSettlementParser } = await import("../src/contexts/finance/settlements/service");
    const csv = 'Tracking Number,Business Reference,COD,Shipping Fees,COD Fees\n5141234567,OP-10004,"1,200.50",65,12';
    const lines = csvSettlementParser("bosta").parse(csv)!;
    // The export names no currency: none is assumed here; saving the line
    // takes the matched order's currency (else the business's).
    expect(lines).toEqual([
      { trackingNumber: "5141234567", currency: null, orderRef: "OP-10004", amountMinor: 120050 },
      { trackingNumber: "5141234567", currency: null, orderRef: "OP-10004", amountMinor: 0, deductionType: "delivery_fee", deductionMinor: 6500 },
      { trackingNumber: "5141234567", currency: null, orderRef: "OP-10004", amountMinor: 0, deductionType: "cod_commission", deductionMinor: 1200 },
    ]);
  });
  it("reads Arabic headers", async () => {
    const { csvSettlementParser } = await import("../src/contexts/finance/settlements/service");
    const lines = csvSettlementParser("bosta").parse("رقم التتبع,المبلغ المحصل,رسوم الشحن\n999,500,60")!;
    expect(lines.map((l) => [l.amountMinor, l.deductionMinor ?? 0])).toEqual([[50000, 0], [0, 6000]]);
  });
  it("still reads SATURN's simple format and rejects files without tracking", async () => {
    const { csvSettlementParser } = await import("../src/contexts/finance/settlements/service");
    expect(csvSettlementParser("bosta").parse("tracking,amount\nA1,1500")![0]!.amountMinor).toBe(1500);
    expect(csvSettlementParser("bosta").parse("foo,bar\n1,2")).toBeNull();
  });
});
