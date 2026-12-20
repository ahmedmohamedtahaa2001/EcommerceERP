import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { getHealthMetrics, type HealthMetricsResponse } from "../../../lib/api/integration-health";
import { formatDate, formatNumber, formatPercent, isoDay } from "../../../lib/format";
import { useT } from "../../../lib/i18n";
import { Card, CardHeader, EmptyState, ErrorState, Segmented, Skeleton } from "../../../components/ui";
import { formatDuration, labelOr, stepList } from "./bits";

type Status = "success" | "partial" | "failed" | "interrupted" | "running";
const ORDER: Status[] = ["success", "partial", "failed", "interrupted", "running"];
const BAR: Record<Status, string> = {
  success: "bg-success",
  partial: "bg-warning",
  failed: "bg-alert",
  interrupted: "bg-ink-400",
  running: "bg-info",
};

/** `{from, to}` for the last `days` days, ending today (the viewer's day). Pure. */
export function lastDays(days: number, now: Date = new Date()): { from: string; to: string } {
  const to = isoDay(now);
  const from = isoDay(new Date(now.getTime() - (days - 1) * 86_400_000));
  return { from, to };
}

/**
 * Runs per day, stacked by result. Bars follow the reading direction
 * (oldest at inline-start in both LTR and RTL); every bar has a text
 * description for screen readers and a tooltip.
 */
function RunsPerDay({ data }: { data: HealthMetricsResponse }) {
  const t = useT();
  const max = Math.max(1, ...data.days.map((d) => ORDER.reduce((s, k) => s + d[k], 0)));
  const labelEvery = Math.max(1, Math.ceil(data.days.length / 7));
  return (
    <figure className="flex flex-col gap-2">
      <figcaption className="text-body2 font-semibold text-ink-900">{t("hc.charts.volume")}</figcaption>
      <div className="flex h-40 items-end gap-[3px] border-b border-ink-200" role="list" aria-label={t("hc.charts.volume")}>
        {data.days.map((d) => {
          const total = ORDER.reduce((s, k) => s + d[k], 0);
          const label = `${formatDate(`${d.day}T12:00:00`, undefined, { month: "short", day: "numeric" })}: ${formatNumber(total)} · ${ORDER.filter((k) => d[k] > 0)
            .map((k) => `${t(`hc.runs.status.${k}`)} ${formatNumber(d[k])}`)
            .join(t("hc.listJoin"))}`;
          return (
            <div key={d.day} role="listitem" aria-label={label} title={label} className="group flex h-full min-w-0 flex-1 flex-col justify-end">
              <div
                className="flex w-full flex-col-reverse overflow-hidden rounded-t-sm transition-opacity group-hover:opacity-80"
                style={{ height: `${(total / max) * 100}%` }}
              >
                {ORDER.map((k) => (d[k] > 0 ? <span key={k} className={BAR[k]} style={{ height: `${(d[k] / total) * 100}%` }} /> : null))}
              </div>
            </div>
          );
        })}
      </div>
      <div className="flex gap-[3px]" aria-hidden="true">
        {data.days.map((d, i) => (
          <span key={d.day} className="min-w-0 flex-1 truncate text-center text-[10px] text-ink-500">
            {i % labelEvery === 0 ? formatDate(`${d.day}T12:00:00`, undefined, { month: "numeric", day: "numeric" }) : ""}
          </span>
        ))}
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-ink-600">
        {ORDER.map((k) => (
          <li key={k} className="flex items-center gap-1.5">
            <span aria-hidden="true" className={`h-2 w-2 rounded-sm ${BAR[k]}`} />
            {t(`hc.runs.status.${k}`)} · {formatNumber(data.totals[k])}
          </li>
        ))}
      </ul>
    </figure>
  );
}

export function SyncTrends() {
  const t = useT();
  const [days, setDays] = useState<7 | 14 | 30 | 90>(14);
  const range = lastDays(days);
  const metrics = useQuery({
    queryKey: ["integration-health", "metrics", range],
    queryFn: ({ signal }) => getHealthMetrics(range, signal),
    staleTime: 60_000,
  });
  const m = metrics.data;
  const finished = m ? m.totals.success + m.totals.partial + m.totals.failed + m.totals.interrupted : 0;
  const steps = m ? [...m.steps].filter((s) => s.attempts > 0).sort((a, b) => b.failed - a.failed || b.attempts - a.attempts) : [];
  // Steps recorded in runs but never run (skipped every time), said out loud rather than dropped.
  const neverRan = m ? m.steps.filter((s) => s.attempts === 0).map((s) => s.step) : [];

  return (
    <Card className="flex flex-col gap-5 p-5">
      <CardHeader
        title={t("hc.charts.title")}
        hint={t("hc.charts.hint")}
        actions={
          <Segmented
            ariaLabel={t("hc.charts.range")}
            value={days}
            onChange={setDays}
            options={[7, 14, 30, 90].map((n) => ({ value: n as 7 | 14 | 30 | 90, label: t("hc.charts.days", { n: formatNumber(n) }) }))}
          />
        }
      />
      {metrics.isLoading ? (
        <Skeleton className="h-56" />
      ) : metrics.isError ? (
        <ErrorState error={metrics.error} onRetry={() => void metrics.refetch()} />
      ) : !m || m.totals.runs === 0 ? (
        <EmptyState title={t("hc.charts.empty")} description={t("hc.charts.emptyHint")} />
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <RunsPerDay data={m} />
          <div className="flex flex-col gap-4">
            <section className="rounded-md bg-ink-100/60 p-4">
              <h3 className="text-caption font-semibold text-ink-600">{t("hc.charts.successRate")}</h3>
              <p className="mt-1 text-heading5 font-semibold text-ink-900">{m.totals.successRate === null ? "—" : formatPercent(m.totals.successRate)}</p>
              <p className="mt-1 text-caption text-ink-600">
                {t("hc.charts.rateOf", { success: formatNumber(m.totals.success), finished: formatNumber(finished) })}
              </p>
              <p className="mt-1 text-caption text-ink-500">{t("hc.charts.rateHelp")}</p>
            </section>
            <section className="rounded-md bg-ink-100/60 p-4">
              <h3 className="text-caption font-semibold text-ink-600">{t("hc.charts.duration")}</h3>
              {m.totals.full.runs === 0 ? (
                <p className="mt-1 text-body2 text-ink-600">{t("hc.charts.noFull")}</p>
              ) : (
                <dl className="mt-2 grid grid-cols-3 gap-2">
                  {(
                    [
                      ["hc.charts.p50", m.totals.full.p50Ms],
                      ["hc.charts.p95", m.totals.full.p95Ms],
                      ["hc.charts.max", m.totals.full.maxMs],
                    ] as const
                  ).map(([k, v]) => (
                    <div key={k}>
                      <dt className="text-caption text-ink-500">{t(k)}</dt>
                      <dd className="text-body1 font-semibold text-ink-900">{formatDuration(v, t)}</dd>
                    </div>
                  ))}
                </dl>
              )}
              <p className="mt-2 text-caption text-ink-500">{t("hc.charts.durationHelp", { runs: formatNumber(m.totals.full.runs) })}</p>
            </section>
          </div>
          <section className="lg:col-span-2">
            <h3 className="mb-2 text-body2 font-semibold text-ink-900">{t("hc.charts.steps")}</h3>
            <ul className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
              {steps.map((s) => {
                const share = s.attempts === 0 ? 0 : s.failed / s.attempts;
                return (
                  <li key={s.step} className="flex flex-col gap-1">
                    <div className="flex items-baseline justify-between gap-2 text-body2">
                      <span className="text-ink-800">
                        {labelOr(t, `sync.step.${s.step}`, s.step)}
                        <span className="text-caption text-ink-500"> · {t(`health.provider.${s.provider}`)}</span>
                      </span>
                      <span className={s.failed > 0 ? "text-caption font-semibold text-alert-dark" : "text-caption text-ink-500"}>
                        {t("hc.charts.stepFailed", { failed: formatNumber(s.failed), attempts: formatNumber(s.attempts) })}
                      </span>
                    </div>
                    <div className="h-1.5 overflow-hidden rounded-pill bg-success/25" aria-hidden="true">
                      <div className="h-full rounded-pill bg-alert" style={{ width: `${share * 100}%` }} />
                    </div>
                  </li>
                );
              })}
            </ul>
            {neverRan.length > 0 ? (
              <p className="mt-3 text-caption text-ink-500">{t("hc.charts.neverRan", { steps: stepList(t, neverRan) })}</p>
            ) : null}
          </section>
        </div>
      )}
    </Card>
  );
}
