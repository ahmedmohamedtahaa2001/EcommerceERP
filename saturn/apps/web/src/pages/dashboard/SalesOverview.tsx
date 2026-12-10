import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import {
  Card,
  DonutChart,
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

const PERIODS = [7, 30, 90] as const;
type Period = (typeof PERIODS)[number];

/**
 * Sales at a glance: revenue, orders, units and average order value against
 * the previous period, a daily chart (hover for the day), the best sellers
 * and where today's orders stand. Numbers come from order lines; cancelled
 * and returned orders are not counted as sales.
 */
export function SalesOverview({ canSeeOrders }: { canSeeOrders: boolean }) {
  const t = useT();
  const [days, setDays] = useState<Period>(30);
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
  const vs = t("dashboard.sales.vsPrevious", { days });
  const lastDays = (data?.daily ?? []).slice(-Math.min(days, 30));

  return (
    <section aria-labelledby="dash-sales" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 id="dash-sales" className="text-subtitle1 font-bold text-ink-900">
            {t("dashboard.sales.title")}
          </h2>
          <p className="text-caption text-ink-600">{t("dashboard.sales.basis")}</p>
        </div>
        <Segmented
          ariaLabel={t("dashboard.sales.period")}
          options={PERIODS.map((value) => ({ value, label: t("dashboard.sales.days", { days: value }) }))}
          value={days}
          onChange={setDays}
        />
      </div>

      {current.isError ? (
        <ErrorState error={current.error} onRetry={() => void current.refetch()} className="rounded-lg bg-surface" />
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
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

          <div className="grid gap-3 lg:grid-cols-3">
            <Card className="p-4 lg:col-span-2">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-body1 font-bold text-ink-900">{t("dashboard.sales.trend")}</h3>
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
                  days={data?.daily ?? []}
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
      {canSeeOrders ? <OrdersByStage /> : null}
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
    <Card className="flex flex-col p-4">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="text-body1 font-bold text-ink-900">{t("dashboard.sales.topProducts")}</h3>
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
                <span className="w-4 text-caption font-bold text-ink-400">{index + 1}</span>
                <ProductThumb src={p.image} alt="" />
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

/** Every order by stage; a slice or legend entry opens the list on that stage. */
function OrdersByStage() {
  const t = useT();
  const navigate = useNavigate();
  // Counts only: the server adds them up, no order rows are downloaded.
  const orders = useQuery({
    queryKey: ["orders", "summary", "all", "", ""],
    queryFn: () => getOrdersSummary({}),
    staleTime: 30_000,
  });
  if (orders.isLoading) return <Skeleton className="h-48 w-full rounded-lg" />;
  if (orders.isError || !orders.data) return null;
  const { byStage, total } = summaryCounts(orders.data.statuses);
  const open = byStage.action + byStage.preparing + byStage.shipping;
  return (
    <Card className="p-4">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-body1 font-bold text-ink-900">{t("dashboard.stages.title")}</h3>
        <span className="text-caption text-ink-600">{t("dashboard.stages.hint")}</span>
      </div>
      <DonutChart
        ariaLabel={t("dashboard.stages.aria", { total, open })}
        centerValue={formatNumber(open)}
        centerLabel={t("dashboard.stages.open")}
        formatValue={(v) => formatNumber(v)}
        slices={ORDER_STAGES.map((stage) => ({
          id: stage.id,
          label: t(`orders.stage.${stage.id}`),
          value: byStage[stage.id],
          color: stage.color,
        }))}
        onSelect={(id) => void navigate(`/orders?stage=${id}`)}
        className="sm:[&>ul]:max-w-md"
      />
    </Card>
  );
}
