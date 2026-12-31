/**
 * What is still due on an order the customer paid (partly) in the shop.
 * Pure: whole minor units in, whole minor units out.
 */

/** Shopify's money figures of one order; null = Shopify did not say, never 0. */
export interface ShopifyMoney {
  /** Paid so far, before refunds. */
  receivedMinor: number | null;
  refundedMinor: number | null;
  /** Reserved on a card and not taken yet. */
  capturableMinor: number | null;
  /** Still to pay, by Shopify's own count. Below 0 when more was paid than the order costs. */
  outstandingMinor: number | null;
  moneyCurrency: string | null;
  financialStatus: string | null;
}

export type AskPerson =
  | "unknown"
  | "currency"
  | "authorized"
  | "refunded"
  | "voided"
  /** Shopify's rest isn't the order's total less what was paid: one of the figures is old. */
  | "disagree";

export type SplitDue =
  /** The courier collects `dueMinor`; `prepaidMinor` was paid before. */
  | { kind: "cod"; dueMinor: number; prepaidMinor: number }
  /** Nothing to collect. `surplusMinor`: paid above the total, for a person to settle. */
  | { kind: "prepaid"; surplusMinor: number }
  /** Not certain: nothing changes by itself. */
  | { kind: "person"; why: AskPerson };

/** Largest amount a payments column holds (Postgres integer). */
const MAX_MINOR = 2_147_483_647;
const isAmount = (v: number | null): v is number => v !== null && Number.isSafeInteger(v) && v >= 0 && v <= MAX_MINOR;
const person = (why: AskPerson): SplitDue => ({ kind: "person", why });

export function splitDue(order: { totalMinor: number; currency: string } & ShopifyMoney): SplitDue {
  const { totalMinor, receivedMinor, refundedMinor, capturableMinor, outstandingMinor } = order;
  switch (order.financialStatus) {
    case "pending":
    case "expired":
    case "partially_paid":
    case "paid":
      break;
    case "authorized":
      return person("authorized");
    case "refunded":
    case "partially_refunded":
      return person("refunded");
    case "voided":
      return person("voided");
    default:
      return person("unknown");
  }
  if (!isAmount(totalMinor) || !isAmount(receivedMinor) || !isAmount(refundedMinor) || !isAmount(capturableMinor)
      || outstandingMinor === null || !Number.isSafeInteger(outstandingMinor) || !order.moneyCurrency) {
    return person("unknown");
  }
  // The word and the figures are from one reading, or neither is trusted.
  const word = order.financialStatus;
  if (word === "paid" ? receivedMinor < totalMinor : word === "partially_paid" ? receivedMinor === 0 : receivedMinor > 0) return person("disagree");
  if (order.moneyCurrency !== order.currency) return person("currency");
  if (refundedMinor > 0) return person("refunded");
  if (capturableMinor > 0) return person("authorized");
  const dueMinor = totalMinor - receivedMinor;
  // Paid above the total: Shopify says 0 or the difference below 0.
  if (outstandingMinor !== dueMinor && !(dueMinor < 0 && outstandingMinor === 0)) return person("disagree");
  return dueMinor > 0
    ? { kind: "cod", dueMinor, prepaidMinor: receivedMinor }
    : { kind: "prepaid", surplusMinor: receivedMinor - totalMinor };
}
