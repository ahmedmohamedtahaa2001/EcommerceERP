import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import { Card, ErrorState, Segmented, Skeleton, StatCard, Tabs } from "../../components/ui";
import {
  getProductPerformance,
  type ProductPerformance,
  type ProductRanking,
} from "../../lib/api/products";
import { formatMoney, formatNumber } from "../../lib/format";
import { useLocale, useT } from "../../lib/i18n";
import { ProductThumb } from "../products/ProductsPage";
import { BarDistribution, DailyBars } from "./charts";

const PERIODS = [7, 30, 90, 365] as const;
type Ranking = "units" | "revenue" | "orders";

/**
 * Which products sell: best sellers by units, revenue and number of orders
 * over a period, sales per category, units per day, and active products that
 * sold nothing. All figures come from order lines (cancelled and returned
 * orders excluded).
 */
export function ProductPerformanceSection() {
  const t = useT();
  const [days, setDays] = useState<(typeof PERIODS)[number]>(30);
  const [ranking, setRanking] = useState<Ranking>("units");
  const query = useQuery({
    queryKey: ["analytics", "products", days],
    queryFn: () => getProductPerformance(days, 10),
    placeholderData: (previous) => previous,
    staleTime: 60_000,
  });

  return (
    <section aria-labelledby="analytics-products" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="analytics-products" className="text-subtitle1 font-semibold text-ink-900">
          {t("analytics.products.title")}
        </h2>
        <Segmented
          ariaLabel={t("analytics.products.period")}
          options={PERIODS.map((value) => ({ value, label: t("analytics.products.days", { days: value }) }))}
          value={days}
          onChange={setDays}
        />
      </div>

      {query.isLoading ? (
        <Skeleton className="h-72 w-full rounded-lg" />
      ) : query.isError || !query.data ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} className="rounded-lg bg-surface" />
      ) : (
        <PerformanceBody data={query.data} days={days} ranking={ranking} onRanking={setRanking} />
      )}
    </section>
  );
}

function PerformanceBody({
  data,
  days,
  ranking,
  onRanking,
}: {
  data: ProductPerformance;
  days: number;
  ranking: Ranking;
  onRanking: (r: Ranking) => void;
}) {
  const t = useT();
  const { locale } = useLocale();
  const currency = data.currency ?? "EGP";
  const list =
    ranking === "units" ? data.topByUnits : ranking === "revenue" ? data.topByRevenue : data.topByOrders;
  const best = data.topByUnits[0];
  const name = (p: { nameEn: string; nameAr: string }) => (locale === "ar" ? p.nameAr : p.nameEn);
  const [metric, setMetric] = useState<"units" | "revenue">("units");

  return (
    <div className="flex flex-col gap-3">
      <div className="kpi-strip grid grid-cols-2 lg:grid-cols-4">
        <StatCard label={t("analytics.products.unitsSold")} value={formatNumber(data.totals.units)} />
        <StatCard
          label={t("analytics.products.revenue")}
          value={<span dir="ltr">{formatMoney(data.totals.revenueMinor, currency)}</span>}
          hint={t("analytics.products.revenueHint")}
        />
        <StatCard
          label={t("analytics.products.orders")}
          value={formatNumber(data.totals.orders)}
          hint={t("analytics.products.productsSold", { count: data.totals.productsSold })}
        />
        <StatCard
          label={t("analytics.products.bestSeller")}
          value={
            best ? (
              <Link
                to={`/products/${best.productId}`}
                title={name(best)}
                className="block truncate text-body1 font-semibold text-primary hover:underline"
              >
                {name(best)}
              </Link>
            ) : (
              "—"
            )
          }
          hint={
            best
              ? t("analytics.products.bestSellerHint", {
                  units: formatNumber(best.units),
                  share: Math.round(best.unitShare * 100),
                })
              : undefined
          }
        />
      </div>

      <Card className="p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-body2 font-semibold text-ink-700">
            {t("analytics.products.trend", { days })}
          </p>
          <Segmented
            ariaLabel={t("analytics.products.metric")}
            options={[
              { value: "units" as const, label: t("analytics.products.unitsSold") },
              { value: "revenue" as const, label: t("analytics.products.revenue") },
            ]}
            value={metric}
            onChange={setMetric}
          />
        </div>
        <DailyBars
          className="mt-3"
          days={data.daily}
          ariaLabel={t("analytics.products.trendAria", { days, units: data.totals.units })}
          metric={metric}
          currency={currency}
          height={180}
        />
      </Card>

      <div className="grid gap-3 lg:grid-cols-3 [&>*]:min-w-0">
        <Card className="p-4 lg:col-span-2">
          <Tabs
            items={[
              { id: "units", label: t("analytics.products.byUnits") },
              { id: "revenue", label: t("analytics.products.byRevenue") },
              { id: "orders", label: t("analytics.products.byOrders") },
            ]}
            value={ranking}
            onChange={(id) => onRanking(id as Ranking)}
          >
            {list.length === 0 ? (
              <p role="status" className="py-8 text-center text-body2 text-ink-600">
                {t("analytics.products.noSales")}
              </p>
            ) : (
              <ol className="mt-3 flex flex-col gap-2">
                {list.map((p, index) => (
                  <RankingRow key={p.productId} rank={index + 1} product={p} ranking={ranking} max={list[0]!} currency={currency} />
                ))}
              </ol>
            )}
          </Tabs>
        </Card>

        <div className="flex flex-col gap-3">
          <BarDistribution
            title={t("analytics.products.byCategory")}
            items={data.byCategory.map((c, i) => ({
              id: c.category ?? `none-${i}`,
              label: c.category ?? t("analytics.products.noCategory"),
              count: c.units,
              tone: "primary" as const,
            }))}
            ariaLabel={t("analytics.products.byCategory")}
            summary={t("analytics.products.byCategoryHint")}
            emptyText={t("analytics.products.noSales")}
            className="flex-1"
          />
          <Card className="p-4">
            <h3 className="text-subtitle2 font-semibold text-ink-900">{t("analytics.products.notSelling")}</h3>
            <p className="mt-1 text-caption text-ink-600">
              {t("analytics.products.notSellingHint", { days })}
            </p>
            {data.notSelling.length === 0 ? (
              <p className="py-4 text-body2 text-ink-600">{t("analytics.products.allSelling")}</p>
            ) : (
              <ul className="mt-3 flex flex-col gap-2">
                {data.notSelling.map((p) => (
                  <li key={p.productId} className="flex items-center gap-2">
                    <ProductThumb src={p.image} alt={name(p)} />
                    <Link to={`/products/${p.productId}`} className="truncate text-body2 text-primary hover:underline">
                      {name(p)}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

function RankingRow({
  rank,
  product,
  ranking,
  max,
  currency,
}: {
  rank: number;
  product: ProductRanking;
  ranking: Ranking;
  max: ProductRanking;
  currency: string;
}) {
  const t = useT();
  const { locale } = useLocale();
  const value =
    ranking === "units" ? product.units : ranking === "revenue" ? product.revenueMinor : product.orders;
  const top = ranking === "units" ? max.units : ranking === "revenue" ? max.revenueMinor : max.orders;
  const label =
    ranking === "revenue" ? formatMoney(product.revenueMinor, currency) : formatNumber(value);
  return (
    <li className="flex items-center gap-3">
      <span className="w-6 shrink-0 text-center text-body2 font-bold text-ink-500 tabular-nums">{rank}</span>
      <ProductThumb src={product.image} alt="" name={locale === "ar" ? product.nameAr : product.nameEn} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <Link to={`/products/${product.productId}`} className="truncate text-body2 font-semibold text-primary hover:underline">
            {locale === "ar" ? product.nameAr : product.nameEn}
          </Link>
          <span className="shrink-0 text-body2 font-semibold tabular-nums text-ink-900" dir="ltr">
            {label}
          </span>
        </div>
        <div className="mt-1 flex items-center gap-2">
          <span className="h-1.5 flex-1 overflow-hidden rounded-pill bg-ink-100" aria-hidden="true">
            <span
              className="block h-full rounded-pill bg-primary"
              style={{ width: `${top === 0 ? 0 : Math.max((value / top) * 100, 4)}%` }}
            />
          </span>
          <span className="shrink-0 text-caption text-ink-500">
            {t("analytics.products.rowDetail", {
              units: formatNumber(product.units),
              orders: formatNumber(product.orders),
            })}
          </span>
        </div>
      </div>
    </li>
  );
}
