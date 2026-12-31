/**
 * The one Shopify Admin API version SATURN speaks. Shopify serves a version
 * for about a year; a request to an older one is answered by the oldest
 * version still served, with that version's rules, so an outdated number does
 * not fail at once: some writes start to be refused.
 * https://shopify.dev/docs/api/usage/versioning
 *
 * Moving to a newer one: check every document against its schema, read its
 * release notes, then change both lines below. The Health page warns before
 * the end date (`apiVersionNotice`).
 *
 * 2026-07 and not 2026-10: from 2026-10 an address edit recalculates the
 * order's taxes in Shopify, which has not been looked at here.
 */
export const SHOPIFY_API_VERSION = "2026-07";
export const SHOPIFY_API_VERSION_ENDS = "2027-07-16T15:00:00Z";
/** How long before the end the Health page starts to warn. */
const WARN_BEFORE_MS = 60 * 86_400_000;

export function adminGraphqlUrl(shop: string): string {
  return `https://${shop}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`;
}

/** Whether the version needs replacing: soon, or already past its end. Pure. */
export function apiVersionNotice(now: Date, ends: string = SHOPIFY_API_VERSION_ENDS): "ending" | "ended" | null {
  const left = Date.parse(ends) - now.getTime();
  if (left <= 0) return "ended";
  return left <= WARN_BEFORE_MS ? "ending" : null;
}
