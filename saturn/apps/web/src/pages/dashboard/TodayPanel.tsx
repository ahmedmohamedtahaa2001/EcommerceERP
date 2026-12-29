import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import { apiFetch } from "../../lib/api/client";
import { formatMoney, formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Card, ErrorState, Skeleton } from "../../components/ui";

interface TodayDigest {
  lateOrders: { count: number; valueMinor: number; examples: Array<{ id: string; number: string; days: number }> };
  lowStock: { count: number; examples: Array<{ sku: string; available: number }> };
  failedDeliveries: { count: number };
  unansweredTickets: { count: number; overdue: number };
  /** Null for people who may not read finance. */
  codUnpaid: { count: number; valueMinor: number } | null;
  shippedNotConfirmed: { count: number; valueMinor: number | null };
  syncProblem: boolean;
}

/**
 * "What needs me today": only the items that have something waiting, each a
 * link straight to the work. When nothing is waiting, it says so.
 */
export function TodayPanel() {
  const t = useT();
  const q = useQuery({
    queryKey: ["dashboard-today"],
    queryFn: () => apiFetch<TodayDigest>("/v1/dashboard/today"),
    refetchInterval: 120_000,
  });
  if (q.isLoading) return <Skeleton className="h-24" />;
  const d = q.data;
  if (!d) return q.isError ? <Card><ErrorState error={q.error} onRetry={() => void q.refetch()} /></Card> : null;
  const items = [
    d.lateOrders.count > 0 && {
      key: "late",
      tone: "alert",
      to: "/orders",
      title: t("today.late", { n: formatNumber(d.lateOrders.count) }),
      detail: `${formatMoney(d.lateOrders.valueMinor)} · ${d.lateOrders.examples.map((e) => `${e.number} (${t("today.days", { n: e.days })})`).join(", ")}`,
    },
    d.lowStock.count > 0 && {
      key: "stock",
      tone: "warning",
      to: "/inventory/availability",
      title: t("today.lowStock", { n: formatNumber(d.lowStock.count) }),
      detail: d.lowStock.examples.map((e) => `${e.sku}: ${formatNumber(e.available)}`).join(" · "),
    },
    d.failedDeliveries.count > 0 && {
      key: "failed",
      tone: "alert",
      to: "/returns",
      title: t("today.failed", { n: formatNumber(d.failedDeliveries.count) }),
      detail: t("today.failedHint"),
    },
    d.unansweredTickets.count > 0 && {
      key: "tickets",
      tone: d.unansweredTickets.overdue > 0 ? "alert" : "warning",
      to: "/support",
      title: t("today.tickets", { n: formatNumber(d.unansweredTickets.count) }),
      detail: d.unansweredTickets.overdue > 0 ? t("today.ticketsOverdue", { n: d.unansweredTickets.overdue }) : t("today.ticketsHint"),
    },
    d.codUnpaid !== null && d.codUnpaid.count > 0 && {
      key: "cod",
      tone: "warning",
      to: "/finance/cod",
      title: t("today.cod", { n: formatNumber(d.codUnpaid.count) }),
      detail: formatMoney(d.codUnpaid.valueMinor),
    },
    d.shippedNotConfirmed.count > 0 && {
      key: "unconfirmed",
      tone: "warning",
      to: "/shipping?tab=matching",
      title: `${t("dashboard.att.unlinked")}: ${formatNumber(d.shippedNotConfirmed.count)}`,
      detail: d.shippedNotConfirmed.valueMinor === null ? "" : t("dashboard.att.unlinkedDetail", { amount: formatMoney(d.shippedNotConfirmed.valueMinor) }),
    },
    d.syncProblem && {
      key: "sync",
      tone: "warning",
      to: "/integrations",
      title: t("today.sync"),
      detail: t("today.syncHint"),
    },
  ].filter(Boolean) as Array<{ key: string; tone: "alert" | "warning"; to: string; title: string; detail: string }>;

  return (
    <Card className="p-4">
      <h2 className="font-semibold">{t("today.title")}</h2>
      {items.length === 0 ? (
        <p className="mt-2 flex items-center gap-2 text-body2 text-success">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
          {t("today.allClear")}
        </p>
      ) : (
        <ul className="mt-3 grid gap-2 md:grid-cols-2 xl:grid-cols-3">
          {items.map((item) => (
            <li key={item.key}>
              <Link
                to={item.to}
                className={`block h-full rounded-lg border-s-4 bg-ink-100/50 p-3 transition-colors duration-150 hover:bg-ink-100 ${item.tone === "alert" ? "border-alert" : "border-warning"}`}
              >
                <span className="block font-semibold text-ink-900">{item.title}</span>
                <span className="mt-0.5 block truncate text-caption text-ink-600">{item.detail}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
