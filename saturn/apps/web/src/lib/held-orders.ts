import type { ShopifyOrderImport } from "./api/shopify";

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** Why an import failed, in the reader's language, keeping the SKU when the server named one. */
export function importProblem(
  item: Pick<ShopifyOrderImport, "errorCode" | "errorDetail">,
  t: Translate,
): string {
  if (item.errorCode === null) return t("held.interrupted");
  if (badPhone(item)) return t("held.badPhone");
  const key = `problem.${item.errorCode}`;
  const label = t(key);
  const base = label === key ? t("shopify.imports.unknownProblem") : label;
  const sku = /sku: (.+)$/.exec(item.errorDetail ?? "")?.[1];
  return sku ? `${base} (SKU: ${sku})` : base;
}

const badPhone = (item: Pick<ShopifyOrderImport, "errorCode" | "errorDetail">) =>
  item.errorCode === "invalid-request" && (item.errorDetail ?? "").startsWith("customer.phone");

/**
 * Where the fix is made: in Shopify (the order itself is wrong; SATURN reads
 * the corrected order at the next sync), here (a product is missing), or
 * nowhere (the import only stopped, so trying again is enough).
 */
export function heldFix(item: Pick<ShopifyOrderImport, "errorCode" | "errorDetail">): "shopify" | "product" | "retry" {
  if (item.errorCode === "unknown-sku") return "product";
  if (item.errorCode === "shopify-order-incomplete") return "retry";
  if (item.errorCode === "invalid-request" || (item.errorCode?.startsWith("shopify-") ?? false)) return "shopify";
  return "retry";
}
