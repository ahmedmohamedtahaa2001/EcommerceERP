import type { ReactNode } from "react";
import { Link } from "react-router-dom";

export type StatTone = "primary" | "info" | "success" | "warning" | "alert" | "neutral";

export interface StatCardProps {
  label: string;
  /** Pre-formatted display value (use lib/format helpers). */
  value: ReactNode;
  hint?: ReactNode | undefined;
  icon?: ReactNode | undefined;
  /** Colour of the icon chip. */
  tone?: StatTone | undefined;
  loading?: boolean;
  /**
   * Change against the previous period, as a fraction (0.12 = +12%).
   * `null` hides it (no previous figure to compare with).
   */
  delta?: number | null | undefined;
  /** For figures where going down is good (cancellations, returns). */
  invertDelta?: boolean | undefined;
  /** Accessible text for the change, e.g. "vs the previous 30 days". */
  deltaLabel?: string | undefined;
  /** A small trend line under the value. */
  sparkline?: readonly number[] | undefined;
  /** Makes the whole tile a link (e.g. to the filtered list). */
  to?: string | undefined;
}

/** Icon colour only: neutral unless the tile is a warning or a problem. */
const TONES: Record<StatTone, string> = {
  primary: "text-ink-400",
  info: "text-ink-400",
  success: "text-ink-400",
  neutral: "text-ink-400",
  warning: "text-warning-dark",
  alert: "text-alert",
};

/** True when a series has enough points and movement to be worth drawing. */
export function isTrend(values: readonly number[] | undefined): values is readonly number[] {
  if (!values || values.length < 7) return false;
  return values.filter((v) => v !== 0).length >= 3;
}

/**
 * KPI tile for the dashboard and list headers: label, the figure, its change
 * against the previous period, and what the figure means. The icon (if any)
 * is a quiet monochrome hint, never a coloured chip; colour is kept for
 * meaning (the change, a warning), not decoration.
 */
export function StatCard({
  label,
  value,
  hint,
  icon,
  tone = "neutral",
  loading = false,
  delta,
  invertDelta = false,
  deltaLabel,
  sparkline,
  to,
}: StatCardProps) {
  const body = (
    <>
      <div className="flex items-center justify-between gap-2">
        <p className="truncate text-small font-medium text-ink-600">{label}</p>
        {icon !== undefined ? (
          <span className={`shrink-0 [&>svg]:h-4 [&>svg]:w-4 ${TONES[tone]}`} aria-hidden="true">
            {icon}
          </span>
        ) : null}
      </div>
      {loading ? (
        <Skeleton className="mt-2 h-8 w-28" />
      ) : (
        <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <p className="min-w-0 break-words text-subtitle1 font-semibold text-ink-900 tabular-nums sm:text-heading5">{value}</p>
          {delta !== undefined && delta !== null ? (
            <DeltaBadge delta={delta} invert={invertDelta} label={deltaLabel} />
          ) : null}
        </div>
      )}
      {hint !== undefined && !loading ? (
        <p className="mt-1 text-caption text-ink-600">{hint}</p>
      ) : null}
      {isTrend(sparkline) && !loading ? <Sparkline values={sparkline} /> : null}
    </>
  );

  const base = "block min-w-0 rounded-lg bg-surface px-4 py-3.5 shadow-sm transition-shadow duration-150";
  return to ? (
    <Link to={to} className={`${base} hover:shadow-md focus-visible:shadow-md`}>
      {body}
    </Link>
  ) : (
    <div className={base}>{body}</div>
  );
}

/** "+12%" / "−8%" pill; green when the change is good. */
export function DeltaBadge({
  delta,
  invert = false,
  label,
}: {
  delta: number;
  invert?: boolean | undefined;
  label?: string | undefined;
}) {
  const pct = Math.round(delta * 100);
  const flat = pct === 0;
  const good = invert ? pct < 0 : pct > 0;
  const cls = flat
    ? "bg-ink-100 text-ink-600"
    : good
      ? "bg-success-light text-success-dark"
      : "bg-alert-light text-alert-dark";
  const arrow = flat ? "→" : pct > 0 ? "↑" : "↓";
  return (
    <span
      className={`inline-flex items-center gap-0.5 rounded-sm px-1.5 py-0.5 text-caption font-semibold tabular-nums ${cls}`}
      title={label}
      dir="ltr"
    >
      <span aria-hidden="true">{arrow}</span>
      {Math.abs(pct)}%{label ? <span className="sr-only"> {label}</span> : null}
    </span>
  );
}

/** Tiny inline trend line; decorative (the figure itself is the value). */
export function Sparkline({ values, className = "" }: { values: readonly number[]; className?: string }) {
  const w = 100;
  const h = 28;
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const span = max - min || 1;
  const step = w / (values.length - 1);
  const points = values.map((v, i) => `${(i * step).toFixed(2)},${(h - ((v - min) / span) * (h - 4) - 2).toFixed(2)}`);
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      aria-hidden="true"
      className={`mt-2.5 h-8 w-full text-primary [direction:ltr] rtl:-scale-x-100 ${className}`}
    >
      <polyline
        points={`0,${h} ${points.join(" ")} ${w},${h}`}
        fill="currentColor"
        fillOpacity="0.08"
        stroke="none"
      />
      <polyline
        points={points.join(" ")}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

function Skeleton({ className }: { className: string }) {
  return <div className={`animate-pulse rounded bg-ink-200 ${className}`} />;
}
