import { createHmac, timingSafeEqual } from "node:crypto";

import type { CreateOrderRequest } from "@saturn/contracts";

/**
 * Turns a store channel's order webhook into an ERP order request.
 *
 * Salla follows its documented `order.created` webhook (event + data with
 * customer, shipping address, items, payment_method). EasyOrders doesn't
 * publish a schema; its mapper accepts the field names its webhooks are
 * known to use and fails with a clear reason otherwise — the payload is kept,
 * so a failed import can be retried after a fix.
 */

export class ChannelMappingError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ChannelMappingError";
  }
}

export interface MappedOrder {
  externalId: string;
  externalNumber: string | null;
  request: CreateOrderRequest;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown): string | null => {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t === "" ? null : t;
};
const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) ? n : null;
};
const toMinor = (v: unknown): number => {
  const n = num(obj(v).amount ?? v);
  if (n === null || n < 0) throw new ChannelMappingError("channel-bad-price", "An item has no valid price.");
  return Math.round(n * 100);
};

function requirePhone(phone: string | null): string {
  if (!phone) throw new ChannelMappingError("channel-missing-phone", "The order has no phone number.");
  return phone;
}

/**
 * `businessCurrency` labels amounts when the payload names no currency: the
 * store's prices are the business's, never an assumed one.
 */
export function mapSallaOrder(body: unknown, businessCurrency: string): MappedOrder | null {
  const b = obj(body);
  const event = str(b.event);
  if (event && event !== "order.created") return null; // other events are acknowledged, not imported
  const d = obj(b.data);
  const id = str(d.id);
  if (!id) throw new ChannelMappingError("channel-missing-id", "The order has no id.");
  const customer = obj(d.customer);
  const code = str(customer.mobile_code) ?? "";
  const mobile = str(customer.mobile);
  const phone = requirePhone(mobile ? `${code.startsWith("+") || !code ? code : `+${code}`}${mobile}` : null);
  const shipping = obj(obj(d.shipping).address ?? d.shipping_address ?? obj(d.shipping).pickup_address);
  const line1 =
    str(shipping.shipping_address) ??
    ([str(shipping.street_number), str(shipping.block), str(shipping.address_line)].filter(Boolean).join(" ") || null) ??
    null;
  const city = str(shipping.city) ?? str(customer.city);
  if (!line1 || !city) {
    throw new ChannelMappingError("channel-missing-address", "The order has no complete shipping address.");
  }
  const items = Array.isArray(d.items) ? (d.items as unknown[]) : [];
  if (items.length === 0) throw new ChannelMappingError("channel-no-items", "The order has no items.");
  const currency = (str(obj(obj(d.amounts).total).currency) ?? str(d.currency) ?? businessCurrency).toUpperCase();
  const lines = items.map((raw) => {
    const item = obj(raw);
    const sku = str(item.sku) ?? str(obj(item.product).sku);
    if (!sku) throw new ChannelMappingError("channel-line-without-sku", `"${str(item.name) ?? "An item"}" has no SKU.`);
    const amounts = obj(item.amounts);
    return {
      sku,
      quantity: Math.max(1, Math.round(num(item.quantity) ?? 1)),
      unitPriceMinor: toMinor(amounts.price_without_tax ?? item.price),
      currency,
    };
  });
  const name = [str(customer.first_name), str(customer.last_name)].filter(Boolean).join(" ") || null;
  const method = (str(d.payment_method) ?? "").toLowerCase();
  return {
    externalId: id,
    externalNumber: str(d.reference_id),
    request: {
      customer: name ? { phone, fullName: name } : { phone },
      address: { line1, city, governorate: city },
      lines,
      payment: { method: method === "cod" || method.includes("cash") ? "cod" : "prepaid" },
      channel: "salla",
      externalOrderId: id,
    },
  };
}

export function mapEasyOrdersOrder(body: unknown, businessCurrency: string): MappedOrder | null {
  const d = obj(obj(body).data ?? body);
  const id = str(d.id) ?? str(d._id) ?? str(d.order_id);
  if (!id) throw new ChannelMappingError("channel-missing-id", "The order has no id.");
  const phone = requirePhone(str(d.phone) ?? str(d.phone_number) ?? str(obj(d.customer).phone));
  const line1 = str(d.address) ?? str(obj(d.shipping).address);
  const governorate = str(d.government) ?? str(d.governorate) ?? str(d.city) ?? str(obj(d.shipping).city);
  if (!line1 || !governorate) {
    throw new ChannelMappingError("channel-missing-address", "The order has no complete shipping address.");
  }
  const items = (Array.isArray(d.cart_items) ? d.cart_items : Array.isArray(d.items) ? d.items : []) as unknown[];
  const currency = (str(d.currency) ?? businessCurrency).toUpperCase();
  if (items.length === 0) throw new ChannelMappingError("channel-no-items", "The order has no items.");
  const lines = items.map((raw) => {
    const item = obj(raw);
    const sku = str(obj(item.variant).taager_code) ?? str(obj(item.variant).sku) ?? str(item.sku) ?? str(obj(item.product).sku);
    if (!sku) {
      throw new ChannelMappingError("channel-line-without-sku", `"${str(obj(item.product).name) ?? str(item.name) ?? "An item"}" has no SKU.`);
    }
    return {
      sku,
      quantity: Math.max(1, Math.round(num(item.quantity) ?? 1)),
      unitPriceMinor: toMinor(item.price ?? obj(item.product).price),
      currency,
    };
  });
  const method = (str(d.payment_method) ?? "cod").toLowerCase();
  const name = str(d.full_name) ?? str(d.name) ?? str(obj(d.customer).name);
  return {
    externalId: id,
    externalNumber: str(d.short_id) ?? str(d.order_number),
    request: {
      customer: name ? { phone, fullName: name } : { phone },
      address: { line1, governorate },
      lines,
      payment: { method: method.includes("cod") || method.includes("cash") ? "cod" : "prepaid" },
      channel: "easyorders",
      externalOrderId: id,
    },
  };
}

const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Salla signs with HMAC-SHA256 of the raw body in `x-salla-signature` (hex). */
export function verifySalla(rawBody: string | undefined, headers: Record<string, unknown>, secret: string | undefined): boolean {
  const sig = headers["x-salla-signature"];
  if (!rawBody || !secret || typeof sig !== "string") return false;
  return safeEqual(sig, createHmac("sha256", secret).update(rawBody, "utf8").digest("hex"));
}

/** EasyOrders sends the shared secret as a header (`secret` or `x-webhook-secret`). */
export function verifyEasyOrders(headers: Record<string, unknown>, secret: string | undefined): boolean {
  const given = headers["secret"] ?? headers["x-webhook-secret"] ?? headers["authorization"];
  if (!secret || typeof given !== "string") return false;
  return safeEqual(given.replace(/^Bearer\s+/i, ""), secret);
}
