import { Card, TrendChart } from "../../components/ui";
import { formatDate, formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";

/** Bar fill colors — Flora status tokens only (never color alone: labels + counts are text). */
const TONE_BAR_CLASS = {
  primary: "bg-primary",
  success: "bg-success",
  warning: "bg-warning",
  alert: "bg-alert",
} as const;

export type BarTone = keyof typeof TONE_BAR_CLASS;

export interface BarItem {
  id: string;
  label: string;
  count: number;
  tone: BarTone;
}

export interface BarDistributionProps {
  title: string;
  items: readonly BarItem[];
  /** Full accessible chart description for `role="img"`. */
  ariaLabel: string;
  /** Visible one-line text summary under the bars. */
  summary: string;
  emptyText: string;
  /** Extra classes for the card (e.g. `flex-1` to fill a column; the bars then spread out). */
  className?: string;
}

/**
 * RTL-safe horizontal bar chart in pure CSS — no chart library. Bars grow
 * from inline-start (flex/block start follows document direction), counts
 * are real text, and the whole figure is exposed as a single `role="img"`
 * with an aria-label plus a visible text summary for screen readers and
 * small screens alike.
 */
export function BarDistribution({
  title,
  items,
  ariaLabel,
  summary,
  emptyText,
  className = "",
}: BarDistributionProps) {
  const visible = items.filter((item) => item.count > 0);
  const max = Math.max(...visible.map((item) => item.count), 1);

  return (
    <Card className={`flex flex-col p-4 ${className}`} role="group">
      <h2 className="text-subtitle2 font-semibold text-ink-900">{title}</h2>
      {visible.length === 0 ? (
        <p role="status" className="flex flex-1 items-center justify-center py-8 text-center text-body2 text-ink-600">
          {emptyText}
        </p>
      ) : (
        <>
          <div
            role="img"
            aria-label={ariaLabel}
            className="mt-4 flex flex-1 flex-col justify-around gap-3"
          >
            {visible.map((item) => (
              <div key={item.id} className="flex items-center gap-3">
                <span className="w-40 shrink-0 truncate text-body2 text-ink-700">
                  <bdi>{item.label}</bdi>
                </span>
                <div
                  className="h-2 flex-1 overflow-hidden rounded-pill bg-ink-100"
                  aria-hidden="true"
                >
                  <div
                    className={`h-full rounded-pill ${TONE_BAR_CLASS[item.tone]}`}
                    style={{
                      width: `${Math.max(Math.round((item.count / max) * 100), 8)}%`,
                    }}
                  />
                </div>
                <span className="w-12 shrink-0 text-end text-body2 font-semibold text-ink-900 tabular-nums">
                  {formatNumber(item.count)}
                </span>
              </div>
            ))}
          </div>
          <p className="mt-4 text-caption text-ink-600">{summary}</p>
        </>
      )}
    </Card>
  );
}

export interface DailyBarsProps {
  days: ReadonlyArray<{ date: string; units: number; revenueMinor?: number }>;
  /** Full accessible description for the chart. */
  ariaLabel: string;
  /** Tooltip text for one day (kept for callers; the chart builds its own). */
  dayLabel?: (day: { date: string; units: number }) => string;
  /** Plot revenue instead of units. */
  metric?: "units" | "revenue";
  currency?: string | undefined;
  className?: string;
  height?: number;
}

/**
 * Units (or revenue) per day as an interactive bar chart: hover, tap or
 * arrow keys show the day's figures.
 */
export function DailyBars({
  days,
  ariaLabel,
  metric = "units",
  currency,
  className = "",
  height = 140,
}: DailyBarsProps) {
  const t = useT();
  const money = (minor: number) => formatCompactMoney(minor, currency);
  return (
    <TrendChart
      className={className}
      height={height}
      ariaLabel={ariaLabel}
      points={days.map((d) => ({
        key: d.date,
        value: metric === "revenue" ? (d.revenueMinor ?? 0) : d.units,
      }))}
      formatKey={(key) => formatDate(key, undefined, { month: "short", day: "numeric" })}
      formatValue={(v) => (metric === "revenue" ? money(v) : formatNumber(Math.round(v)))}
      detail={(index) => {
        const d = days[index];
        if (!d) return null;
        return metric === "revenue"
          ? t("analytics.chart.unitsDetail", { units: formatNumber(d.units) })
          : d.revenueMinor !== undefined
            ? money(d.revenueMinor)
            : null;
      }}
    />
  );
}

/** "EGP 12.5K"-style money for axes and tooltips. */
export function formatCompactMoney(minor: number, currency = "EGP"): string {
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency,
    notation: "compact",
    maximumFractionDigits: 1,
    currencyDisplay: "narrowSymbol",
  }).format(minor / 100);
}
