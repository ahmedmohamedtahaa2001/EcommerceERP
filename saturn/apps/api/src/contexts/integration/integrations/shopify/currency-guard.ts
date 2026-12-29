/**
 * Shopify reads every price and cost SATURN sends in the shop's own currency:
 * the amount carries no currency. So an amount may be sent only when it is
 * already in the shop's currency, and the business currency agrees with the
 * shop (a currency changed in Shopify since the link was saved stops pushes
 * until a person decides). Pure; unit-tested.
 */

export type MoneyPushBlockCode =
  | "push-currency-unknown"
  | "push-store-currency-changed"
  | "push-currency-mismatch";

export interface MoneyPushBlock {
  code: MoneyPushBlockCode;
  /** What went wrong and how to put it right, for the sync problems list. */
  detail: string;
}

export function moneyPushBlock(input: {
  /** The currencies of the amounts about to be sent (variant prices, a cost). */
  itemCurrencies: readonly string[];
  /** The shop's currency as Shopify last reported it; null if never read. */
  shopCurrency: string | null;
  businessCurrency: string;
  /** Names the thing being sent, e.g. `"Linen shirt"` or `SKU TS-1`. */
  subject: string;
}): MoneyPushBlock | null {
  const { shopCurrency, businessCurrency, subject } = input;
  if (shopCurrency === null) {
    return {
      code: "push-currency-unknown",
      detail: `${subject} was not sent: SATURN has not read the Shopify store's currency yet, so a price could be read in the wrong currency. Run a sync (it reads the currency), then the change is sent.`,
    };
  }
  if (businessCurrency !== shopCurrency) {
    return {
      code: "push-store-currency-changed",
      detail: `${subject} was not sent: the Shopify store sells in ${shopCurrency} but the business currency is ${businessCurrency}. Ask the platform admin to save the store link again (the business currency then follows the store); prices and costs are sent after that.`,
    };
  }
  const other = [...new Set(input.itemCurrencies.filter((c) => c !== shopCurrency))].sort();
  if (other.length > 0) {
    return {
      code: "push-currency-mismatch",
      detail: `${subject} was not sent: it is priced in ${other.join(", ")} but the Shopify store sells in ${shopCurrency}, and Shopify would read the same number as ${shopCurrency}. Edit the price in SATURN (it is saved in ${shopCurrency}), then it is sent.`,
    };
  }
  return null;
}

/** A queued price or cost edit that may not be sent because of currency: it is skipped, with the reason. */
export class MoneyPushBlockedError extends Error {
  readonly code: MoneyPushBlockCode;
  constructor(block: MoneyPushBlock) {
    super(block.detail);
    this.name = "MoneyPushBlockedError";
    this.code = block.code;
  }
}

/**
 * Whether the edit can go later by itself: once the sync has read the store's
 * currency, or the link was saved again. A price in the wrong currency can't:
 * a person must change it, and that queues a new edit. Pure.
 */
export function waitsForCurrency(code: MoneyPushBlockCode): boolean {
  return code !== "push-currency-mismatch";
}

const BLOCK_CODES: ReadonlySet<string> = new Set<MoneyPushBlockCode>([
  "push-currency-unknown",
  "push-store-currency-changed",
  "push-currency-mismatch",
]);

export function isMoneyPushBlockCode(code: string): code is MoneyPushBlockCode {
  return BLOCK_CODES.has(code);
}
