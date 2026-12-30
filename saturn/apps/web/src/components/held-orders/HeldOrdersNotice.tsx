import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import { listHeldShopifyOrders } from "../../lib/api/shopify";
import { formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";

/** Read together by the notice and the page, so both always show the same number. */
export const HELD_QUERY = {
  queryKey: ["shopify-imports", "held"],
  queryFn: listHeldShopifyOrders,
  refetchInterval: 60_000,
} as const;

/** On the Orders page: store orders that are not in the list below, and why that matters. */
export function HeldOrdersNotice() {
  const t = useT();
  const { data } = useQuery(HELD_QUERY);
  if (!data || data.total === 0) return null;
  return (
    <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning bg-warning/10 px-4 py-3">
      <p className="text-ink-900">
        <span className="font-semibold">{t("held.notice", { count: formatNumber(data.total) })}</span>{" "}
        <span className="text-ink-700">{t("held.notice.hint")}</span>
      </p>
      <Link to="/orders/held" className="font-semibold text-primary hover:underline">{t("held.notice.open")}</Link>
    </div>
  );
}
