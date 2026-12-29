import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { getDeliveryKpis } from "../../lib/api/delivery";
import { useT } from "../../lib/i18n";
import { formatMoney, formatNumber } from "../../lib/format";
import { Card, ErrorState, PageHeader, Skeleton, StatCard } from "../../components/ui";

function percent(value: number | null): string {
  return value === null ? "—" : `${formatNumber(Math.round(value * 1000) / 10)}%`;
}

function hours(value: number | null): string {
  return value === null ? "—" : `${formatNumber(Math.round(value * 10) / 10)} h`;
}

/**
 * Delivery performance (MR-12): cycle times, success, RTO, exceptions, and
 * the COD collection gap for shipments created in the chosen period.
 */
export function DeliveryPage() {
  const t = useT();
  const [days, setDays] = useState(30);

  const now = new Date();
  const from = new Date(now.getTime() - days * 24 * 3600 * 1000).toISOString();
  const to = now.toISOString();

  const query = useQuery({
    queryKey: ["delivery-kpis", days],
    queryFn: () => getDeliveryKpis({ from, to }),
  });
  const k = query.data;

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("delivery.title")}
        description={t("delivery.description")}
        actions={
          <select
            aria-label={t("delivery.period")}
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
            className="h-10 rounded border border-ink-300 bg-surface px-3"
          >
            <option value={7}>{t("delivery.last7")}</option>
            <option value={30}>{t("delivery.last30")}</option>
            <option value={90}>{t("delivery.last90")}</option>
          </select>
        }
      />

      {query.isError && !k ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : query.isLoading || !k ? (
        <Skeleton className="h-48" />
      ) : (
        <>
          <div className="kpi-strip grid grid-cols-2 lg:grid-cols-4">
            <StatCard label={t("delivery.shipments")} value={formatNumber(k.shipments)} />
            <StatCard label={t("delivery.successRate")} value={percent(k.deliverySuccessRate)} />
            <StatCard label={t("delivery.rtoRate")} value={percent(k.rtoRate)} />
            <StatCard label={t("delivery.exceptionRate")} value={percent(k.exceptionRate)} />
            <StatCard label={t("delivery.firstAttempt")} value={percent(k.firstAttemptDeliveryRate)} />
            <StatCard label={t("delivery.avgAttempts")} value={k.avgAttemptsPerDelivered === null ? "—" : formatNumber(k.avgAttemptsPerDelivered)} />
            <StatCard label={t("delivery.orderToHandover")} value={hours(k.avgOrderToHandoverHours)} />
            <StatCard label={t("delivery.transit")} value={hours(k.avgTransitHours)} />
            <StatCard label={t("delivery.fullCycle")} value={hours(k.avgFullCycleHours)} />
          </div>
          <Card className="p-4">
            <h2 className="mb-3 text-heading6 font-semibold text-ink-900">{t("delivery.codTitle")}</h2>
            <dl className="grid gap-3 sm:grid-cols-4">
              <div><dt className="text-ink-600">{t("delivery.codExpected")}</dt><dd>{formatMoney(k.cod.expectedMinor)}</dd></div>
              <div><dt className="text-ink-600">{t("delivery.codCollected")}</dt><dd>{formatMoney(k.cod.collectedMinor)}</dd></div>
              <div><dt className="text-ink-600">{t("delivery.codGap")}</dt><dd>{formatMoney(k.cod.gapMinor)}</dd></div>
              <div><dt className="text-ink-600">{t("delivery.codRate")}</dt><dd>{percent(k.cod.collectionRate)}</dd></div>
            </dl>
          </Card>
        </>
      )}
    </div>
  );
}
