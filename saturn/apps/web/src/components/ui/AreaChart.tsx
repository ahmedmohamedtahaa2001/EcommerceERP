import { useId, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, MouseEvent, ReactNode } from "react";

import { niceMax } from "./Charts";

/**
 * Smooth area chart for one series, with an optional earlier period drawn as
 * a dashed line behind it (same length, aligned day by day). Dependency-free
 * SVG: lines keep a 1.75px stroke at any width (non-scaling-stroke), the
 * active point, crosshair and tooltip are HTML so they never distort.
 *
 * Follows the document direction (oldest point at inline-start), works with
 * mouse, touch and keyboard (arrows move, Enter selects, Escape clears), and
 * the line draws itself in once (switched off under reduced motion).
 */
export interface AreaPoint {
  key: string;
  value: number;
  /** The same position in the earlier period, if it is shown. */
  previous?: number | undefined;
}

export interface AreaChartProps {
  points: readonly AreaPoint[];
  ariaLabel: string;
  formatKey: (key: string) => string;
  formatValue: (value: number) => string;
  /** Axis labels: compact form of a value. Defaults to formatValue. */
  formatAxis?: (value: number) => string;
  currentLabel: string;
  previousLabel?: string | undefined;
  height?: number;
  onSelect?: ((index: number) => void) | undefined;
  /** Extra line under the value in the tooltip. */
  detail?: ((index: number) => ReactNode) | undefined;
}

const W = 1000;

export function AreaChart({
  points,
  ariaLabel,
  formatKey,
  formatValue,
  formatAxis = formatValue,
  currentLabel,
  previousLabel,
  height = 240,
  onSelect,
  detail,
}: AreaChartProps) {
  const id = useId();
  const plotRef = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<number | null>(null);
  const hasPrevious = points.some((p) => p.previous !== undefined);
  const max = niceMax(
    Math.max(0, ...points.map((p) => Math.max(p.value, p.previous ?? 0))),
  ) || 1;
  const H = height;
  const n = points.length;

  const x = (i: number) => (n <= 1 ? W / 2 : (i / (n - 1)) * W);
  const y = (v: number) => H - (v / max) * (H - 8);

  const { line, area, prevLine } = useMemo(() => {
    const cur = points.map((p, i) => [x(i), y(p.value)] as const);
    const prev = hasPrevious ? points.map((p, i) => [x(i), y(p.previous ?? 0)] as const) : [];
    const l = smoothPath(cur);
    return {
      line: l,
      area: cur.length > 0 ? `${l} L ${x(n - 1)} ${H} L ${x(0)} ${H} Z` : "",
      prevLine: prev.length > 0 ? smoothPath(prev) : "",
    };
  }, [points, max, H, hasPrevious]);

  const indexAt = (event: MouseEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
    let ratio = (event.clientX - rect.left) / rect.width;
    if (rtl) ratio = 1 - ratio;
    return Math.min(n - 1, Math.max(0, Math.round(ratio * (n - 1))));
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (n === 0) return;
    const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
    const forward = rtl ? "ArrowLeft" : "ArrowRight";
    const back = rtl ? "ArrowRight" : "ArrowLeft";
    if (event.key === forward || event.key === back) {
      event.preventDefault();
      const step = event.key === forward ? 1 : -1;
      setActive((c) => Math.min(n - 1, Math.max(0, (c ?? (step > 0 ? -1 : n)) + step)));
    } else if (event.key === "Enter" && active !== null) {
      onSelect?.(active);
    } else if (event.key === "Escape") {
      setActive(null);
    }
  };

  const ticks = [1, 0.5, 0];
  const labelEvery = Math.max(1, Math.ceil(n / 6));
  const point = active !== null ? points[active] : undefined;
  const pct = active !== null ? (n <= 1 ? 50 : (active / (n - 1)) * 100) : 0;
  const change =
    point && point.previous !== undefined && point.previous > 0
      ? (point.value - point.previous) / point.previous
      : null;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-3">
        <div
          className="flex shrink-0 flex-col justify-between pb-0 text-end text-caption leading-none text-ink-500 tabular-nums"
          style={{ height: H }}
          aria-hidden="true"
        >
          {ticks.map((t) => (
            <span key={t} className="-translate-y-1/2 first:translate-y-0 last:translate-y-0">
              {formatAxis(max * t)}
            </span>
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <div
            ref={plotRef}
            role="img"
            aria-label={ariaLabel}
            aria-describedby={point ? `${id}-tip` : undefined}
            tabIndex={0}
            onKeyDown={onKeyDown}
            onMouseMove={(e) => n > 0 && setActive(indexAt(e))}
            onMouseLeave={() => setActive(null)}
            onBlur={() => setActive(null)}
            onClick={(e) => {
              if (n === 0) return;
              const i = indexAt(e);
              setActive(i);
              onSelect?.(i);
            }}
            className={`no-focus-ring relative rounded-sm focus-visible:ring-2 focus-visible:ring-primary/40 ${onSelect ? "cursor-pointer" : "cursor-crosshair"}`}
            style={{ height: H }}
          >
            {/* Gridlines */}
            <div className="pointer-events-none absolute inset-0 flex flex-col justify-between" aria-hidden="true">
              <span className="border-t border-dashed border-ink-200" />
              <span className="border-t border-dashed border-ink-200" />
              <span className="border-t border-ink-300" />
            </div>
            <svg
              viewBox={`0 0 ${W} ${H}`}
              preserveAspectRatio="none"
              className="absolute inset-0 h-full w-full overflow-visible rtl:-scale-x-100"
              aria-hidden="true"
            >
              <defs>
                <linearGradient id={`${id}-fill`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="rgb(var(--color-chart-series1))" stopOpacity="0.22" />
                  <stop offset="100%" stopColor="rgb(var(--color-chart-series1))" stopOpacity="0" />
                </linearGradient>
              </defs>
              {prevLine ? (
                <path
                  d={prevLine}
                  fill="none"
                  stroke="rgb(var(--color-chart-previous))"
                  strokeWidth="1.5"
                  strokeDasharray="4 4"
                  vectorEffect="non-scaling-stroke"
                  className="animate-fade-in"
                />
              ) : null}
              {area ? <path d={area} fill={`url(#${id}-fill)`} className="animate-area-in" style={{ transformOrigin: "bottom", transformBox: "fill-box" }} /> : null}
              {line ? (
                <path
                  d={line}
                  fill="none"
                  stroke="rgb(var(--color-chart-series1))"
                  strokeWidth="2"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                  pathLength={1}
                  className="chart-draw"
                />
              ) : null}
            </svg>
            {point && active !== null ? (
              <>
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-y-0 w-px bg-ink-400/60"
                  style={{ insetInlineStart: `${pct}%` }}
                />
                {point.previous !== undefined ? (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute h-2 w-2 -translate-y-1/2 rounded-full border-2 border-surface bg-[rgb(var(--color-chart-previous))] ltr:-translate-x-1/2 rtl:translate-x-1/2"
                    style={{ insetInlineStart: `${pct}%`, top: y(point.previous) }}
                  />
                ) : null}
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute h-3 w-3 -translate-y-1/2 rounded-full border-2 border-surface bg-[rgb(var(--color-chart-series1))] shadow-md ltr:-translate-x-1/2 rtl:translate-x-1/2"
                  style={{ insetInlineStart: `${pct}%`, top: y(point.value) }}
                />
                <div
                  id={`${id}-tip`}
                  role="status"
                  className="pointer-events-none absolute top-0 z-10 min-w-[10rem] animate-pop rounded-lg bg-chart-tooltip px-3 py-2 text-caption text-chart-tooltip-fg shadow-lg"
                  style={
                    pct > 60
                      ? { insetInlineEnd: `calc(${100 - pct}% + 12px)` }
                      : { insetInlineStart: `calc(${pct}% + 12px)` }
                  }
                >
                  <span className="block text-chart-tooltip-fg/70">{formatKey(point.key)}</span>
                  <span className="mt-1 flex items-center justify-between gap-4">
                    <span className="flex items-center gap-1.5">
                      <span className="h-2 w-2 rounded-full bg-[rgb(var(--color-chart-series1))]" />
                      {currentLabel}
                    </span>
                    <span className="font-semibold tabular-nums">{formatValue(point.value)}</span>
                  </span>
                  {point.previous !== undefined && previousLabel ? (
                    <span className="mt-0.5 flex items-center justify-between gap-4 text-chart-tooltip-fg/75">
                      <span className="flex items-center gap-1.5">
                        <span className="h-0.5 w-2.5 bg-[rgb(var(--color-chart-previous))]" />
                        {previousLabel}
                      </span>
                      <span className="tabular-nums">{formatValue(point.previous)}</span>
                    </span>
                  ) : null}
                  {change !== null ? (
                    <span className={`mt-1 block font-medium ${change >= 0 ? "text-chart-tooltip-up" : "text-chart-tooltip-down"}`}>
                      {change >= 0 ? "▲" : "▼"} {Math.abs(Math.round(change * 100))}%
                    </span>
                  ) : null}
                  {detail ? <span className="mt-1 block text-chart-tooltip-fg/70">{detail(active)}</span> : null}
                </div>
              </>
            ) : null}
          </div>
          <div className="mt-2 flex text-caption text-ink-500" aria-hidden="true">
            {points.map((p, i) => {
              const shown = i % labelEvery === 0 || i === n - 1;
              // On phones every other label is dropped so dates never collide.
              const thin = shown && i !== 0 && i !== n - 1 && (i / labelEvery) % 2 === 1;
              return (
                <span key={p.key} className={`flex-1 whitespace-nowrap text-center first:text-start last:text-end ${thin ? "max-sm:invisible" : ""}`}>
                  {shown ? formatKey(p.key) : ""}
                </span>
              );
            })}
          </div>
        </div>
      </div>
      {hasPrevious && previousLabel ? (
        <div className="flex flex-wrap items-center gap-4 text-caption text-ink-600" aria-hidden="true">
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-4 rounded-full bg-[rgb(var(--color-chart-series1))]" />
            {currentLabel}
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-0 w-4 border-t-2 border-dashed border-[rgb(var(--color-chart-previous))]" />
            {previousLabel}
          </span>
        </div>
      ) : null}
    </div>
  );
}

/** Monotone cubic (Fritsch–Carlson) path: smooth, never overshoots the data. */
export function smoothPath(pts: ReadonlyArray<readonly [number, number]>): string {
  const n = pts.length;
  if (n === 0) return "";
  const first = pts[0]!;
  if (n === 1) return `M ${first[0]} ${first[1]}`;
  const dx: number[] = [];
  const m: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    dx.push(b[0] - a[0]);
    m.push(dx[i]! === 0 ? 0 : (b[1] - a[1]) / dx[i]!);
  }
  const t: number[] = [m[0]!];
  for (let i = 1; i < n - 1; i++) {
    const a = m[i - 1]!;
    const b = m[i]!;
    t.push(a * b <= 0 ? 0 : (3 * (dx[i - 1]! + dx[i]!)) / ((2 * dx[i]! + dx[i - 1]!) / a + (dx[i]! + 2 * dx[i - 1]!) / b));
  }
  t.push(m[n - 2]!);
  let d = `M ${first[0]} ${first[1]}`;
  for (let i = 0; i < n - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const h = dx[i]! / 3;
    d += ` C ${a[0] + h} ${a[1] + t[i]! * h} ${b[0] - h} ${b[1] - t[i + 1]! * h} ${b[0]} ${b[1]}`;
  }
  return d;
}
