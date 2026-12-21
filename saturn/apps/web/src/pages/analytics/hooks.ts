import { useQuery } from "@tanstack/react-query";

import { listLocations } from "../../lib/api/inventory";
import { listExceptions, type OrderException } from "../../lib/api/orders";
import { getCatalogSummary, type CatalogSummary } from "../../lib/api/products";

/**
 * Server-state hooks + pure aggregations for the analytics page. Everything
 * computed here comes from real list endpoints (`/v1/exceptions`,
 * `/v1/products`, `/v1/locations`); KPIs without a backend source are NOT
 * fabricated — they render as roadmap cards in the view.
 */

/** Open exceptions only; `dueAt` drives the overdue count. */
export function useOpenExceptionsQuery(enabled = true) {
  return useQuery({
    queryKey: ["exceptions", "open"],
    enabled,
    queryFn: () => listExceptions({ status: "open" }),
    select: (data) => data.exceptions,
    staleTime: 30_000,
  });
}

/** Status counts only (the catalog summary), not every product. */
export function useProductsQuery(enabled = true) {
  return useQuery({
    queryKey: ["products", "summary"],
    enabled,
    queryFn: ({ signal }) => getCatalogSummary(signal),
    staleTime: 60_000,
  });
}

export function useLocationsQuery(enabled = true) {
  return useQuery({
    queryKey: ["locations"],
    enabled,
    queryFn: listLocations,
    select: (data) => data.locations,
    staleTime: 60_000,
  });
}

export interface ReasonCount {
  code: string;
  count: number;
}

export interface ExceptionStats {
  open: number;
  /** Open exceptions whose `dueAt` has already passed. */
  overdue: number;
  /** reason_code distribution, most frequent first. */
  reasons: readonly ReasonCount[];
}

/** Pure: open-exception totals + reason_code distribution (real data only). */
export function summarizeExceptions(
  exceptions: readonly OrderException[],
  now: number = Date.now(),
): ExceptionStats {
  const counts = new Map<string, number>();
  let overdue = 0;
  for (const exception of exceptions) {
    if (exception.status !== "open") {
      continue;
    }
    counts.set(
      exception.reasonCode,
      (counts.get(exception.reasonCode) ?? 0) + 1,
    );
    if (new Date(exception.dueAt).getTime() < now) {
      overdue += 1;
    }
  }
  const reasons = Array.from(counts, ([code, count]) => ({ code, count })).sort(
    (a, b) => b.count - a.count || a.code.localeCompare(b.code),
  );
  return { open: exceptions.length, overdue, reasons };
}

export interface StatusCount {
  status: string;
  count: number;
}

export interface ProductStats {
  total: number;
  statuses: readonly StatusCount[];
}

const PRODUCT_STATUS_ORDER = ["active", "draft", "archived"] as const;

/** Pure: product counts per known status (real data only). */
export function summarizeProducts(
  summary: Pick<CatalogSummary, "counts">,
): ProductStats {
  const statuses = PRODUCT_STATUS_ORDER.map((status) => ({
    status,
    count: summary.counts[status],
  }));
  return { total: summary.counts.total, statuses };
}

/** Reason codes that ship with translations (global `reason.*` keys + duplicate). */
const KNOWN_REASON_CODES = new Set([
  "ADDRESS_INCOMPLETE",
  "INVALID_PHONE",
  "PRODUCT_NOT_FOUND",
  "PRODUCT_NOT_ACTIVE",
  "INSUFFICIENT_STOCK",
  "PAYMENT_METHOD_NOT_ALLOWED",
  "DUPLICATE_SUSPECTED",
]);

export function isKnownReasonCode(code: string): boolean {
  return KNOWN_REASON_CODES.has(code);
}

/** Load state of one KPI source, for skeleton/error rendering. */
export interface KpiLoadState {
  /** "hidden": the person's role can't read this source, so nothing is shown. */
  state: "loading" | "error" | "ready" | "hidden";
  onRetry: () => void;
}

/** Everything the analytics view needs, already derived. */
export interface KpiSources {
  exceptions: KpiLoadState & { stats: ExceptionStats | undefined };
  products: KpiLoadState & { stats: ProductStats | undefined };
  locations: KpiLoadState & { count: number };
}
