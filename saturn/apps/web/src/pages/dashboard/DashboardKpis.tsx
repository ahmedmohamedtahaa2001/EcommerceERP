import { Link } from "react-router-dom";
import type { ReactNode } from "react";

import { useT } from "../../lib/i18n";
import { formatNumber } from "../../lib/format";
import { useQuery } from "@tanstack/react-query";

import { StatCard } from "../../components/ui";
import { useSession } from "../..//lib/auth/store";
import { getOrdersSummary } from "../../lib/api/orders";
import { listReorderSuggestions } from "../../lib/api/inventory";
import { getDailyReport } from "../../lib/api/reports";
import { isoDay } from "../reports/report-format";

export interface DashboardKpisProps {
  /** Count of open exceptions; `undefined` while the query is loading. */
  openExceptions: number | undefined;
  isLoading: boolean;
}

const ICON_PROPS = {
  width: 18,
  height: 18,
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 2,
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
} as const;

function AlertIcon() {
  return (
    <svg {...ICON_PROPS}>
      <path d="m10.3 3.9-8.5 14.2A2 2 0 0 0 3.5 21h17a2 2 0 0 0 1.7-2.9L13.7 3.9a2 2 0 0 0-3.4 0Z" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </svg>
  );
}

function PauseIcon() {
  return (
    <svg {...ICON_PROPS}>
      <rect x="7" y="5" width="3" height="14" rx="1" />
      <rect x="14" y="5" width="3" height="14" rx="1" />
    </svg>
  );
}

function BoxIcon() {
  return (
    <svg {...ICON_PROPS}>
      <path d="M21 8v8a2 2 0 0 1-1 1.7l-7 4a2 2 0 0 1-2 0l-7-4A2 2 0 0 1 3 16V8a2 2 0 0 1 1-1.7l7-4a2 2 0 0 1 2 0l7 4A2 2 0 0 1 21 8Z" />
      <path d="m3.3 7 8.7 5 8.7-5" />
      <path d="M12 22V12" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg {...ICON_PROPS}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

function useCan(permission: string): boolean {
  const { session } = useSession();
  return session?.user.permissions?.includes(permission) ?? false;
}

/** A KPI tile that links to the screen behind its number; a dash means no access or no answer. */
function LinkedStat({
  to,
  label,
  hint,
  icon,
  value,
  loading,
  accessibilityLabel,
}: {
  to: string;
  label: string;
  hint: string;
  icon: ReactNode;
  value: number | undefined;
  loading: boolean;
  accessibilityLabel: string;
}) {
  return (
    <Link
      to={to}
      aria-label={value === undefined ? accessibilityLabel : `${accessibilityLabel}: ${value}`}
      className="group rounded-lg border border-ink-200 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary hover:shadow-md"
    >
      <StatCard
        label={label}
        value={value === undefined ? "—" : formatNumber(value)}
        hint={hint}
        icon={icon}
        loading={loading}
      />
    </Link>
  );
}

/** KPI row: every tile reads a real source; nothing is estimated or invented. */
export function DashboardKpis({
  openExceptions,
  isLoading,
  withoutQueues = false,
}: DashboardKpisProps & {
  /** The "needs you now" panel already shows problems and held orders. */
  withoutQueues?: boolean;
}) {
  const t = useT();
  const canOrders = useCan("orders:read");
  const canInventory = useCan("inventory:read");
  const canReports = useCan("reports:read");
  const today = isoDay(new Date());

  // Exact count from the all-time summary (no order rows downloaded).
  const onHold = useQuery({
    queryKey: ["orders", "summary", "all-time"],
    queryFn: () => getOrdersSummary({}),
    select: (summary) => summary.statuses.find((s) => s.status === "on_hold")?.count ?? 0,
    enabled: canOrders && !withoutQueues,
  });
  const lowStock = useQuery({
    queryKey: ["reorder-suggestions"],
    queryFn: listReorderSuggestions,
    enabled: canInventory,
  });
  const daily = useQuery({
    queryKey: ["reports", "daily", today],
    queryFn: () => getDailyReport(today),
    enabled: canReports,
  });

  return (
    <section
      aria-label={t("dashboard.title")}
      className={`grid grid-cols-1 gap-4 sm:grid-cols-2 ${withoutQueues ? "" : "lg:grid-cols-4"}`}
    >
      {withoutQueues ? null : (
        <>
      <LinkedStat
        to="/exceptions"
        label={t("dashboard.kpi.openExceptions")}
        hint={t("dashboard.kpi.openExceptionsHint")}
        icon={<AlertIcon />}
        value={openExceptions}
        loading={isLoading && openExceptions === undefined}
        accessibilityLabel={t("dashboard.kpi.openExceptionsAlt")}
      />
      <LinkedStat
        to="/orders?status=on_hold&range=all"
        label={t("dashboard.kpi.onHoldOrders")}
        hint={t("dashboard.kpi.onHoldHint")}
        icon={<PauseIcon />}
        value={onHold.data}
        loading={onHold.isLoading && canOrders}
        accessibilityLabel={t("dashboard.kpi.onHoldOrdersAlt")}
      />
        </>
      )}
      <LinkedStat
        to="/inventory/availability"
        label={t("dashboard.kpi.lowStock")}
        hint={t("dashboard.kpi.lowStockHint")}
        icon={<BoxIcon />}
        value={lowStock.data?.suggestions.length}
        loading={lowStock.isLoading && canInventory}
        accessibilityLabel={t("dashboard.kpi.lowStockAlt")}
      />
      <LinkedStat
        to="/reports"
        label={t("dashboard.kpi.ordersToday")}
        hint={t("dashboard.kpi.ordersTodayHint")}
        icon={<PlusIcon />}
        value={daily.data?.ordersCreated}
        loading={daily.isLoading && canReports}
        accessibilityLabel={t("dashboard.kpi.ordersTodayAlt")}
      />
    </section>
  );
}