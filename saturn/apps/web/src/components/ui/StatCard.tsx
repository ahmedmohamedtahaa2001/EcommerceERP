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

const TONES: Record<StatTone, string> = {
  primary: "bg-primary-lightest text-primary",
  info: "bg-info-light/60 text-info",
  success: "bg-success-light/70 text-success",
  warning: "bg-warning-light text-secondary-darkest",
  alert: "bg-alert-light/70 text-alert",
  neutral: "bg-ink-100 text-ink-700",
};

/** KPI tile for the dashboard and list headers. */
export function StatCard({
  label,
  value,
  hint,
  icon,
  tone = "primary",
  loading = false,
  delta,
  invertDelta = false,
  deltaLabel,
  sparkline,
  to,
}: StatCardProps) {
  const body = (
    <>
      <div className="flex items-start justify-between gap-2">
        <p className="text-body2 font-semibold text-ink-600">{label}</p>
        {icon !== undefined ? (
          <span
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${TONES[tone]}`}
            aria-hidden="true"
          >
            {icon}
          </span>
        ) : null}
      </div>
      {loading ? (
        <Skeleton className="mt-2 h-7 w-24" />
      ) : (
        <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <p className="text-heading5 font-bold tracking-tight text-ink-900 tabular-nums">{value}</p>
          {delta !== undefined && delta !== null ? (
            <DeltaBadge delta={delta} invert={invertDelta} label={deltaLabel} />
          ) : null}
        </div>
      )}
      {sparkline && sparkline.length > 1 && !loading ? <Sparkline values={sparkline} /> : null}
      {hint !== undefined && !loading ? (
        <p className="mt-1 text-caption text-ink-600">{hint}</p>
      ) : null}
    </>
  );

  const base = "block rounded-lg bg-surface p-4 shadow-sm transition-shadow";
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
      ? "bg-success-light/60 text-success"
      : "bg-alert-light/60 text-alert";
  const arrow = flat ? "→" : pct > 0 ? "↑" : "↓";
  return (
    <span
      className={`inline-flex items-center gap-0.5 rounded-pill px-2 py-0.5 text-caption font-bold tabular-nums ${cls}`}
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
      className={`mt-2 h-7 w-full text-primary [direction:ltr] rtl:-scale-x-100 ${className}`}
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
