import { useInfiniteQuery, useQuery } from "@tanstack/react-query";

import { getCustomer, listCustomers, type CustomerFilters } from "../../lib/api/customers";
import { listOrders } from "../../lib/api/orders";

export function useCustomersQuery(q: string, filters: CustomerFilters = {}) {
  return useInfiniteQuery({
    queryKey: ["customers", q, JSON.stringify(filters)],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      listCustomers({ ...filters, q: q || undefined, cursor: pageParam }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
}

export function useCustomerQuery(id: string) {
  return useQuery({
    queryKey: ["customer", id],
    queryFn: () => getCustomer(id),
    enabled: id !== "",
  });
}

/** Order history is keyed by phone: the orders API filters on it, not on customer id. */
export function useCustomerOrdersQuery(phone: string | undefined) {
  return useQuery({
    queryKey: ["customer-orders", phone],
    queryFn: () => listOrders({ phone }),
    enabled: phone !== undefined && phone !== "",
  });
}
