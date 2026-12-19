import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { Card, CardHeader, Skeleton, StatusPill } from "../../components/ui";
import { getOrdersSummary, listOrdersPage } from "../../lib/api/orders";
import { formatMoney, formatNumber, formatRelative } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { summaryCounts } from "../../lib/orders/ranges";
import { ORDER_STAGES } from "../../lib/orders/stages";
import {
  ArrowUpRightIcon,
  BarChartIcon,
  ChevronRightIcon,
  PackageIcon,
  PhoneCheckIcon,
  PlusIcon,
  TruckIcon,
  WalletIcon,
} from "../../layout/icons";

const OPEN_STAGES = new Set(["action", "preparing", "shipping"]);

/**
 * Every order by stage, as a ranked list: one row per stage with a bar
 * scaled to the largest stage, the count and its share. Rows link to that
 * stage's orders. Open stages use their stage colour; finished ones are
 * muted so "open" never mixes with "done". Empty stages stay listed (a zero
 * is information) but recede.
 */
export function OrdersPipeline({ className = "" }: { className?: string }) {
  const t = useT();
  // Counts only: the server adds them up, no order rows are downloaded.
  const orders = useQuery({
    queryKey: ["orders", "summary", "all", "", ""],
    queryFn: () => getOrdersSummary({}),
    staleTime: 30_000,
  });
  if (orders.isError) return null;
  const counts = orders.data ? summaryCounts(orders.data.statuses) : null;
  const total = counts?.total ?? 0;
  const open = counts ? counts.byStage.action + counts.byStage.preparing + counts.byStage.shipping : 0;
  const largest = counts ? Math.max(1, ...ORDER_STAGES.map((stage) => counts.byStage[stage.id])) : 1;
  return (
    <Card className={`flex flex-col p-5 ${className}`}>
      <CardHeader
        id="dash-stages"
        title={t("dashboard.stages.title")}
        hint={counts ? t("dashboard.stages.summary", { open: formatNumber(open), total: formatNumber(total) }) : undefined}
        actions={
          <Link to="/orders?range=all" className="inline-flex items-center gap-1 text-small font-medium text-primary hover:text-primary-dark">
            {t("dashboard.latest.all")}
            <ArrowUpRightIcon size={14} className="rtl:-scale-x-100" />
          </Link>
        }
      />
      {!counts ? (
        <Skeleton className="mt-5 h-40 w-full" />
      ) : (
        <ul role="list" aria-labelledby="dash-stages" className="-mx-2 mt-4 flex flex-1 flex-col">
          {ORDER_STAGES.map((stage) => {
            const count = counts.byStage[stage.id];
            const pct = total > 0 ? Math.round((count / total) * 100) : 0;
            const isOpen = OPEN_STAGES.has(stage.id);
            const empty = count === 0;
            return (
              <li key={stage.id} className="flex flex-1 flex-col [&>a]:flex-1">
                <Link
                  to={`/orders?stage=${stage.id}&range=all`}
                  aria-label={t("dashboard.stages.rowAria", {
                    stage: t(`orders.stage.${stage.id}`),
                    count: formatNumber(count),
                    pct: formatNumber(pct),
                  })}
                  className="group grid grid-cols-[minmax(7rem,9rem)_1fr_auto] items-center gap-3 rounded-md px-2 py-2 transition-colors duration-150 hover:bg-surface-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                >
                  <span className={`flex items-center gap-2 text-small ${empty ? "text-ink-500" : "text-ink-800"} group-hover:text-ink-900`}>
                    <span
                      aria-hidden="true"
                      className={`h-2 w-2 shrink-0 rounded-full ${isOpen ? "" : "opacity-60"}`}
                      style={{ background: stage.color }}
                    />
                    {t(`orders.stage.${stage.id}`)}
                  </span>
                  <span aria-hidden="true" className="h-1.5 w-full overflow-hidden rounded-pill bg-ink-100">
                    <span
                      className={`block h-full origin-[inline-start] animate-area-in rounded-pill ${isOpen ? "" : "opacity-45"}`}
                      style={{ width: `${(count / largest) * 100}%`, background: stage.color }}
                    />
                  </span>
                  <span className="flex min-w-[5.5rem] items-baseline justify-end gap-2 tabular-nums">
                    <span className={`text-body2 font-semibold ${empty ? "text-ink-500" : "text-ink-900"}`}>{formatNumber(count)}</span>
                    <span className="w-9 text-end text-caption text-ink-500">{formatNumber(pct)}%</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

/** The eight newest orders, newest first, each a link to the order. */
export function LatestOrders({ className = "" }: { className?: string }) {
  const t = useT();
  const latest = useQuery({
    queryKey: ["orders", "latest", 8],
    queryFn: () => listOrdersPage({}, { limit: 8 }),
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
  const rows = latest.data?.orders ?? [];
  return (
    <Card className={`flex flex-col overflow-hidden ${className}`}>
      <CardHeader
        className="px-5 pb-3 pt-5"
        title={t("dashboard.latest.title")}
        hint={t("dashboard.latest.hint")}
        actions={
          <Link to="/orders?range=all" className="inline-flex items-center gap-1 text-small font-medium text-primary hover:text-primary-dark">
            {t("dashboard.latest.all")}
            <ArrowUpRightIcon size={14} className="rtl:-scale-x-100" />
          </Link>
        }
      />
      {latest.isLoading ? (
        <div className="flex flex-col gap-2 px-5 pb-5">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-11 w-full" />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <p className="px-5 pb-8 pt-4 text-body2 text-ink-600">{t("dashboard.latest.empty")}</p>
      ) : (
        <ul role="list" className="border-t border-ink-200">
          {rows.map((order) => (
            <li key={order.id} className="border-b border-ink-200 last:border-b-0">
              <Link
                to={`/orders/${encodeURIComponent(order.id)}`}
                className="group grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-5 py-3 transition-colors hover:bg-ink-100/50 sm:grid-cols-[6rem_minmax(0,1fr)_auto_auto_1rem]"
              >
                <span className="font-mono text-body2 font-semibold text-ink-900 group-hover:text-primary">{order.orderNumber}</span>
                <span className="order-3 min-w-0 truncate text-body2 text-ink-700 sm:order-none">
                  {order.customerName ?? "—"}
                  <span className="text-ink-500"> · {formatRelative(order.createdAt)}</span>
                </span>
                <span className="order-2 sm:order-none">
                  <StatusPill kind={{ type: "order", status: order.status }} />
                </span>
                <span className="order-4 text-end text-body2 font-semibold text-ink-900 tabular-nums sm:order-none" dir="ltr">
                  {formatMoney(order.totalMinor, order.currency)}
                </span>
                <span aria-hidden="true" className="hidden text-ink-400 transition-transform group-hover:translate-x-0.5 group-hover:text-ink-700 rtl:-scale-x-100 rtl:group-hover:-translate-x-0.5 sm:block">
                  <ChevronRightIcon size={16} />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

interface QuickAction {
  to: string;
  label: string;
  hint: string;
  icon: ReactNode;
}

/** Shortcuts to the daily jobs the person may do (only those their role allows). */
export function QuickActions({
  permissions,
  className = "",
  layout = "column",
}: {
  permissions: readonly string[];
  className?: string;
  /** "column": a side panel (one tile per line on wide screens); "row": a full-width strip of tiles. */
  layout?: "column" | "row";
}) {
  const t = useT();
  const can = (p: string) => permissions.includes(p);
  const candidates: Array<QuickAction | null> = [
    can("orders:write") ? { to: "/orders/new", label: t("dashboard.quick.createOrder"), hint: t("dashboard.quick.createOrderHint"), icon: <PlusIcon /> } : null,
    can("orders:read") ? { to: "/confirmations", label: t("dashboard.quick.confirm"), hint: t("dashboard.quick.confirmHint"), icon: <PhoneCheckIcon /> } : null,
    can("orders:read") ? { to: "/shipping", label: t("dashboard.quick.ship"), hint: t("dashboard.quick.shipHint"), icon: <TruckIcon /> } : null,
    can("inventory:read") ? { to: "/inventory/availability", label: t("dashboard.quick.stock"), hint: t("dashboard.quick.stockHint"), icon: <PackageIcon /> } : null,
    can("finance:read") ? { to: "/finance/money", label: t("dashboard.quick.money"), hint: t("dashboard.quick.moneyHint"), icon: <WalletIcon /> } : null,
    can("reports:read") ? { to: "/reports", label: t("dashboard.quick.reports"), hint: t("dashboard.quick.reportsHint"), icon: <BarChartIcon /> } : null,
  ];
  const actions = candidates.filter((a): a is QuickAction => a !== null);
  if (actions.length === 0) return null;
  return (
    <Card variant="sunken" className={`flex flex-col p-5 ${className}`}>
      <CardHeader title={t("dashboard.quick.title")} />
      <ul
        role="list"
        className={`mt-3 grid flex-1 grid-cols-1 gap-2 sm:grid-cols-2 ${
          layout === "row" ? "lg:grid-cols-3" : "xl:auto-rows-fr xl:grid-cols-1"
        }`}
      >
        {actions.map((a) => (
          <li key={a.to} className="flex [&>a]:flex-1">
            <Link
              to={a.to}
              className="press group flex items-center gap-3 rounded-lg bg-surface px-3 py-2.5 shadow-sm transition-shadow duration-200 hover:shadow-md"
            >
              <span className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-primary-lightest text-primary-dark [&>svg]:h-4 [&>svg]:w-4">
                {a.icon}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-body2 font-medium text-ink-900">{a.label}</span>
                <span className="block truncate text-caption text-ink-600">{a.hint}</span>
              </span>
              <span aria-hidden="true" className="text-ink-400 transition-transform group-hover:translate-x-0.5 group-hover:text-ink-700 rtl:-scale-x-100 rtl:group-hover:-translate-x-0.5">
                <ChevronRightIcon size={16} />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}
