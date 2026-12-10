import crypto from "node:crypto";

import type { CreateOrderRequest } from "@saturn/contracts";
import { DomainError, normalizePhone } from "@saturn/shared";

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
  id: number | string;
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  currency?: string | null;
  financial_status?: string | null;
  line_items?: Array<{
    sku?: string | null;
    title?: string | null;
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
 * The distinct items of an order with what a placeholder product needs:
 * SKU, a name and a price. Used when an order names a SKU SATURN does not
 * have (a product since deleted or re-coded in Shopify).
 */
export function orderLineItems(
  payload: ShopifyOrderPayload,
): Array<{ sku: string; title: string; priceMinor: number; currency: string }> {
  const currency = clean(payload.currency)?.toUpperCase() ?? "EGP";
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

/** Turns a Shopify order into an SATURN order request, or explains why it can't. */
export function mapShopifyOrder(
  payload: ShopifyOrderPayload,
): CreateOrderRequest {
  const shipping =
    payload.shipping_address ?? payload.customer?.default_address ?? null;
  // The first number that is a valid mobile wins; a malformed one in one
  // field must not hide a good one in another.
  const phones = [
    clean(shipping?.phone),
    clean(payload.phone),
    clean(payload.customer?.phone),
    clean(payload.billing_address?.phone),
  ].filter((p): p is string => p !== undefined);
  const phone = phones.find(isValidPhone) ?? phones[0];
  if (!phone) {
    throw new ShopifyMappingError(
      "shopify-missing-phone",
      "The order has no phone number; SATURN needs one to deliver.",
    );
  }

  const line1 = clean(shipping?.address1);
  const governorate = clean(shipping?.province) ?? clean(shipping?.city);
  if (!shipping || !line1 || !governorate) {
    throw new ShopifyMappingError(
      "shopify-missing-address",
      "The order has no complete shipping address (street and governorate).",
    );
  }

  const items = payload.line_items ?? [];
  if (items.length === 0) {
    throw new ShopifyMappingError(
      "shopify-no-items",
      "The order has no items.",
    );
  }
  const currency = clean(payload.currency)?.toUpperCase() ?? "EGP";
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
  const line2 = clean(shipping.address2);
  const city = clean(shipping.city);

  const rawEmail = clean(payload.email)?.toLowerCase();
  const email =
    rawEmail && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail) ? rawEmail : undefined;

  return {
    customer: {
      phone,
      ...(name ? { fullName: name } : {}),
      ...(email ? { email } : {}),
    },
    address: {
      line1,
      ...(line2 ? { line2 } : {}),
      ...(city ? { city } : {}),
      governorate,
    },
    lines,
    payment: {
      method: payload.financial_status === "paid" ? "prepaid" : "cod",
    },
    channel: "shopify",
    externalOrderId: String(payload.id),
    ...(placedAt(payload.created_at) ? { placedAt: placedAt(payload.created_at)! } : {}),
  };
}
