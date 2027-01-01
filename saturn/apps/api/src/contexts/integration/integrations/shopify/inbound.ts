import crypto from "node:crypto";

import type { PricedOrderRequest } from "../../../sales/orders/pricing";
import { DomainError, normalizeCurrency, normalizePhone } from "@saturn/shared";

interface ShopifyAddress {
  name?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  address1?: string | null;
  address2?: string | null;
  city?: string | null;
  province?: string | null;
  phone?: string | null;
}

/** The parts of Shopify's `orders/create` webhook body that SATURN reads. */
export interface ShopifyOrderPayload {
  /** When the customer placed the order (ISO 8601). */
  created_at?: string | null;
  /** Shopify's current money (after discounts, edits and refunds), as decimals. */
  current_subtotal_price?: string | null;
  current_total_discounts?: string | null;
  current_total_tax?: string | null;
  current_total_price?: string | null;
  total_shipping_price_set?: { shop_money?: { amount?: string | null } | null } | null;
  /** Shopify's ORIGINAL money, as placed (before edits, refunds, cancellation). */
  subtotal_price?: string | null;
  total_discounts?: string | null;
  total_tax?: string | null;
  total_price?: string | null;
  /**
   * Original shipping. Not a Shopify REST field: the GraphQL import sets it
   * (there `total_shipping_price_set` carries the CURRENT shipping); absent,
   * `total_shipping_price_set` is used, which in a webhook is the original.
   */
  original_shipping_price?: string | null;
  /** Set when the order was cancelled in Shopify. */
  cancelled_at?: string | null;
  id: number | string;
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  currency?: string | null;
  financial_status?: string | null;
  updated_at?: string | null;
  line_items?: Array<{
    sku?: string | null;
    /** The store's own id of the product variant; absent for a custom item or a deleted one. */
    variant_id?: number | string | null;
    title?: string | null;
    /** The size or colour, as the store names it. */
    variant_title?: string | null;
    quantity: number;
    price: string;
  }>;
  shipping_address?: ShopifyAddress | null;
  billing_address?: ShopifyAddress | null;
  customer?: {
    first_name?: string | null;
    last_name?: string | null;
    phone?: string | null;
    default_address?: ShopifyAddress | null;
  } | null;
}

/** A Shopify order that can't become an SATURN order as it stands. */
export class ShopifyMappingError extends DomainError {
  readonly statusCode = 422;
}

/**
 * Checks `X-Shopify-Hmac-Sha256`: base64 HMAC-SHA256 of the exact request
 * body with the store's webhook signing secret. A missing signature fails.
 */
export function verifyShopifyHmac(
  secret: string,
  rawBody: string,
  signature: string | undefined,
): boolean {
  if (!signature || !secret) return false;
  const expected = crypto
    .createHmac("sha256", secret)
    .update(rawBody, "utf8")
    .digest();
  let given: Buffer;
  try {
    given = Buffer.from(signature, "base64");
  } catch {
    return false;
  }
  return (
    given.length === expected.length && crypto.timingSafeEqual(given, expected)
  );
}

/**
 * Which copy of a Shopify order to import: the one kept from an earlier try,
 * or the one that just arrived. The new one, unless both say when they were
 * changed and the new one is older (webhooks can arrive out of order).
 */
export function fresherPayload(
  stored: ShopifyOrderPayload,
  incoming: ShopifyOrderPayload,
): ShopifyOrderPayload {
  const kept = Date.parse(stored.updated_at ?? "");
  const arrived = Date.parse(incoming.updated_at ?? "");
  return arrived < kept ? stored : incoming;
}

/** "149.5" → 14950, without floating point. */
export function decimalToMinor(value: string): number {
  const match = /^(\d+)(?:\.(\d{1,2})\d*)?$/.exec(value.trim());
  if (!match) {
    throw new ShopifyMappingError(
      "shopify-invalid-price",
      `Line price "${value}" is not a valid amount.`,
    );
  }
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}

function clean(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function fullName(
  address: ShopifyAddress | null | undefined,
): string | undefined {
  if (!address) return undefined;
  return (
    clean(address.name) ??
    clean([address.first_name, address.last_name].filter(Boolean).join(" "))
  );
}

/**
 * Shopify's own order money, so totals match the Shopify admin: after
 * discounts, shipping, tax, edits and refunds. Undefined when the payload
 * has no total (SATURN then sums the lines).
 *
 * A cancelled order keeps its ORIGINAL money: cancelling with restock drops
 * Shopify's current total to 0, but the order was worth what was placed
 * (shown marked as cancelled; revenue and profit leave cancelled orders out).
 *
 * Shopify's subtotal is after discounts: total = subtotal + shipping + tax.
 */
export function orderAmounts(payload: ShopifyOrderPayload):
  | { subtotalMinor: number; discountMinor: number; shippingMinor: number; taxMinor: number; totalMinor: number }
  | undefined {
  const minor = (v: string | null | undefined): number | null => {
    if (v === null || v === undefined || v === "") return null;
    try {
      return decimalToMinor(String(v).replace(/^-/, ""));
    } catch {
      return null;
    }
  };
  const original = minor(payload.total_price);
  const current = minor(payload.current_total_price);
  const useOriginal = Boolean(payload.cancelled_at) && original !== null && original > 0 && !current;
  const total = useOriginal ? original : current;
  if (total === null) return undefined;
  const amounts = useOriginal
    ? {
        subtotalMinor: minor(payload.subtotal_price) ?? total,
        discountMinor: minor(payload.total_discounts) ?? 0,
        shippingMinor:
          minor(payload.original_shipping_price ?? payload.total_shipping_price_set?.shop_money?.amount) ?? 0,
        taxMinor: minor(payload.total_tax) ?? 0,
        totalMinor: total,
      }
    : {
        subtotalMinor: minor(payload.current_subtotal_price) ?? total,
        discountMinor: minor(payload.current_total_discounts) ?? 0,
        shippingMinor: minor(payload.total_shipping_price_set?.shop_money?.amount) ?? 0,
        taxMinor: minor(payload.current_total_tax) ?? 0,
        totalMinor: total,
      };
  // SATURN keeps money as 32-bit minor units (up to about 21 million EGP an
  // order). A larger amount (a test or mistyped order) is left out rather
  // than failing the import of every order beside it.
  if (Object.values(amounts).some((v) => v > MAX_MINOR)) return undefined;
  return amounts;
}

/** Largest amount a SATURN money column holds (Postgres integer). */
export const MAX_MINOR = 2_147_483_647;

/** Address text for an order Shopify sent without any street. */
export const NO_ADDRESS = "No address in Shopify";

/** Shopify's order date as a strict ISO timestamp, or undefined. */
export function placedAt(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : new Date(time).toISOString();
}

function isValidPhone(raw: string): boolean {
  try {
    normalizePhone(raw);
    return true;
  } catch {
    return false;
  }
}

type ShopifyLineItem = NonNullable<ShopifyOrderPayload["line_items"]>[number];

/**
 * The SKU SATURN files a Shopify line under. A line with no SKU in Shopify
 * (a gift card, an old product) gets a stable stand-in made from its title,
 * so the same item always lands on the same placeholder product.
 */
export function lineSku(item: ShopifyLineItem): string {
  const sku = clean(item.sku);
  if (sku) return sku;
  const title = clean(item.title) ?? "item";
  const digest = crypto.createHash("sha256").update(title.toLowerCase()).digest("hex").slice(0, 10);
  return `NOSKU-${digest}`;
}

/**
 * The order's currency, as Shopify sends it with every order (the shop's).
 * Never assumed: an order without one is refused and listed, not guessed.
 */
export function orderCurrency(payload: ShopifyOrderPayload): string {
  const currency = normalizeCurrency(payload.currency);
  if (currency === null) {
    throw new ShopifyMappingError("shopify-no-currency", "The order has no currency.");
  }
  return currency;
}

/**
 * The distinct items of an order with what a placeholder product needs:
 * SKU, a name and a price. Used when an order names a SKU SATURN does not
 * have (a product since deleted or re-coded in Shopify).
 */
export function orderLineItems(
  payload: ShopifyOrderPayload,
): Array<{ sku: string; title: string; priceMinor: number; currency: string }> {
  const currency = orderCurrency(payload);
  const seen = new Map<string, { sku: string; title: string; priceMinor: number; currency: string }>();
  for (const item of payload.line_items ?? []) {
    const sku = lineSku(item);
    if (seen.has(sku)) continue;
    let priceMinor = 0;
    try {
      priceMinor = decimalToMinor(item.price);
    } catch {
      // the mapper reports a bad price; the placeholder just has none
    }
    seen.set(sku, { sku, title: clean(item.title) ?? sku, priceMinor, currency });
  }
  return [...seen.values()];
}

/** One order line as SATURN compares it with Shopify's. */
export interface LineFact {
  sku: string;
  quantity: number;
  unitPriceMinor: number;
}

/**
 * True when two orders carry the same items (SKU, quantity and price),
 * whatever their order and however an item is split over lines. Pure, for tests.
 */
export function sameLines(a: readonly LineFact[], b: readonly LineFact[]): boolean {
  const key = (lines: readonly LineFact[]) => {
    const sum = new Map<string, number>();
    for (const l of lines) {
      const k = `${l.sku}\u0000${l.unitPriceMinor}`;
      sum.set(k, (sum.get(k) ?? 0) + l.quantity);
    }
    return [...sum].map(([k, n]) => `${k}\u0000${n}`).sort().join("\n");
  };
  return key(a) === key(b);
}

/** The address text SATURN keeps of a store address. */
export function addressText(a: ShopifyAddress | null | undefined): { line1: string; line2?: string; city?: string; governorate: string } {
  const [line2, city] = [clean(a?.address2), clean(a?.city)];
  return {
    // An order with no street at all is still imported (so SATURN's orders and
    // revenue match Shopify), marked so staff can ask the customer.
    line1: clean(a?.address1) ?? NO_ADDRESS,
    ...(line2 ? { line2 } : {}),
    ...(city ? { city } : {}),
    governorate: clean(a?.province) ?? city ?? NO_ADDRESS,
  };
}

/** The name of an item's size, in one spelling. Empty: it has none. */
export const itemSize = (item: ShopifyLineItem): string => {
  const size = clean(item.variant_title)?.toLowerCase() ?? "";
  return size === "default title" ? "" : size;
};

/** False for a copy from before SATURN read sizes: it can't say which one this is. */
export const sizeKnown = (item: ShopifyLineItem): boolean => Boolean(clean(item.sku)) || item.variant_id !== undefined || item.variant_title !== undefined;

/** Which of the store's items without a SKU this is: they share a title over all sizes. Empty for an item with a SKU. */
export function storeItemKey(item: ShopifyLineItem): string {
  if (clean(item.sku)) return "";
  if (item.variant_id) return String(item.variant_id).slice(String(item.variant_id).lastIndexOf("/") + 1);
  return itemSize(item) ? `title:${itemSize(item)}` : "";
}

/** Turns a Shopify order into an SATURN order request, or explains why it can't. */
export function mapShopifyOrder(
  payload: ShopifyOrderPayload,
): PricedOrderRequest {
  // The first address with a street: shipping, then billing, then the
  // customer's default (pickup and some draft orders have no shipping one).
  const usable = (a: ShopifyAddress | null | undefined) => (a && clean(a.address1) ? a : null);
  const shipping =
    usable(payload.shipping_address) ??
    usable(payload.billing_address) ??
    usable(payload.customer?.default_address) ??
    payload.shipping_address ??
    payload.billing_address ??
    null;
  // The first number that is a valid mobile wins; a malformed one in one
  // field must not hide a good one in another.
  const phones = [
    clean(shipping?.phone),
    clean(payload.phone),
    clean(payload.customer?.phone),
    clean(payload.shipping_address?.phone),
    clean(payload.billing_address?.phone),
  ].filter((p): p is string => p !== undefined);
  const phone = phones.find(isValidPhone) ?? phones[0];
  if (!phone) {
    throw new ShopifyMappingError(
      "shopify-missing-phone",
      "The order has no phone number; SATURN needs one to deliver.",
    );
  }

  const items = payload.line_items ?? [];
  if (items.length === 0) {
    throw new ShopifyMappingError(
      "shopify-no-items",
      "The order has no items.",
    );
  }
  const currency = orderCurrency(payload);
  const lines = items.map((item) => {
    const sku = lineSku(item);
    return {
      sku,
      quantity: item.quantity,
      unitPriceMinor: decimalToMinor(item.price),
      currency,
    };
  });

  const name =
    fullName(shipping) ?? fullName(payload.customer as ShopifyAddress);
  const rawEmail = clean(payload.email)?.toLowerCase();
  const email =
    rawEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail) ? rawEmail : undefined;

  return {
    customer: {
      phone,
      ...(name ? { fullName: name } : {}),
      ...(email ? { email } : {}),
    },
    address: addressText(shipping),
    lines,
    payment: {
      method: payload.financial_status === "paid" ? "prepaid" : "cod",
    },
    channel: "shopify",
    externalOrderId: String(payload.id),
    // SATURN shows Shopify's own order number ("#1001"), not one of its own.
    ...(payload.name?.trim() ? { channelOrderNumber: payload.name.trim() } : {}),
    ...(placedAt(payload.created_at) ? { placedAt: placedAt(payload.created_at)! } : {}),
    ...(orderAmounts(payload) ? { amounts: orderAmounts(payload)! } : {}),
  };
}
