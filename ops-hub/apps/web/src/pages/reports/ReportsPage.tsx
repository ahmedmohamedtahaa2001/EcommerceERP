"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import {
  Breadcrumbs,
  Card,
  EmptyState,
  ErrorState,
  Input,
  PageHeader,
  Skeleton,
  StatCard,
  Table,
  TD,
  TH,
  THead,
  TR,
} from "../../components/ui";
import { getCompany } from "../../lib/api/company";
import { getDailyReport, listKpis } from "../../lib/api/reports";
import { useT } from "../../lib/i18n";
import { formatKpi, isoDay } from "./report-format";

export function ReportsPage() {
  const t = useT();
  const [day, setDay] = useState(() => isoDay(new Date()));
  const company = useQuery({ queryKey: ["company"], queryFn: getCompany });
  const report = useQuery({
    queryKey: ["reports", "daily", day],
    queryFn: () => getDailyReport(day),
    enabled: day !== "",
  });
  const kpis = useQuery({
    queryKey: ["reports", "kpis", day],
    queryFn: () => listKpis(day),
    enabled: day !== "",
  });
  const currency = company.data?.defaultCurrency ?? "EGP";
  const statusRows = Object.entries(report.data?.ordersByStatus ?? {});
  const kpiRows = kpis.data?.kpis ?? [];

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 p-4 sm:p-6">
      <Breadcrumbs
        items={[
          { label: t("breadcrumbs.home"), to: "/" },
          { label: t("breadcrumbs.reports") },
        ]}
      />

      <PageHeader
        title={t("reports.title")}
        description={t("reports.description")}
        actions={
          <div className="w-full sm:w-56">
            <Input
              label={t("reports.day")}
              type="date"
              value={day}
              onChange={(event) => setDay(event.target.value)}
              dir="ltr"
            />
          </div>
        }
      />

      {/* Daily summary */}
      <Card className="p-4 sm:p-6">
        <h2 className="mb-4 text-subtitle2 font-bold text-ink-900">
          {t("reports.dailySummary")}
        </h2>

        {report.isError ? (
          <ErrorState
            error={report.error}
            onRetry={() => void report.refetch()}
          />
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <StatCard
              label={t("reports.ordersCreated")}
              value={report.data?.ordersCreated ?? "—"}
              loading={report.isLoading}
            />
            <StatCard
              label={t("reports.shipments")}
              value={report.data?.shipments ?? "—"}
              loading={report.isLoading}
            />
            <StatCard
              label={t("reports.openExceptions")}
              value={report.data?.openExceptions ?? "—"}
              loading={report.isLoading}
            />
            <StatCard
              label={t("reports.codExpected")}
              value={
                report.data
                  ? formatKpi(report.data.codExpectedMinor, "minor", currency)
                  : "—"
              }
              loading={report.isLoading}
            />
            <StatCard
              label={t("reports.codCollected")}
              value={
                report.data
                  ? formatKpi(report.data.codCollectedMinor, "minor", currency)
                  : "—"
              }
              loading={report.isLoading}
            />
          </div>
        )}
      </Card>

      {/* Orders by status */}
      {statusRows.length > 0 ? (
        <Card className="p-4 sm:p-6">
          <h2 className="mb-4 text-subtitle2 font-bold text-ink-900">
            {t("reports.byStatus")}
          </h2>
          <Table ariaLabel={t("reports.byStatus")} zebra>
            <THead>
              <tr>
                <TH>{t("reports.status")}</TH>
                <TH>{t("reports.count")}</TH>
              </tr>
            </THead>
            <tbody>
              {statusRows.map(([status, count]) => (
                <TR key={status}>
                  <TD>{t(`orderStatus.${status}`)}</TD>
                  <TD className="font-semibold tabular-nums" dir="ltr">
                    {count}
                  </TD>
                </TR>
              ))}
            </tbody>
          </Table>
        </Card>
      ) : null}

      {/* Key indicators */}
      <section
        aria-labelledby="kpi-title"
        className="rounded-lg bg-surface p-4 shadow-sm sm:p-6"
      >
        <h2 id="kpi-title" className="mb-4 text-subtitle2 font-bold text-ink-900">
          {t("reports.kpis")}
        </h2>

        {kpis.isError ? (
          <ErrorState error={kpis.error} onRetry={() => void kpis.refetch()} />
        ) : kpis.isLoading ? (
          <Skeleton className="h-40 rounded-lg" />
        ) : kpiRows.length === 0 ? (
          <EmptyState
            title={t("reports.kpis.empty")}
            description={t("reports.kpis.emptyHint")}
          />
        ) : (
          <Table ariaLabel={t("reports.kpis")} zebra>
            <THead>
              <tr>
                <TH>{t("reports.kpi.col.name")}</TH>
                <TH>{t("reports.kpi.col.value")}</TH>
              </tr>
            </THead>
            <tbody>
              {kpiRows.map((kpi) => (
                <TR key={kpi.metric}>
                  <TD>{t(`kpi.${kpi.metric}`)}</TD>
                  <TD className="font-semibold tabular-nums" dir="ltr">
                    {formatKpi(kpi.value, kpi.unit, currency)}
                  </TD>
                </TR>
              ))}
            </tbody>
          </Table>
        )}
      </section>
    </div>
  );
}
