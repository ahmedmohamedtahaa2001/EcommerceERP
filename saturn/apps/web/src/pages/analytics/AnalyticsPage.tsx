import { useQueryClient } from "@tanstack/react-query";

import { useSession } from "../../lib/auth/store";

import { AnalyticsView } from "./AnalyticsView";
import {
  summarizeExceptions,
  summarizeProducts,
  useLocationsQuery,
  useOpenExceptionsQuery,
  useProductsQuery,
  type KpiSources,
} from "./hooks";

/**
 * Analytics container (route `/analytics`): wires the three real list
 * queries and derives honest aggregates for the view. KPIs without any
 * backend source (COD collection, RTO, on-time delivery, dock-to-stock,
 * sell-through) are NOT computed here — the view renders them as roadmap
 * cards, never as fake numbers.
 */
export function AnalyticsPage() {
  const queryClient = useQueryClient();
  const { session } = useSession();
  const permissions = session?.user.permissions ?? [];
  // Each source is read only by roles allowed to: no error cards for the rest.
  const can = {
    exceptions: permissions.includes("orders:read"),
    products: permissions.includes("products:read"),
    locations: permissions.includes("inventory:read"),
  };
  const openExceptions = useOpenExceptionsQuery(can.exceptions);
  const products = useProductsQuery(can.products);
  const locations = useLocationsQuery(can.locations);

  const sources: KpiSources = {
    exceptions: {
      state: can.exceptions ? toLoadState(openExceptions.status) : "hidden",
      onRetry: () =>
        void queryClient.refetchQueries({ queryKey: ["exceptions"] }),
      stats:
        openExceptions.data === undefined
          ? undefined
          : summarizeExceptions(openExceptions.data),
    },
    products: {
      state: can.products ? toLoadState(products.status) : "hidden",
      onRetry: () =>
        void queryClient.refetchQueries({ queryKey: ["products"] }),
      stats:
        products.data === undefined
          ? undefined
          : summarizeProducts(products.data),
    },
    locations: {
      state: can.locations ? toLoadState(locations.status) : "hidden",
      onRetry: () =>
        void queryClient.refetchQueries({ queryKey: ["locations"] }),
      count: locations.data?.length ?? 0,
    },
  };

  return <AnalyticsView sources={sources} />;
}

function toLoadState(
  status: "pending" | "error" | "success",
): "loading" | "error" | "ready" {
  return status === "pending"
    ? "loading"
    : status === "error"
      ? "error"
      : "ready";
}
