import type { Pool } from "pg";

import { runAsServer } from "../../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../../infrastructure/supabase/with-org";
import { applyShopifyMoney, type AppliedMoney } from "../../../finance/payments/deposits";
import type { ShopifyMoney } from "../../../finance/payments/split-due";
import { decimalToMinor } from "./inbound";

/** The order fields `moneyFigures` reads, for the order queries. `currencyCode` and `displayFinancialStatus` belong to it too. */
export const ORDER_MONEY_FIELDS = `
        totalReceivedSet { shopMoney { amount } }
        totalOutstandingSet { shopMoney { amount } }
        totalCapturableSet { shopMoney { amount } }`;

type GqlMoney = { shopMoney: { amount: string } } | null | undefined;

export interface GqlOrderMoney {
  currencyCode?: string | null;
  displayFinancialStatus?: string | null;
  totalReceivedSet?: GqlMoney;
  totalOutstandingSet?: GqlMoney;
  totalCapturableSet?: GqlMoney;
  totalRefundedSet?: GqlMoney;
}

/** "-50.0" → -5000. Null when Shopify did not say or wrote something else than an amount: not known, never 0. */
function minor(money: GqlMoney): number | null {
  const amount = money?.shopMoney?.amount;
  if (typeof amount !== "string") return null;
  try {
    return amount.startsWith("-") ? 0 - decimalToMinor(amount.slice(1)) : decimalToMinor(amount);
  } catch {
    return null;
  }
}

/** Shopify's money figures of one order. Pure. */
export function moneyFigures(order: GqlOrderMoney): ShopifyMoney {
  return {
    receivedMinor: minor(order.totalReceivedSet),
    refundedMinor: minor(order.totalRefundedSet),
    capturableMinor: minor(order.totalCapturableSet),
    outstandingMinor: minor(order.totalOutstandingSet),
    moneyCurrency: order.currencyCode ?? null,
    financialStatus: order.displayFinancialStatus?.toLowerCase() ?? null,
  };
}

/**
 * Takes the money figures of an order SATURN has, in a transaction of its own:
 * it locks the order, so one order at a time. Call it after the order's total
 * was refreshed and before `financial_status` is saved elsewhere.
 */
export function takeOrderMoney(pool: Pool, tenantId: string, orderId: string, order: GqlOrderMoney): Promise<AppliedMoney> {
  const figures = moneyFigures(order);
  // Asked without these fields (a caller that reads less): what is known stays.
  if (order.totalReceivedSet === undefined && order.totalOutstandingSet === undefined) return Promise.resolve({ changed: false, opened: null });
  return runAsServer(() => withOrg(pool, tenantId, (client) => applyShopifyMoney(client, tenantId, orderId, figures)));
}
