import { useId } from "react";
import type { PointerEvent, ReactNode } from "react";
import { Link } from "react-router-dom";

import { AnimatedNumber } from "./AnimatedNumber";
import type { Hue } from "./hue";
import { smoothPath } from "./AreaChart";

export type StatTone = "primary" | "info" | "success" | "warning" | "alert" | "neutral";
export type { Hue } from "./hue";

export interface StatCardProps {
  label: string;
  /** Pre-formatted display value (use lib/format helpers). */
  value: ReactNode;
  hint?: ReactNode | undefined;
  icon?: ReactNode | undefined;
  /** Meaning of the figure: a warning tile turns amber, a problem tile rose. */
  tone?: StatTone | undefined;
  /** The tile's colour. Without it, tiles in a row take the hues in turn. */
  accent?: Hue | undefined;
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
  /** When given, the figure counts up to this number, shown with `format`. */
  count?: { value: number; format: (value: number) => string } | undefined;
  /** Visible comparison text under the figure (e.g. "vs previous 30 days"). */
  compare?: string | undefined;
  className?: string | undefined;
}

/** Tones that carry meaning pin the tile's hue; the rest follow the row. */
const TONE_HUE: Partial<Record<StatTone, Hue>> = { warning: "amber", alert: "rose" };

/** Moves the tile's glow to the pointer (CSS reads --mx / --my). */
function followPointer(event: PointerEvent<HTMLElement>) {
  const el = event.currentTarget;
  const rect = el.getBoundingClientRect();
  el.style.setProperty("--mx", `${event.clientX - rect.left}px`);
  el.style.setProperty("--my", `${event.clientY - rect.top}px`);
}
function resetPointer(event: PointerEvent<HTMLElement>) {
  event.currentTarget.style.removeProperty("--mx");
  event.currentTarget.style.removeProperty("--my");
}

/** True when a series has enough points and movement to be worth drawing. */
export function isTrend(values: readonly number[] | undefined): values is readonly number[] {
  if (!values || values.length < 7) return false;
  return values.filter((v) => v !== 0).length >= 3;
}

/**
 * KPI tile for the dashboard and list headers: label, the figure, its change
 * against the previous period, and what the figure means. Each tile has a
 * hue (a top bar, label dot, icon chip, sparkline and a glow that follows
 * the pointer); a warning or problem tile is amber or rose so colour still
 * carries meaning there.
 */
export function StatCard({
  label,
  value,
  hint,
  icon,
  tone = "neutral",
  accent,
  loading = false,
  delta,
  invertDelta = false,
  deltaLabel,
  sparkline,
  to,
  count,
  compare,
  className = "",
}: StatCardProps) {
  const showDelta = delta !== undefined && delta !== null;
  const body = (
    <>
      <div className="flex items-center justify-between gap-2 px-4 pt-4">
        <p className="flex min-w-0 items-center gap-2 text-small font-medium text-ink-600">
          <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-[rgb(var(--tile))] shadow-[0_0_0_3px_rgb(var(--tile)/0.18)]" />
          <span className="truncate">{label}</span>
        </p>
        {icon !== undefined ? (
          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-md bg-[rgb(var(--tile-subtle))] text-[rgb(var(--tile))] [&>svg]:h-4 [&>svg]:w-4" aria-hidden="true">
            {icon}
          </span>
        ) : null}
      </div>
      <div className="px-4">
        {loading ? (
          <Skeleton className="mt-2.5 h-8 w-32" />
        ) : (
          <p
            key={typeof value === "string" || typeof value === "number" ? String(value) : undefined}
            className="figure stat-figure mt-1.5 min-w-0 whitespace-nowrap text-subtitle1 text-ink-900 sm:text-heading5 xl:text-heading4"
          >
            {count ? <AnimatedNumber value={count.value} format={count.format} /> : value}
          </p>
        )}
        {!loading && (showDelta || compare !== undefined) ? (
          <p className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-caption text-ink-600">
            {showDelta ? <DeltaBadge delta={delta} invert={invertDelta} label={deltaLabel} /> : null}
            {compare !== undefined ? <span>{compare}</span> : null}
          </p>
        ) : null}
        {hint !== undefined && !loading ? (
          <p className="mt-1.5 text-caption text-ink-600">{hint}</p>
        ) : null}
      </div>
      {isTrend(sparkline) && !loading ? (
        <Sparkline values={sparkline} className="mt-auto" />
      ) : (
        <span className="block h-4" aria-hidden="true" />
      )}
    </>
  );

  const base = `stat-tile group flex min-w-0 flex-col overflow-hidden rounded-lg bg-surface shadow-sm ${className}`;
  const hue = accent ?? TONE_HUE[tone];
  const shared = { "data-accent": hue, onPointerMove: followPointer, onPointerLeave: resetPointer };
  return to ? (
    <Link to={to} data-ripple="" className={`${base} lift press focus-visible:shadow-ring`} {...shared}>
      {body}
    </Link>
  ) : (
    <div className={base} {...shared}>{body}</div>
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
      ? "bg-trend-up-bg text-trend-up"
      : // A falling metric is a trend (Rose), not an error (Red).
        "bg-trend-down-bg text-trend-down";
  const arrow = flat ? "→" : pct > 0 ? "▲" : "▼";
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-pill px-2 py-0.5 text-caption font-semibold tabular-nums ${cls}`}
      title={label}
      dir="ltr"
    >
      <span aria-hidden="true" className="text-[9px]">{arrow}</span>
      {Math.abs(pct)}%{label ? <span className="sr-only"> {label}</span> : null}
    </span>
  );
}

/** Full-width soft area trend at the foot of a tile; decorative (the figure is the value). */
export function Sparkline({ values, className = "" }: { values: readonly number[]; className?: string }) {
  const id = useId();
  const w = 200;
  const h = 44;
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const span = max - min || 1;
  const step = w / (values.length - 1);
  const pts = values.map((v, i) => [i * step, h - ((v - min) / span) * (h - 8) - 3] as const);
  const line = smoothPath(pts);
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      aria-hidden="true"
      className={`mt-3 block h-11 w-full [direction:ltr] rtl:-scale-x-100 ${className}`}
    >
      <defs>
        <linearGradient id={`${id}-g`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="rgb(var(--tile, var(--color-chart-series1)))" stopOpacity="0.22" />
          <stop offset="100%" stopColor="rgb(var(--tile, var(--color-chart-series1)))" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${line} L ${w} ${h} L 0 ${h} Z`} fill={`url(#${id}-g)`} className="animate-fade-in" />
      <path
        d={line}
        fill="none"
        stroke="rgb(var(--tile, var(--color-chart-series1)))"
        strokeWidth="1.75"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
        pathLength={1}
        className="chart-draw"
      />
    </svg>
  );
}

function Skeleton({ className }: { className: string }) {
  return <div data-skeleton="" className={`animate-shimmer rounded-md bg-[linear-gradient(90deg,rgb(var(--color-ink-100))_0%,rgb(var(--color-ink-200)/0.9)_40%,rgb(var(--color-ink-100))_80%)] bg-[length:200%_100%] ${className}`} />;
}
