import { describe, expect, it } from "vitest";

import {
  isMoneyPushBlockCode,
  moneyPushBlock,
  MoneyPushBlockedError,
} from "../src/contexts/integration/integrations/shopify/currency-guard";

const base = { subject: '"Linen shirt"', businessCurrency: "USD", shopCurrency: "USD" as string | null };

describe("moneyPushBlock: no amount reaches Shopify in another currency", () => {
  it("lets prices in the shop's currency through", () => {
    expect(moneyPushBlock({ ...base, itemCurrencies: ["USD", "USD"] })).toBeNull();
    expect(moneyPushBlock({ ...base, itemCurrencies: [] })).toBeNull();
  });

  it("refuses an item priced in another currency (E£275 must not become $275)", () => {
    const block = moneyPushBlock({ ...base, itemCurrencies: ["EGP", "USD"] });
    expect(block?.code).toBe("push-currency-mismatch");
    expect(block?.detail).toContain("EGP");
    expect(block?.detail).toContain("Edit the price in SATURN");
  });

  it("refuses everything while the shop's currency is unknown (fails closed)", () => {
    expect(moneyPushBlock({ ...base, shopCurrency: null, itemCurrencies: ["USD"] })?.code).toBe("push-currency-unknown");
  });

  it("refuses everything when the store's currency changed since the link was saved", () => {
    const block = moneyPushBlock({ ...base, businessCurrency: "EGP", itemCurrencies: ["USD"] });
    expect(block?.code).toBe("push-store-currency-changed");
    expect(block?.detail).toContain("platform admin");
  });

  it("carries the refusal for queued edits", () => {
    const error = new MoneyPushBlockedError({ code: "push-currency-mismatch", detail: "x" });
    expect(error.code).toBe("push-currency-mismatch");
    expect(isMoneyPushBlockCode("push-currency-unknown")).toBe(true);
    expect(isMoneyPushBlockCode("push-no-price")).toBe(false);
  });
});
