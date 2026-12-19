import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import {
  AnimatedNumber,
  AreaChart,
  Card,
  CardHeader,
  DeltaBadge,
  ErrorState,
  Segmented,
  Skeleton,
  StatCard,
  type AreaPoint,
} from "../../components/ui";
import { getProductPerformance, type SalesDay } from "../../lib/api/products";
import { formatMoney, formatNumber } from "../../lib/format";
import { useLocale, useT } from "../../lib/i18n";
import { comparePeriods } from "../../lib/orders/stages";
import { formatCompactMoney } from "../analytics/charts";
import { ProductThumb } from "../products/ProductsPage";
import { ArrowUpRightIcon, BarChartIcon, PackageIcon, ShoppingCartIcon } from "../../layout/icons";
import { weekly, type Period } from "./SalesOverview";

type Metric = "revenue" | "units";

/** The two sales queries the dashboard shares (same keys as Analytics, so they cache together). */
export function useSales(days: Period) {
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
  return { current, both };
}

/**
 * Lines the current period up with the one before it, day by day (or week by
 * week for 90 days), so the dashed line is a true like-for-like comparison.
 */
export function comparisonPoints(daily: readonly SalesDay[], days: number, metric: Metric): AreaPoint[] {
  const pick = (d: { units: number; revenueMinor?: number }) => (metric === "revenue" ? d.revenueMinor ?? 0 : d.units);
  const recent = daily.slice(-days);
  const earlier = daily.length >= days * 2 ? daily.slice(-days * 2, -days) : [];
  const cur = days === 90 ? weekly(recent) : recent;
  const prev = days === 90 ? weekly(earlier) : earlier;
  return cur.map((d, i) => {
    const p = prev[i];
    return { key: d.date, value: pick(d), previous: p ? pick(p) : undefined };
  });
}

/**
 * The dashboard's focal panel: revenue (or units) for the period as one big
 * figure, its change against the previous period, and the two periods drawn
 * over each other. Below it, three supporting figures. All from
 * `/v1/analytics/products`; cancelled and returned orders are not sales.
 */
export function SalesHero({ days }: { days: Period }) {
  const t = useT();
  const { locale } = useLocale();
  const navigate = useNavigate();
  const [metric, setMetric] = useState<Metric>("revenue");
  const { current, both } = useSales(days);

  const data = current.data;
  const currency = data?.currency ?? "EGP";
  const daily = both.data?.daily ?? [];
  const revenue = comparePeriods(daily, days, (d) => d.revenueMinor);
  const units = comparePeriods(daily, days, (d) => d.units);
  const prevOrders = both.data && data ? both.data.totals.orders - data.totals.orders : 0;
  const ordersChange = data && prevOrders > 0 ? (data.totals.orders - prevOrders) / prevOrders : null;
  const aov = data && data.totals.orders > 0 ? data.totals.revenueMinor / data.totals.orders : 0;
  const prevAov = prevOrders > 0 ? revenue.previous / prevOrders : 0;
  const aovChange = prevAov > 0 ? (aov - prevAov) / prevAov : null;
  const vs = t("dashboard.sales.vsPrevious", { days: formatNumber(days) });
  const lastDays = (data?.daily ?? []).slice(-Math.min(days, 30));
  const points = comparisonPoints(daily, days, metric);
  const dateFmt = new Intl.DateTimeFormat(locale === "ar" ? "ar-EG" : "en-GB", { day: "numeric", month: "short" });
  const money = (v: number) => formatMoney(v, currency);
  const headline = metric === "revenue" ? data?.totals.revenueMinor ?? 0 : data?.totals.units ?? 0;
  const headlineChange = metric === "revenue" ? revenue.change : units.change;

  if (current.isError) {
    return <ErrorState error={current.error} onRetry={() => void current.refetch()} className="rounded-xl bg-surface" />;
  }

  return (
    <section aria-labelledby="dash-sales" className="flex flex-col gap-5">
      <Card variant="hero" className="rise overflow-hidden" style={{ ["--i" as string]: 1 }}>
        <div className="hero-surface flex flex-wrap items-start justify-between gap-4 border-b border-ink-200/70 px-5 pb-5 pt-5 sm:px-6">
          <div className="min-w-0">
            <h2 id="dash-sales" className="eyebrow">
              {t(metric === "revenue" ? "dashboard.hero.revenue" : "dashboard.hero.units", { days: formatNumber(days) })}
            </h2>
            {current.isLoading ? (
              <Skeleton className="mt-3 h-10 w-56" />
            ) : (
              <p className="figure mt-2 text-heading3 text-ink-900 sm:text-display" dir="ltr">
                <AnimatedNumber
                  value={headline}
                  format={metric === "revenue" ? money : (v) => formatNumber(v)}
                />
              </p>
            )}
            <p className="mt-2 flex flex-wrap items-center gap-2 text-small text-ink-600">
              {headlineChange !== null && !current.isLoading ? <DeltaBadge delta={headlineChange} label={vs} /> : null}
              <span>{headlineChange !== null ? vs : t("dashboard.hero.noComparison")}</span>
            </p>
          </div>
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
        <div className="px-4 pb-5 pt-5 sm:px-6">
          {current.isLoading || both.isLoading ? (
            <Skeleton className="h-[260px] w-full" />
          ) : (
            <AreaChart
              key={`${metric}-${days}`}
              points={points}
              height={240}
              ariaLabel={t("dashboard.sales.trendAria", {
                days,
                total: metric === "revenue" ? formatCompactMoney(headline, currency) : formatNumber(headline),
              })}
              formatKey={(key) => (days === 90 ? t("dashboard.hero.weekOf", { date: dateFmt.format(new Date(key)) }) : dateFmt.format(new Date(key)))}
              formatValue={metric === "revenue" ? money : (v) => formatNumber(v)}
              formatAxis={metric === "revenue" ? (v) => formatCompactMoney(v, currency) : (v) => formatNumber(Math.round(v))}
              currentLabel={t("dashboard.hero.thisPeriod")}
              previousLabel={t("dashboard.hero.previousPeriod")}
              onSelect={(i) => {
                const day = points[i]?.key;
                if (day && days !== 90) void navigate(`/orders?range=all&from=${day}&to=${day}`);
              }}
            />
          )}
        </div>
      </Card>

      <div className="kpi-strip rise grid grid-cols-1 sm:grid-cols-3" style={{ ["--i" as string]: 2 }}>
        <StatCard
          label={t("dashboard.sales.orders")}
          value={formatNumber(data?.totals.orders ?? 0)}
          count={{ value: data?.totals.orders ?? 0, format: (v) => formatNumber(v) }}
          icon={<ShoppingCartIcon />}
          delta={ordersChange}
          deltaLabel={vs}
          compare={ordersChange !== null ? vs : t("dashboard.hero.noComparison")}
          loading={current.isLoading}
          to="/orders?range=all"
        />
        <StatCard
          label={t("dashboard.sales.units")}
          value={formatNumber(data?.totals.units ?? 0)}
          count={{ value: data?.totals.units ?? 0, format: (v) => formatNumber(v) }}
          icon={<PackageIcon />}
          delta={units.change}
          deltaLabel={vs}
          compare={units.change !== null ? vs : t("dashboard.hero.noComparison")}
          sparkline={lastDays.map((d) => d.units)}
          loading={current.isLoading}
          to="/analytics"
        />
        <StatCard
          label={t("dashboard.sales.aov")}
          value={<span dir="ltr">{money(Math.round(aov))}</span>}
          icon={<BarChartIcon />}
          delta={aovChange}
          deltaLabel={vs}
          compare={t("dashboard.sales.aovHint")}
          loading={current.isLoading}
        />
      </div>
    </section>
  );
}

/** Best sellers by revenue for the period, with a share bar. */
export function TopProductsPanel({ days, className = "" }: { days: Period; className?: string }) {
  const t = useT();
  const { locale } = useLocale();
  const { current } = useSales(days);
  const items = current.data?.topByRevenue.slice(0, 5) ?? [];
  const currency = current.data?.currency ?? "EGP";
  const total = current.data?.totals.revenueMinor ?? 0;
  const max = Math.max(...items.map((i) => i.revenueMinor), 1);
  return (
    <Card className={`flex flex-col p-5 ${className}`}>
      <CardHeader
        title={t("dashboard.sales.topProducts")}
        hint={t("dashboard.top.hint", { days: formatNumber(days) })}
        actions={
          <Link to="/analytics" className="inline-flex items-center gap-1 text-small font-medium text-primary hover:text-primary-dark">
            {t("dashboard.sales.seeAll")}
            <ArrowUpRightIcon size={14} className="rtl:-scale-x-100" />
          </Link>
        }
      />
      {current.isLoading ? (
        <Skeleton className="mt-4 h-48 w-full" />
      ) : items.length === 0 ? (
        <p className="py-10 text-center text-body2 text-ink-600">{t("dashboard.sales.noSales")}</p>
      ) : (
        <ol className="mt-4 flex flex-1 flex-col">
          {items.map((p, index) => {
            const share = total > 0 ? Math.round((p.revenueMinor / total) * 100) : 0;
            return (
              <li key={p.productId} className="flex flex-1 flex-col [&>a]:flex-1">
                <Link
                  to={`/products/${p.productId}`}
                  className="group -mx-2 flex items-center gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-ink-100/70"
                >
                  <span className="w-4 text-center text-caption font-semibold text-ink-500 tabular-nums">{formatNumber(index + 1)}</span>
                  <ProductThumb src={p.image} alt="" name={locale === "ar" ? p.nameAr : p.nameEn} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-3">
                      <span className="truncate text-body2 font-medium text-ink-900 group-hover:text-primary">
                        {locale === "ar" ? p.nameAr : p.nameEn}
                      </span>
                      <span className="shrink-0 text-body2 font-semibold text-ink-900 tabular-nums" dir="ltr">
                        {formatCompactMoney(p.revenueMinor, currency)}
                      </span>
                    </span>
                    <span className="mt-1.5 flex items-center gap-2">
                      <span className="h-1 flex-1 overflow-hidden rounded-pill bg-ink-100" aria-hidden="true">
                        <span
                          className="block h-full rounded-pill bg-[rgb(var(--color-chart-series1))] transition-[width] duration-700 ease-out"
                          style={{ width: `${Math.max((p.revenueMinor / max) * 100, 3)}%` }}
                        />
                      </span>
                      <span className="w-24 shrink-0 text-end text-caption text-ink-600 tabular-nums">
                        {t("dashboard.top.share", { units: formatNumber(p.units), share: formatNumber(share) })}
                      </span>
                    </span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}
