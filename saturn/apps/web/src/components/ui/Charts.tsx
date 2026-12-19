import { useId, useLayoutEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { HUE, type Hue } from "./hue";

/**
 * Small, dependency-free interactive charts. They follow the document
 * direction (oldest point at inline-start in both LTR and RTL), work with
 * mouse, touch and keyboard (arrow keys move between points), and keep one
 * accessible description for screen readers.
 */

export interface TrendPoint {
  /** ISO date (yyyy-mm-dd) or any key. */
  key: string;
  value: number;
}

export interface TrendChartProps {
  points: readonly TrendPoint[];
  /** Full accessible description for the chart. */
  ariaLabel: string;
  /** Short label for a point's key (date) on the axis and in the tooltip. */
  formatKey: (key: string) => string;
  /** Formats a value for the axis and the tooltip. */
  formatValue: (value: number) => string;
  /** Optional extra line in the tooltip for one point. */
  detail?: ((index: number) => ReactNode) | undefined;
  /** Chart height in px (plot area). */
  height?: number;
  className?: string;
  /** Called when a point is clicked. */
  onSelect?: ((index: number) => void) | undefined;
}

/** Vertical bars with gridlines, axis labels and a hover/focus tooltip. */
export function TrendChart({
  points,
  ariaLabel,
  formatKey,
  formatValue,
  detail,
  height = 160,
  className = "",
  onSelect,
}: TrendChartProps) {
  const [active, setActive] = useState<number | null>(null);
  const id = useId();
  const max = niceMax(Math.max(...points.map((p) => p.value), 0));
  const total = points.reduce((sum, p) => sum + p.value, 0);
  const labelEvery = Math.max(1, Math.ceil(points.length / 6));

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (points.length === 0) return;
    const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
    const forward = rtl ? "ArrowLeft" : "ArrowRight";
    const back = rtl ? "ArrowRight" : "ArrowLeft";
    if (event.key === forward || event.key === back) {
      event.preventDefault();
      const step = event.key === forward ? 1 : -1;
      setActive((current) => {
        const start = current ?? (step > 0 ? -1 : points.length);
        return Math.min(points.length - 1, Math.max(0, start + step));
      });
    } else if (event.key === "Enter" && active !== null) {
      onSelect?.(active);
    } else if (event.key === "Escape") {
      setActive(null);
    }
  };

  const activePoint = active !== null ? points[active] : undefined;

  return (
    <div className={`relative ${className}`}>
      <div className="flex gap-2">
        {/* Y axis */}
        <div
          className="flex shrink-0 flex-col justify-between text-end text-[11px] leading-none text-ink-500 tabular-nums"
          style={{ height }}
          aria-hidden="true"
        >
          <span>{formatValue(max)}</span>
          <span>{formatValue(max / 2)}</span>
          <span>{formatValue(0)}</span>
        </div>
        <div className="min-w-0 flex-1">
          <div
            role="img"
            aria-label={ariaLabel}
            aria-describedby={activePoint ? `${id}-tip` : undefined}
            tabIndex={0}
            onKeyDown={onKeyDown}
            onMouseLeave={() => setActive(null)}
            onBlur={() => setActive(null)}
            className="no-focus-ring relative flex items-end gap-[2px] rounded-sm focus-visible:ring-2 focus-visible:ring-primary/40"
            style={{ height }}
          >
            {/* Gridlines */}
            <div className="pointer-events-none absolute inset-0 flex flex-col justify-between" aria-hidden="true">
              <span className="border-t border-dashed border-ink-200" />
              <span className="border-t border-dashed border-ink-200" />
              <span className="border-t border-ink-300" />
            </div>
            {points.map((point, index) => {
              const pct = max === 0 ? 0 : (point.value / max) * 100;
              const isActive = index === active;
              return (
                <button
                  key={point.key}
                  type="button"
                  tabIndex={-1}
                  aria-hidden="true"
                  onMouseEnter={() => setActive(index)}
                  onFocus={() => setActive(index)}
                  onClick={() => {
                    setActive(index);
                    onSelect?.(index);
                  }}
                  className="group relative z-[1] flex h-full flex-1 cursor-pointer items-end"
                >
                  <span
                    className={`block w-full rounded-t-[3px] transition-colors ${
                      point.value > 0
                        ? isActive
                          ? "bg-primary-dark"
                          : active === null
                            ? "bg-primary group-hover:bg-primary-dark"
                            : "bg-primary/45"
                        : "bg-ink-200"
                    }`}
                    style={{ height: point.value > 0 ? `${Math.max(pct, 3)}%` : "2px" }}
                  />
                </button>
              );
            })}
            {activePoint && active !== null ? (
              <Tooltip id={`${id}-tip`} index={active} count={points.length}>
                <span className="block font-semibold">{formatKey(activePoint.key)}</span>
                <span className="block tabular-nums">{formatValue(activePoint.value)}</span>
                {detail ? <span className="block text-chart-tooltip-fg/70">{detail(active)}</span> : null}
              </Tooltip>
            ) : null}
          </div>
          {/* X axis */}
          <div className="mt-1.5 flex gap-[2px] text-[11px] text-ink-500" aria-hidden="true">
            {points.map((point, index) => (
              <span key={point.key} className="flex-1 overflow-visible whitespace-nowrap text-center">
                {index % labelEvery === 0 ? formatKey(point.key) : ""}
              </span>
            ))}
          </div>
        </div>
      </div>
      <span className="sr-only">{formatValue(total)}</span>
    </div>
  );
}

/**
 * Tooltip over the active bar. Near the edges it sticks to the chart edge;
 * otherwise it hangs from a zero-width anchor at the bar's centre, so it is
 * centred the same way in LTR and RTL.
 */
function Tooltip({
  id,
  index,
  count,
  children,
}: {
  id: string;
  index: number;
  count: number;
  children: ReactNode;
}) {
  const centre = ((index + 0.5) / count) * 100;
  const box =
    "pointer-events-none absolute z-10 whitespace-nowrap rounded-md bg-chart-tooltip px-2.5 py-1.5 text-caption text-chart-tooltip-fg shadow-lg";
  if (centre < 15 || centre > 85) {
    return (
      <div
        id={id}
        role="status"
        className={`${box} -top-2 -translate-y-full`}
        style={centre < 15 ? { insetInlineStart: 0 } : { insetInlineEnd: 0 }}
      >
        {children}
      </div>
    );
  }
  return (
    <div className="pointer-events-none absolute -top-2 z-10 w-0" style={{ insetInlineStart: `${centre}%` }}>
      <div id={id} role="status" className={`${box} bottom-0 left-0 -translate-x-1/2`}>
        {children}
      </div>
    </div>
  );
}

/** Rounds an axis maximum up to 1, 2, 2.5 or 5 × 10ⁿ. */
export function niceMax(value: number): number {
  if (value <= 0) return 0;
  const exp = Math.pow(10, Math.floor(Math.log10(value)));
  for (const m of [1, 2, 2.5, 5, 10]) {
    if (value <= m * exp) return m * exp;
  }
  return 10 * exp;
}

export interface DonutSlice {
  id: string;
  label: string;
  value: number;
  /** Any CSS colour, e.g. "rgb(var(--color-action-primary))". */
  color: string;
}

export interface DonutChartProps {
  slices: readonly DonutSlice[];
  /** Big figure in the centre. */
  centerValue: ReactNode;
  centerLabel: string;
  ariaLabel: string;
  formatValue?: (value: number) => string;
  /** Legend entries become buttons when set. */
  onSelect?: ((id: string) => void) | undefined;
  className?: string;
}

/** Ring chart with a legend; hovering a slice or legend entry highlights it. */
export function DonutChart({
  slices,
  centerValue,
  centerLabel,
  ariaLabel,
  formatValue = (v) => String(v),
  onSelect,
  className = "",
}: DonutChartProps) {
  const [hover, setHover] = useState<string | null>(null);
  const visible = slices.filter((s) => s.value > 0);
  const total = visible.reduce((sum, s) => sum + s.value, 0);
  const r = 42;
  const c = 2 * Math.PI * r;
  let offset = 0;

  return (
    <div className={`flex flex-col items-center gap-6 sm:flex-row sm:items-center ${className}`}>
      <div className="relative h-36 w-36 shrink-0">
        <svg viewBox="0 0 100 100" className="h-full w-full -rotate-90" role="img" aria-label={ariaLabel}>
          <circle cx="50" cy="50" r={r} fill="none" stroke="rgb(var(--color-ink-200))" strokeWidth="12" />
          {visible.map((slice) => {
            const len = total === 0 ? 0 : (slice.value / total) * c;
            const dash = `${Math.max(len - 1.5, 0.01)} ${c}`;
            const el = (
              <circle
                key={slice.id}
                cx="50"
                cy="50"
                r={r}
                fill="none"
                stroke={slice.color}
                strokeWidth={hover === slice.id ? 15 : 12}
                strokeDasharray={dash}
                strokeDashoffset={-offset}
                className="cursor-pointer transition-[stroke-width,opacity]"
                opacity={hover === null || hover === slice.id ? 1 : 0.35}
                onMouseEnter={() => setHover(slice.id)}
                onMouseLeave={() => setHover(null)}
                onClick={() => onSelect?.(slice.id)}
              >
                <title>{`${slice.label}: ${formatValue(slice.value)}`}</title>
              </circle>
            );
            offset += len;
            return el;
          })}
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="text-heading6 font-bold text-ink-900 tabular-nums">
            {hover ? formatValue(visible.find((s) => s.id === hover)?.value ?? 0) : centerValue}
          </span>
          <span className="max-w-[6rem] truncate text-caption text-ink-600">
            {hover ? visible.find((s) => s.id === hover)?.label : centerLabel}
          </span>
        </div>
      </div>
      <ul className="flex w-full min-w-0 flex-col gap-1">
        {visible.map((slice) => {
          const share = total === 0 ? 0 : Math.round((slice.value / total) * 100);
          const content = (
            <>
              <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: slice.color }} aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate text-start">{slice.label}</span>
              <span className="font-semibold tabular-nums text-ink-900">{formatValue(slice.value)}</span>
              <span className="w-10 text-end text-ink-500 tabular-nums">{share}%</span>
            </>
          );
          const cls = `flex w-full items-center gap-2 rounded-md px-2 py-1 text-body2 text-ink-700 ${
            hover === slice.id ? "bg-ink-100" : ""
          }`;
          return (
            <li key={slice.id} onMouseEnter={() => setHover(slice.id)} onMouseLeave={() => setHover(null)}>
              {onSelect ? (
                <button type="button" className={`${cls} hover:bg-ink-100`} onClick={() => onSelect(slice.id)}>
                  {content}
                </button>
              ) : (
                <div className={cls}>{content}</div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Segmented control (pill group) for periods and metric switches. */
export function Segmented<T extends string | number>({
  options,
  value,
  onChange,
  ariaLabel,
  accent = "blue",
  className = "",
}: {
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  /** Colour of the chosen option (a tint with text in the same hue). */
  accent?: Hue;
  className?: string;
}) {
  const tint = { thumb: `${HUE[accent].tint} ring-1 ${HUE[accent].ring}`, text: HUE[accent].text };
  // A tinted thumb slides under the chosen option (measured after layout).
  const groupRef = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ left: number; width: number } | null>(null);
  const index = options.findIndex((o) => o.value === value);
  useLayoutEffect(() => {
    const group = groupRef.current;
    const button = group?.querySelectorAll<HTMLButtonElement>("button")[index];
    if (!group || !button) return;
    setThumb({ left: button.offsetLeft, width: button.offsetWidth });
  }, [index, options.length]);
  return (
    <div
      ref={groupRef}
      role="group"
      aria-label={ariaLabel}
      className={`relative inline-flex max-w-full overflow-x-auto rounded-lg bg-ink-100 p-1 shadow-[inset_0_0_0_1px_rgb(var(--color-ink-200))] ${className}`}
    >
      {thumb ? (
        <span
          aria-hidden="true"
          className={`absolute top-1 bottom-1 rounded-md shadow-md transition-[left,width] duration-300 ease-[cubic-bezier(0.34,1.4,0.64,1)] ${tint.thumb}`}
          style={{ left: thumb.left, width: thumb.width }}
        />
      ) : null}
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={String(option.value)}
            type="button"
            aria-pressed={selected}
            data-ripple=""
            onClick={() => onChange(option.value)}
            className={`relative z-[1] whitespace-nowrap rounded-md px-3 py-1 text-small font-medium transition-colors duration-200 ${
              selected ? `font-semibold ${tint.text} ${thumb ? "" : tint.thumb}` : "text-ink-600 hover:text-ink-900"
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
