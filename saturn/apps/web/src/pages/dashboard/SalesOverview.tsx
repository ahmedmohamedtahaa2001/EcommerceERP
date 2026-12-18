import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import {
  Card,
  ErrorState,
  Segmented,
  Skeleton,
  StatCard,
} from "../../components/ui";
import { getProductPerformance } from "../../lib/api/products";
import { getOrdersSummary } from "../../lib/api/orders";
import { summaryCounts } from "../../lib/orders/ranges";
import { formatMoney, formatNumber } from "../../lib/format";
import { useLocale, useT } from "../../lib/i18n";
import { ORDER_STAGES, comparePeriods } from "../../lib/orders/stages";
import { DailyBars, formatCompactMoney } from "../analytics/charts";
import { ProductThumb } from "../products/ProductsPage";
import { BarChartIcon, PackageIcon, ShoppingCartIcon, WalletIcon } from "../../layout/icons";

export const PERIODS = [7, 30, 90] as const;

interface Day {
  date: string;
  units: number;
  revenueMinor?: number;
}

/**
 * Sums days into 7-day buckets counted back from the last day, so the
 * newest bucket is always a full week. Each bucket is keyed by its first day.
 */
export function weekly<T extends Day>(days: readonly T[]): Day[] {
  const out: Day[] = [];
  for (let end = days.length; end > 0; end -= 7) {
    const chunk = days.slice(Math.max(0, end - 7), end);
    const first = chunk[0];
    if (!first) continue;
    out.unshift({
      date: first.date,
      units: chunk.reduce((sum, d) => sum + d.units, 0),
      revenueMinor: chunk.reduce((sum, d) => sum + (d.revenueMinor ?? 0), 0),
    });
  }
  return out;
}
export type Period = (typeof PERIODS)[number];

/**
 * Sales at a glance: revenue, orders, units and average order value against
 * the previous period, a daily chart (hover for the day), the best sellers
 * and where today's orders stand. Numbers come from order lines; cancelled
 * and returned orders are not counted as sales.
 */
export function SalesOverview({ days }: { days: Period }) {
  const t = useT();
  const [metric, setMetric] = useState<"revenue" | "units">("revenue");

  const current = useQuery({
    queryKey: ["analytics", "products", days],
    queryFn: () => getProductPerformance(days, 10),
    placeholderData: (previous) => previous,
    staleTime: 60_000,
  });
  // Twice the period: the earlier half is the comparison.
  const both = useQuery({
    queryKey: ["analytics", "products", days * 2, "compare"],
    queryFn: () => getProductPerformance(days * 2, 1),
    placeholderData: (previous) => previous,
    staleTime: 60_000,
  });

  const data = current.data;
  const currency = data?.currency ?? "EGP";
  const daily = both.data?.daily ?? [];
  const revenue = comparePeriods(daily, days, (d) => d.revenueMinor);
  const units = comparePeriods(daily, days, (d) => d.units);
  const prevOrders = both.data && data ? both.data.totals.orders - data.totals.orders : 0;
  const ordersChange =
    data && prevOrders > 0 ? (data.totals.orders - prevOrders) / prevOrders : null;
  const aov = data && data.totals.orders > 0 ? data.totals.revenueMinor / data.totals.orders : 0;
  const prevAov = prevOrders > 0 ? revenue.previous / prevOrders : 0;
  const aovChange = prevAov > 0 ? (aov - prevAov) / prevAov : null;
  const vs = t("dashboard.sales.vsPrevious", { days: formatNumber(days) });
  const lastDays = (data?.daily ?? []).slice(-Math.min(days, 30));

  return (
    <section aria-labelledby="dash-sales" className="flex flex-col gap-4">
      <h2 id="dash-sales" className="sr-only">
        {t("dashboard.sales.title")}
      </h2>
      {current.isError ? (
        <ErrorState error={current.error} onRetry={() => void current.refetch()} className="rounded-lg bg-surface" />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
            <StatCard
              label={t("dashboard.sales.revenue")}
              value={<span dir="ltr">{formatMoney(data?.totals.revenueMinor ?? 0, currency)}</span>}
              icon={<WalletIcon />}
              tone="primary"
              delta={revenue.change}
              deltaLabel={vs}
              sparkline={lastDays.map((d) => d.revenueMinor)}
              loading={current.isLoading}
              to="/analytics"
            />
            <StatCard
              label={t("dashboard.sales.orders")}
              value={formatNumber(data?.totals.orders ?? 0)}
              icon={<ShoppingCartIcon />}
              tone="info"
              delta={ordersChange}
              deltaLabel={vs}
              hint={vs}
              loading={current.isLoading}
              to="/orders"
            />
            <StatCard
              label={t("dashboard.sales.units")}
              value={formatNumber(data?.totals.units ?? 0)}
              icon={<PackageIcon />}
              tone="success"
              delta={units.change}
              deltaLabel={vs}
              sparkline={lastDays.map((d) => d.units)}
              loading={current.isLoading}
              to="/products"
            />
            <StatCard
              label={t("dashboard.sales.aov")}
              value={<span dir="ltr">{formatMoney(Math.round(aov), currency)}</span>}
              icon={<BarChartIcon />}
              tone="warning"
              delta={aovChange}
              deltaLabel={vs}
              hint={t("dashboard.sales.aovHint")}
              loading={current.isLoading}
            />
          </div>

          <div className="grid gap-3 lg:grid-cols-3 [&>*]:min-w-0">
            <Card className="p-5 lg:col-span-2">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-body1 font-semibold text-ink-900">
                  {t(days === 90 ? "dashboard.sales.trendWeekly" : "dashboard.sales.trend")}
                </h3>
                <Segmented
                  ariaLabel={t("dashboard.sales.metric")}
                  options={[
                    { value: "revenue" as const, label: t("dashboard.sales.revenue") },
                    { value: "units" as const, label: t("dashboard.sales.units") },
                  ]}
                  value={metric}
                  onChange={setMetric}
                />
              </div>
              {current.isLoading ? (
                <Skeleton className="h-40 w-full" />
              ) : (
                <DailyBars
                  days={days === 90 ? weekly(data?.daily ?? []) : (data?.daily ?? [])}
                  metric={metric}
                  currency={currency}
                  height={180}
                  ariaLabel={t("dashboard.sales.trendAria", {
                    days,
                    total:
                      metric === "revenue"
                        ? formatCompactMoney(data?.totals.revenueMinor ?? 0, currency)
                        : formatNumber(data?.totals.units ?? 0),
                  })}
                />
              )}
            </Card>
            <TopProducts
              loading={current.isLoading}
              items={data?.topByRevenue.slice(0, 5) ?? []}
              currency={currency}
            />
          </div>
        </>
      )}
    </section>
  );
}

function TopProducts({
  items,
  currency,
  loading,
}: {
  items: ReadonlyArray<{ productId: string; nameEn: string; nameAr: string; image: string | null; units: number; revenueMinor: number }>;
  currency: string;
  loading: boolean;
}) {
  const t = useT();
  const { locale } = useLocale();
  const max = Math.max(...items.map((i) => i.revenueMinor), 1);
  return (
    <Card className="flex flex-col p-5">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="text-body1 font-semibold text-ink-900">{t("dashboard.sales.topProducts")}</h3>
        <Link to="/analytics" className="text-caption font-semibold text-primary hover:underline">
          {t("dashboard.sales.seeAll")}
        </Link>
      </div>
      {loading ? (
        <Skeleton className="h-40 w-full" />
      ) : items.length === 0 ? (
        <p className="py-8 text-center text-body2 text-ink-600">{t("dashboard.sales.noSales")}</p>
      ) : (
        <ol className="flex flex-col gap-3">
          {items.map((p, index) => (
            <li key={p.productId}>
              <Link
                to={`/products/${p.productId}`}
                className="group flex items-center gap-3 rounded-md outline-none"
              >
                <span className="w-4 text-caption font-bold text-ink-500">{index + 1}</span>
                <ProductThumb src={p.image} alt="" name={locale === "ar" ? p.nameAr : p.nameEn} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-body2 font-semibold text-ink-900 group-hover:text-primary">
                      {locale === "ar" ? p.nameAr : p.nameEn}
                    </span>
                    <span className="shrink-0 text-caption font-semibold text-ink-900 tabular-nums" dir="ltr">
                      {formatCompactMoney(p.revenueMinor, currency)}
                    </span>
                  </span>
                  <span className="mt-1 flex items-center gap-2">
                    <span className="h-1.5 flex-1 overflow-hidden rounded-pill bg-ink-100" aria-hidden="true">
                      <span
                        className="block h-full rounded-pill bg-primary"
                        style={{ width: `${Math.max((p.revenueMinor / max) * 100, 4)}%` }}
                      />
                    </span>
                    <span className="text-caption text-ink-500">
                      {t("dashboard.sales.unitsShort", { units: formatNumber(p.units) })}
                    </span>
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}

/**
 * Every order by stage as one proportional bar plus a labelled list (the
 * list is the accessible version and the click target). Open stages come
 * first; finished ones are greyed so "open" never mixes with "done".
 */
export function OrdersByStage() {
  const t = useT();
  // Counts only: the server adds them up, no order rows are downloaded.
  const orders = useQuery({
    queryKey: ["orders", "summary", "all", "", ""],
    queryFn: () => getOrdersSummary({}),
    staleTime: 30_000,
  });
  if (orders.isLoading) return <Skeleton className="h-36 w-full rounded-lg" />;
  if (orders.isError || !orders.data) return null;
  const { byStage, total } = summaryCounts(orders.data.statuses);
  const open = byStage.action + byStage.preparing + byStage.shipping;
  const OPEN_STAGES = new Set(["action", "preparing", "shipping"]);
  return (
    <section aria-labelledby="dash-stages" className="rounded-lg bg-surface p-5 shadow-sm">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="dash-stages" className="text-body1 font-semibold text-ink-900">{t("dashboard.stages.title")}</h2>
        <span className="text-small text-ink-600">
          {t("dashboard.stages.summary", { open: formatNumber(open), total: formatNumber(total) })}
        </span>
      </div>
      {total > 0 ? (
        <div className="mb-4 flex h-2.5 w-full gap-0.5 overflow-hidden rounded-pill" aria-hidden="true">
          {ORDER_STAGES.filter((stage) => byStage[stage.id] > 0).map((stage) => (
            <span
              key={stage.id}
              className={`h-full first:rounded-s-pill last:rounded-e-pill ${OPEN_STAGES.has(stage.id) ? "" : "opacity-40"}`}
              style={{ width: `${(byStage[stage.id] / total) * 100}%`, background: stage.color }}
            />
          ))}
        </div>
      ) : null}
      <ul role="list" className="grid grid-cols-2 gap-1 sm:grid-cols-3 lg:grid-cols-6">
        {ORDER_STAGES.map((stage) => {
          const count = byStage[stage.id];
          const pct = total > 0 ? Math.round((count / total) * 100) : 0;
          return (
            <li key={stage.id}>
              <Link
                to={`/orders?stage=${stage.id}&range=all`}
                className="group flex flex-col rounded-md px-2.5 py-2 transition-colors hover:bg-ink-100/70"
              >
                <span className="flex items-center gap-1.5 text-small text-ink-600 group-hover:text-ink-900">
                  <span
                    aria-hidden="true"
                    className={`h-2 w-2 shrink-0 rounded-full ${OPEN_STAGES.has(stage.id) ? "" : "opacity-50"}`}
                    style={{ background: stage.color }}
                  />
                  {t(`orders.stage.${stage.id}`)}
                </span>
                <span className="mt-0.5 flex items-baseline gap-1.5">
                  <span className="text-subtitle1 font-semibold text-ink-900 tabular-nums">{formatNumber(count)}</span>
                  <span className="text-caption text-ink-500 tabular-nums">{formatNumber(pct)}%</span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
