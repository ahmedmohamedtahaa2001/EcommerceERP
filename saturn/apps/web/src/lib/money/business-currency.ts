import { useQuery } from "@tanstack/react-query";

import { getCompany } from "../api/company";

/**
 * The business currency (Settings → Company; it follows the linked Shopify
 * store). Use it to label amounts the server returns without a currency, never
 * a hard-coded code. `null` while it loads.
 */
export function useBusinessCurrency(): string | null {
  const query = useQuery({ queryKey: ["company"], queryFn: getCompany, staleTime: 5 * 60_000 });
  return query.data?.defaultCurrency ?? null;
}
