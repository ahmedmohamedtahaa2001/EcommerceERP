import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import { ErrorState, Segmented, Skeleton, StatCard, Table, Tag, TD, TH, THead, TR } from "../../components/ui";
import { getProductSales } from "../../lib/api/products";
import { formatDayAndTime, formatMoney, formatNumber, formatRelative } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { DailyBars } from "../analytics/charts";

const PERIODS = [7, 30, 90] as const;

/**
 * How a product sells: orders it is in, units, revenue, per variant, units
 * per day, and the latest orders (each opens the order). Read from order
 * lines; cancelled and returned orders are not counted as sales.
 */
export function ProductSalesPanel({ productId }: { productId: string }) {
  const t = useT();
  const [days, setDays] = useState<(typeof PERIODS)[number]>(30);
  const [metric, setMetric] = useState<"units" | "revenue">("units");
  const query = useQuery({
    queryKey: ["product-sales", productId, days],
    queryFn: () => getProductSales(productId, days),
    placeholderData: (previous) => previous,
    staleTime: 30_000,
  });

  if (query.isLoading) {
    return <Skeleton className="h-64 w-full rounded-lg" />;
  }
  if (query.isError || !query.data) {
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} className="rounded-lg bg-surface" />;
  }
  const sales = query.data;
  const currency = sales.currency ?? "EGP";
  const periodUnits = sales.daily.reduce((sum, d) => sum + d.units, 0);
  const periodRevenue = sales.daily.reduce((sum, d) => sum + d.revenueMinor, 0);
  const maxVariantUnits = Math.max(...sales.variants.map((v) => v.units), 1);

  return (
    <section aria-labelledby="product-sales-title" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="product-sales-title" className="text-subtitle2 font-semibold text-ink-900">
          {t("sales.title")}
        </h2>
        <span className="text-caption text-ink-600">{t("sales.basis")}</span>
      </div>

      <div className="kpi-strip grid grid-cols-2 lg:grid-cols-4">
        <StatCard label={t("sales.orders")} value={formatNumber(sales.orders)} hint={t("sales.allTime")} />
        <StatCard label={t("sales.units")} value={formatNumber(sales.units)} hint={t("sales.allTime")} />
        <StatCard
          label={t("sales.revenue")}
          value={<span dir="ltr">{formatMoney(sales.revenueMinor, currency)}</span>}
          hint={t("sales.allTime")}
        />
        <StatCard
          label={t("sales.lastOrdered")}
          value={sales.lastOrderedAt ? formatRelative(sales.lastOrderedAt) : "—"}
          hint={
            sales.returnedOrders + sales.cancelledOrders > 0
              ? t("sales.returnedCancelled", {
                  returned: sales.returnedOrders,
                  cancelled: sales.cancelledOrders,
                })
              : undefined
          }
        />
      </div>

      <div className="grid gap-3 lg:grid-cols-3">
        <div className="rounded-lg bg-surface p-4 shadow-sm lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-body2 font-semibold text-ink-700">
              {t("sales.periodSummary", {
                units: formatNumber(periodUnits),
                revenue: formatMoney(periodRevenue, currency),
              })}
            </p>
            <div className="flex flex-wrap gap-2">
              <Segmented
                ariaLabel={t("sales.metric")}
                options={[
                  { value: "units" as const, label: t("sales.units") },
                  { value: "revenue" as const, label: t("sales.revenue") },
                ]}
                value={metric}
                onChange={setMetric}
              />
              <Segmented
                ariaLabel={t("sales.period")}
                options={PERIODS.map((value) => ({ value, label: t("sales.days", { days: value }) }))}
                value={days}
                onChange={setDays}
              />
            </div>
          </div>
          <DailyBars
            className="mt-4"
            days={sales.daily}
            ariaLabel={t("sales.chartAria", { days, units: periodUnits })}
            metric={metric}
            currency={currency}
          />
        </div>

        <div className="rounded-lg bg-surface p-4 shadow-sm">
          <p className="text-body2 font-semibold text-ink-700">{t("sales.byVariant")}</p>
          <ul className="mt-3 flex flex-col gap-2">
            {sales.variants.map((v) => (
              <li key={v.variantId} className="flex items-center gap-2">
                <span className="w-28 shrink-0 truncate font-mono text-caption text-ink-800" dir="ltr">
                  {v.sku}
                </span>
                <span className="h-2 flex-1 overflow-hidden rounded-pill bg-ink-100" aria-hidden="true">
                  <span
                    className="block h-full rounded-pill bg-primary"
                    style={{ width: `${v.units === 0 ? 0 : Math.max((v.units / maxVariantUnits) * 100, 6)}%` }}
                  />
                </span>
                <span className="w-10 shrink-0 text-end text-caption font-semibold tabular-nums text-ink-900">
                  {formatNumber(v.units)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <div className="rounded-lg bg-surface shadow-sm">
        <h3 className="px-4 pt-4 text-body2 font-semibold text-ink-700">{t("sales.recentOrders")}</h3>
        {sales.recentOrders.length === 0 ? (
          <p className="px-4 py-6 text-body2 text-ink-600">{t("sales.noOrders")}</p>
        ) : (
          <Table ariaLabel={t("sales.recentOrders")} zebra>
            <THead>
              <tr>
                <TH>{t("sales.col.order")}</TH>
                <TH>{t("sales.col.customer")}</TH>
                <TH>{t("sales.col.status")}</TH>
                <TH>{t("sales.col.units")}</TH>
                <TH>{t("sales.col.total")}</TH>
                <TH>{t("sales.col.date")}</TH>
              </tr>
            </THead>
            <tbody>
              {sales.recentOrders.map((order) => (
                <TR key={order.orderId}>
                  <TD>
                    <Link to={`/orders/${order.orderId}`} className="font-semibold text-primary hover:underline" dir="ltr">
                      {order.orderNumber}
                    </Link>
                  </TD>
                  <TD>{order.customerName ?? "—"}</TD>
                  <TD>
                    <Tag
                      tone={
                        order.status === "cancelled" || order.status === "returned_to_sender"
                          ? "alert"
                          : order.status === "delivered" || order.status === "closed"
                            ? "success"
                            : "neutral"
                      }
                    >
                      {t(`orderStatus.${order.status}`)}
                    </Tag>
                  </TD>
                  <TD className="tabular-nums">{formatNumber(order.units)}</TD>
                  <TD dir="ltr" className="tabular-nums">
                    {formatMoney(order.lineTotalMinor, order.currency)}
                  </TD>
                  <TD className="whitespace-nowrap text-ink-600"><time dateTime={order.createdAt} title={formatRelative(order.createdAt)}>{t("orders.placedAt", formatDayAndTime(order.createdAt))}</time></TD>
                </TR>
              ))}
            </tbody>
          </Table>
        )}
      </div>
    </section>
  );
}
