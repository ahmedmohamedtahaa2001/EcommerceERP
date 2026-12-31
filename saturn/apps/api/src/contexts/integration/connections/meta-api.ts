import { apiVersionNotice } from "../integrations/shopify/admin-api";

/**
 * The one version of Meta's Graph API SATURN speaks (WhatsApp messages,
 * templates, the connection test). Meta serves a version for about two years;
 * a request to an ended one is answered by the next version still served.
 * https://developers.facebook.com/docs/graph-api/changelog/versions
 *
 * v25.0 and not a newer one: its end date is published, and it changes
 * nothing for WhatsApp after v24. From v21 to v25 three things did change:
 * error 132018 for a wrong template value (v23), `conversation` is no longer
 * in delivery reports (v24), error 131059 for a wrong page mark in the
 * template list (v24). SATURN reads none of what was removed.
 *
 * Moving to a newer one: read its changelog, then change both lines below.
 */
export const META_API_VERSION = "v25.0";
export const META_API_VERSION_ENDS = "2028-07-29T00:00:00Z";

/** An address under Graph; every part of the path is escaped. */
export const graphUrl = (...path: string[]): string =>
  ["https://graph.facebook.com", META_API_VERSION, ...path.map(encodeURIComponent)].join("/");

/** Whether the version needs replacing: within 60 days of its end, or past it. */
export const metaVersionNotice = (now: Date): "ending" | "ended" | null => apiVersionNotice(now, META_API_VERSION_ENDS);
