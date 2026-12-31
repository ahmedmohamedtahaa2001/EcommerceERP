import { describe, expect, it } from "vitest";

import { computeProfit } from "../src/contexts/finance/finance/order-profit";
import { splitDue, type ShopifyMoney } from "../src/contexts/finance/payments/split-due";
import { moneyFigures } from "../src/contexts/integration/integrations/shopify/order-money";

/** Shopify's figures of an order of 1,000 of which `received` was paid. */
const paid = (received: number, over: Partial<ShopifyMoney> = {}): ShopifyMoney => ({
  receivedMinor: received, refundedMinor: 0, capturableMinor: 0, outstandingMinor: 100_000 - received, moneyCurrency: "EGP",
  financialStatus: received === 0 ? "pending" : received < 100_000 ? "partially_paid" : "paid", ...over,
});
const split = (m: ShopifyMoney, totalMinor = 100_000) => splitDue({ totalMinor, currency: "EGP", ...m });

describe("what is still due after a payment in the shop", () => {
  it("nothing, a deposit, everything", () => {
    expect(split(paid(0))).toEqual({ kind: "cod", dueMinor: 100_000, prepaidMinor: 0 });
    expect(split(paid(20_000))).toEqual({ kind: "cod", dueMinor: 80_000, prepaidMinor: 20_000 });
    expect(split(paid(100_000))).toEqual({ kind: "prepaid", surplusMinor: 0 });
  });

  it("a total raised after payment is due again; one below the deposit leaves nothing to collect, never less", () => {
    expect(split(paid(100_000, { outstandingMinor: 10_000, financialStatus: "partially_paid" }), 110_000)).toEqual({ kind: "cod", dueMinor: 10_000, prepaidMinor: 100_000 });
    expect(split(paid(20_000, { outstandingMinor: -5_000 }), 15_000)).toEqual({ kind: "prepaid", surplusMinor: 5_000 });
    expect(split(paid(20_000, { outstandingMinor: 0 }), 15_000)).toEqual({ kind: "prepaid", surplusMinor: 5_000 });
  });

  it.each<[string, ShopifyMoney]>([
    ["refunded", paid(100_000, { financialStatus: "refunded", refundedMinor: 100_000, outstandingMinor: 0 })],
    ["refunded", paid(100_000, { financialStatus: "partially_refunded", refundedMinor: 10_000 })],
    ["refunded", paid(20_000, { refundedMinor: 5_000 })],
    ["authorized", paid(0, { financialStatus: "authorized", capturableMinor: 100_000 })],
    ["authorized", paid(20_000, { capturableMinor: 80_000 })],
    ["voided", paid(0, { financialStatus: "voided" })],
    ["unknown", paid(0, { financialStatus: null })],
    ["unknown", paid(0, { financialStatus: "a_new_word" })],
    ["unknown", paid(20_000, { receivedMinor: null })],
    ["unknown", paid(20_000, { refundedMinor: null })],
    ["unknown", paid(20_000, { capturableMinor: null })],
    ["unknown", paid(20_000, { outstandingMinor: null })],
    ["unknown", paid(20_000, { moneyCurrency: null })],
    ["unknown", paid(20_000, { receivedMinor: 20_000.5 })],
    ["unknown", paid(20_000, { receivedMinor: -1 })],
    ["currency", paid(20_000, { moneyCurrency: "USD" })],
    ["disagree", paid(20_000, { outstandingMinor: 100_000 })],
  ])("%s: a person decides (%#)", (why, m) => {
    expect(split(m)).toEqual({ kind: "person", why });
  });
});

describe("Shopify's words", () => {
  const set = (amount: string) => ({ shopMoney: { amount } });
  it("are read as whole minor units; missing is unknown, not zero", () => {
    expect(moneyFigures({
      currencyCode: "EGP", displayFinancialStatus: "PARTIALLY_PAID", totalReceivedSet: set("200.1"), totalOutstandingSet: set("-50.05"),
      totalCapturableSet: set("0.0"), totalRefundedSet: set("0.0"),
    })).toEqual({ receivedMinor: 20_010, outstandingMinor: -5_005, capturableMinor: 0, refundedMinor: 0, moneyCurrency: "EGP", financialStatus: "partially_paid" });
    expect(moneyFigures({ totalReceivedSet: null, totalOutstandingSet: set("abc") })).toEqual({
      receivedMinor: null, outstandingMinor: null, capturableMinor: null, refundedMinor: null, moneyCurrency: null, financialStatus: null });
  });
});

it("the cash-on-delivery commission is taken on the cash, and the deposit stays in the sale", () => {
  const parts = { revenueMinor: 100_000, refundsMinor: 0, productCostMinor: 40_000, status: "delivered", paymentMethod: "cod", settled: null };
  const estimates = { shippingMinor: 5_000, codFeePercent: 1 };
  expect(computeProfit({ ...parts, prepaidMinor: 20_000 }, estimates)).toMatchObject({ codFeeMinor: 800, profitMinor: 54_200 });
  expect(computeProfit(parts, estimates)).toMatchObject({ codFeeMinor: 1_000, profitMinor: 54_000 });
});
