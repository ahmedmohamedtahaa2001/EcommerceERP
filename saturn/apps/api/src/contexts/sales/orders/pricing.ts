import type { CreateOrderRequest, OrderLineInput } from "@saturn/contracts";
import { normalizeCurrency, sharedCurrency } from "@saturn/shared";

import { OrderError } from "./errors";

/**
 * Where an order's prices come from.
 * - `catalog`: a person or an API client in SATURN. Prices and currency are
 *   the catalog's; anything the client sends must equal them. The server
 *   computes the totals (only a discount and shipping may be given).
 * - `source`: an order that already happened elsewhere (Shopify, Salla,
 *   EasyOrders) or an accepted quote (a negotiated price). Its prices are
 *   kept as they were sold. Never reachable over HTTP.
 * Either way an order is in one currency: mixed lines are refused.
 */
export type OrderPricing = "catalog" | "source";

export type PricedOrderLine = OrderLineInput & { unitPriceMinor: number; currency: string };
export type PricedOrderRequest = Omit<CreateOrderRequest, "lines"> & { lines: PricedOrderLine[] };

/** A catalog variant as pricing needs it. */
export interface PricedVariant {
  priceMinor: number | null;
  currency: string;
}

/** 422s with a stable code; the message says what to fix. */
export class OrderPricingError extends OrderError {
  constructor(code: "mixed-currency" | "price-mismatch" | "variant-unpriced" | "currency-not-business" | "amounts-not-allowed" | "missing-price", message: string) {
    super(code, message, 422);
  }
}

function oneCurrency(lines: readonly PricedOrderLine[]): string {
  const shared = sharedCurrency(lines.map((l) => l.currency));
  if (!shared.ok) {
    throw new OrderPricingError(
      "mixed-currency",
      `An order is in one currency; these lines are in ${shared.currencies.join(" and ")}. SATURN never converts between currencies.`,
    );
  }
  return shared.currency!;
}

/** `source` pricing: keep the prices as sold, in one currency. Pure. */
export function priceFromSource(request: CreateOrderRequest): PricedOrderRequest {
  const lines = request.lines.map((line) => {
    const currency = normalizeCurrency(line.currency);
    if (line.unitPriceMinor === undefined || currency === null) {
      throw new OrderPricingError("missing-price", `Line ${line.sku} needs its price and currency.`);
    }
    return { ...line, unitPriceMinor: line.unitPriceMinor, currency };
  });
  oneCurrency(lines);
  return { ...request, lines };
}

/**
 * `catalog` pricing. Pure: `variants` maps each SKU to its catalog price;
 * `business` is the business currency.
 */
export function priceFromCatalog(
  request: CreateOrderRequest,
  variants: ReadonlyMap<string, PricedVariant>,
  business: string,
): PricedOrderRequest {
  const lines = request.lines.map((line) => {
    const variant = variants.get(line.sku);
    if (!variant) throw new Error(`no catalog price looked up for ${line.sku}`);
    if (variant.priceMinor === null) {
      throw new OrderPricingError("variant-unpriced", `${line.sku} has no price in the catalog; set one first.`);
    }
    if (variant.currency !== business) {
      throw new OrderPricingError(
        "currency-not-business",
        `${line.sku} is priced in ${variant.currency}, but the business sells in ${business}. Enter its price in ${business} first.`,
      );
    }
    const sentCurrency = line.currency === undefined ? null : normalizeCurrency(line.currency);
    if (line.currency !== undefined && sentCurrency !== variant.currency) {
      throw new OrderPricingError(
        "price-mismatch",
        `${line.sku} is sold in ${variant.currency}; ${String(line.currency)} was sent. Prices come from the catalog.`,
      );
    }
    if (line.unitPriceMinor !== undefined && line.unitPriceMinor !== variant.priceMinor) {
      throw new OrderPricingError(
        "price-mismatch",
        `${line.sku} costs ${variant.priceMinor} (minor units) in the catalog; ${line.unitPriceMinor} was sent. Prices come from the catalog; give a reduction as the order's discount.`,
      );
    }
    return { ...line, unitPriceMinor: variant.priceMinor, currency: variant.currency };
  });
  oneCurrency(lines);

  const amounts = request.amounts;
  if (amounts === undefined) return { ...request, lines };
  // Totals are the server's: only what the person decides may be given.
  const given = amounts as Partial<NonNullable<CreateOrderRequest["amounts"]>>;
  const items = lines.reduce((sum, l) => sum + l.unitPriceMinor * l.quantity, 0);
  const discount = given.discountMinor ?? 0;
  const shipping = given.shippingMinor ?? 0;
  if (discount > items) {
    throw new OrderPricingError("amounts-not-allowed", "The discount can't be more than the items.");
  }
  // After the discount, as Shopify's subtotal is and the order page reads it.
  const subtotal = items - discount;
  if (
    (given.subtotalMinor !== undefined && given.subtotalMinor !== subtotal) ||
    (given.taxMinor !== undefined && given.taxMinor !== 0)
  ) {
    throw new OrderPricingError(
      "amounts-not-allowed",
      "The subtotal, tax and total are computed from the catalog; only discountMinor and shippingMinor may be given.",
    );
  }
  const total = subtotal + shipping;
  if (given.totalMinor !== undefined && given.totalMinor !== total) {
    throw new OrderPricingError(
      "amounts-not-allowed",
      `The total is ${total} (items ${items} − discount ${discount} + shipping ${shipping}); ${given.totalMinor} was sent.`,
    );
  }
  return {
    ...request,
    lines,
    amounts: { subtotalMinor: subtotal, discountMinor: discount, shippingMinor: shipping, taxMinor: 0, totalMinor: total },
  };
}
