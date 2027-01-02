import type { ReactNode } from "react";

import type {
  FreshnessLevel,
  HealthIssue,
  HealthRun,
  HealthState,
  InboxDelivery,
  ProviderOverview,
} from "../../../lib/api/integration-health";
import { formatDate, formatNumber, formatRelative } from "../../../lib/format";
import { useT } from "../../../lib/i18n";
import { Tag, type TagTone } from "../../../components/ui";
import { HUE, type Hue } from "../../../components/ui/hue";

type T = (key: string, params?: Record<string, string | number>) => string;

export const STATE_TONE: Record<HealthState, TagTone> = {
  healthy: "success",
  syncing: "info",
  degraded: "warning",
  attention: "alert",
  disconnected: "neutral",
  unknown: "neutral",
};

/** Dot colour for a state (also used in run and freshness rows). */
export const STATE_DOT: Record<HealthState, string> = {
  healthy: "bg-success",
  syncing: "bg-info animate-pulse",
  degraded: "bg-warning",
  attention: "bg-alert",
  disconnected: "bg-ink-400",
  unknown: "bg-ink-300",
};

export const RUN_TONE: Record<HealthRun["status"], TagTone> = {
  running: "info",
  success: "success",
  partial: "warning",
  failed: "alert",
  interrupted: "neutral",
};

export const FRESH_TONE: Record<FreshnessLevel, TagTone> = {
  fresh: "success",
  late: "warning",
  stale: "alert",
  never: "alert",
  unknown: "neutral",
};

export const SYNC_TONE: Record<ProviderOverview["sync"]["state"], TagTone> = {
  running: "info",
  success: "success",
  partial: "warning",
  failed: "alert",
  interrupted: "neutral",
  never: "neutral",
};

export const SEVERITY_TONE: Record<HealthIssue["severity"], TagTone> = { critical: "alert", warning: "warning" };

/** A duration in words: "45 s", "12 min", "1 h 5 min", "2 d 3 h". Pure apart from number formatting. */
export function formatDuration(ms: number | null | undefined, t: T): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return t("hc.dur.s", { s: formatNumber(s) });
  const m = Math.floor(s / 60);
  if (m < 60) return t("hc.dur.m", { m: formatNumber(m) });
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 === 0 ? t("hc.dur.h", { h: formatNumber(h) }) : t("hc.dur.hm", { h: formatNumber(h), m: formatNumber(m % 60) });
  return t("hc.dur.dh", { d: formatNumber(Math.floor(h / 24)), h: formatNumber(h % 24) });
}

/** "3 min ago", with the exact time in a tooltip; or a dash. */
export function When({ at, empty }: { at: string | null | undefined; empty?: string }) {
  if (!at) return <span className="text-ink-500">{empty ?? "—"}</span>;
  return (
    <time dateTime={at} title={formatDate(at)} className="whitespace-nowrap">
      {formatRelative(at)}
    </time>
  );
}

/** The one state of an integration, with a dot. */
export function StateBadge({ state }: { state: HealthState }) {
  const t = useT();
  return (
    <Tag tone={STATE_TONE[state]}>
      <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${STATE_DOT[state]}`} />
      {t(`hc.state.${state}`)}
    </Tag>
  );
}

/** A label above a value, for fact grids. */
export function Fact({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-caption text-ink-500">{label}</dt>
      <dd className="min-w-0 break-words text-body2 font-semibold text-ink-900">{children}</dd>
      {hint ? <dd className="text-caption text-ink-500">{hint}</dd> : null}
    </div>
  );
}

/** A count, a dash when not applicable, or "hidden" when the caller's role may not see it (never 0). */
export function Count({ value, hidden }: { value: number | null; hidden?: boolean }) {
  const t = useT();
  if (value === null) {
    return hidden ? (
      <span className="font-normal text-ink-500" title={t("hc.hiddenHelp")}>
        {t("hc.hidden")}
      </span>
    ) : (
      <span className="text-ink-500">—</span>
    );
  }
  return <span className={value > 0 ? "text-alert-dark" : undefined}>{formatNumber(value)}</span>;
}

const MARK: Partial<Record<string, { hue: Hue; initial: string }>> = {
  shopify: { hue: "green", initial: "S" },
  bosta: { hue: "blue", initial: "B" },
  whatsapp: { hue: "teal", initial: "W" },
};

/** A small mark for an integration: its initial in a tinted square (no third-party logos are bundled). */
export function ProviderMark({ provider, size = "md" }: { provider: InboxDelivery["provider"]; size?: "sm" | "md" | "lg" }) {
  const { hue, initial } = MARK[provider] ?? { hue: "violet", initial: "?" };
  const box = size === "lg" ? "h-11 w-11 text-heading6" : size === "sm" ? "h-6 w-6 text-caption" : "h-9 w-9 text-body1";
  return (
    <span aria-hidden="true" className={`grid shrink-0 place-items-center rounded-md font-bold ${HUE[hue].tint} ${HUE[hue].text} ${box}`}>
      {initial}
    </span>
  );
}

/** The text for a translation key, or the raw value when there is none. */
export function labelOr(t: T, key: string, raw: string): string {
  const label = t(key);
  return label === key ? raw : label;
}

/** Step names in words, joined; with `max`, the rest as "+N more". */
export function stepList(t: T, steps: readonly string[], max = Infinity): string {
  const names = steps.slice(0, max).map((s) => labelOr(t, `sync.step.${s}`, s)).join(t("hc.listJoin"));
  return steps.length > max ? `${names} ${t("hc.more", { n: formatNumber(steps.length - max) })}` : names;
}

/** Reading older history ended, or stopped, without having all of it. */
export const STOPPED: readonly string[] = ["partial", "failed", "limited", "unknown"];
