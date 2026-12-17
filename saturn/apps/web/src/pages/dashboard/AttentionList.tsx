import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { apiFetch } from "../../lib/api/client";
import { getAttention, type AttentionQueue } from "../../lib/api/finance";
import { formatMoney, formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Skeleton } from "../../components/ui";
import { CheckCircleIcon, ChevronRightIcon } from "../../layout/icons";

interface TodayDigest {
  lateOrders: { count: number; valueMinor: number; examples: Array<{ id: string; number: string; days: number }> };
  lowStock: { count: number; examples: Array<{ sku: string; available: number }> };
  failedDeliveries: { count: number };
  unansweredTickets: { count: number; overdue: number };
  codUnpaid: { count: number; valueMinor: number };
  syncProblem: boolean;
}

type Tone = "alert" | "warning" | "neutral";

interface Row {
  key: string;
  tone: Tone;
  /** The figure shown first; null for yes/no items (sync problem). */
  count: number | null;
  label: string;
  detail: string;
  to: string;
}

const TONE_ORDER: Record<Tone, number> = { alert: 0, warning: 1, neutral: 2 };

const COUNT_CLASS: Record<Tone, string> = {
  alert: "bg-alert-light text-alert-dark",
  warning: "bg-warning-light text-warning-dark",
  neutral: "bg-ink-100 text-ink-800",
};

const TONE_TEXT: Record<Tone, string> = {
  alert: "text-alert-dark",
  warning: "text-warning-dark",
  neutral: "text-ink-600",
};

type T = (key: string, params?: Record<string, string | number>) => string;

function waited(hours: number, t: T): string {
  if (hours < 1) return t("needs.justNow");
  return hours >= 48 ? t("needs.days", { n: formatNumber(Math.floor(hours / 24)) }) : t("needs.hours", { n: formatNumber(hours) });
}

function queueRow(key: string, label: string, queue: AttentionQueue, to: string, urgentAfterHours: number, t: T): Row | null {
  if (queue.count === 0) return null;
  const oldest = queue.oldest[0];
  const urgent = oldest !== undefined && oldest.waitingHours >= urgentAfterHours;
  return {
    key,
    tone: urgent ? "warning" : "neutral",
    count: queue.count,
    label,
    detail: oldest ? t("needs.oldest", { order: oldest.orderNumber, wait: waited(oldest.waitingHours, t) }) : "",
    to,
  };
}

/**
 * The owner's first question, "what needs me?", answered in one list: only
 * items with something waiting, most urgent first, each a link to the work.
 * Built from the same two endpoints as before (`/v1/dashboard/today` and the
 * attention queues), so nothing here is estimated or invented.
 */
export function AttentionList({ canSeeSupport }: { canSeeSupport: boolean }) {
  const t = useT();
  const today = useQuery({
    queryKey: ["dashboard-today"],
    queryFn: () => apiFetch<TodayDigest>("/v1/dashboard/today"),
    refetchInterval: 120_000,
  });
  const queues = useQuery({ queryKey: ["attention"], queryFn: getAttention, refetchInterval: 60_000 });

  const loading = today.isLoading || queues.isLoading;
  const d = today.data;
  const a = queues.data;

  const rows: Row[] = [];
  if (d && d.lateOrders.count > 0) {
    rows.push({
      key: "late",
      tone: "alert",
      count: d.lateOrders.count,
      label: t("dashboard.att.late"),
      detail: `${formatMoney(d.lateOrders.valueMinor)} · ${d.lateOrders.examples
        .map((e) => `${e.number} (${t("today.days", { n: e.days })})`)
        .join(", ")}`,
      to: "/orders?stage=action&range=all",
    });
  }
  if (a) {
    const problems = a.problems;
    if (problems.count > 0) {
      rows.push({
        key: "problems",
        tone: problems.overdue > 0 ? "alert" : "warning",
        count: problems.count,
        label: t("needs.problems"),
        detail: problems.overdue > 0 ? t("needs.overdue", { n: formatNumber(problems.overdue) }) : "",
        to: "/exceptions",
      });
    }
    for (const row of [
      queueRow("confirm", t("needs.toConfirm"), a.toConfirm, "/confirmations", 6, t),
      queueRow("ship", t("needs.toShip"), a.toShip, "/shipping", 24, t),
      queueRow("hold", t("needs.onHold"), a.onHold, "/orders?status=on_hold&range=all", 24, t),
    ]) {
      if (row) rows.push(row);
    }
  }
  if (d) {
    if (d.failedDeliveries.count > 0) {
      rows.push({ key: "failed", tone: "alert", count: d.failedDeliveries.count, label: t("dashboard.att.failed"), detail: t("today.failedHint"), to: "/returns" });
    }
    if (canSeeSupport && d.unansweredTickets.count > 0) {
      rows.push({
        key: "tickets",
        tone: d.unansweredTickets.overdue > 0 ? "alert" : "warning",
        count: d.unansweredTickets.count,
        label: t("dashboard.att.tickets"),
        detail: d.unansweredTickets.overdue > 0 ? t("today.ticketsOverdue", { n: d.unansweredTickets.overdue }) : t("today.ticketsHint"),
        to: "/support",
      });
    }
    if (d.codUnpaid.count > 0) {
      rows.push({ key: "cod", tone: "warning", count: d.codUnpaid.count, label: t("dashboard.att.cod"), detail: formatMoney(d.codUnpaid.valueMinor), to: "/finance/cod" });
    }
    if (d.lowStock.count > 0) {
      rows.push({
        key: "stock",
        tone: "warning",
        count: d.lowStock.count,
        label: t("dashboard.att.lowStock"),
        detail: d.lowStock.examples.map((e) => `${e.sku}: ${formatNumber(e.available)}`).join(" · "),
        to: "/inventory/availability",
      });
    }
    if (d.syncProblem) {
      rows.push({ key: "sync", tone: "warning", count: null, label: t("today.sync"), detail: t("today.syncHint"), to: "/integrations/health" });
    }
  }
  rows.sort((x, y) => TONE_ORDER[x.tone] - TONE_ORDER[y.tone]);

  return (
    <section aria-labelledby="dash-attention" className="rounded-lg border border-ink-200 bg-surface">
      <header className="flex items-center justify-between gap-3 border-b border-ink-200 px-5 py-3.5">
        <h2 id="dash-attention" className="text-body1 font-semibold text-ink-900">
          {t("dashboard.att.title")}
        </h2>
        {!loading && rows.length > 0 ? (
          <span className="text-caption text-ink-600">{t("dashboard.att.count", { n: formatNumber(rows.length) })}</span>
        ) : null}
      </header>
      {loading ? (
        <div className="flex flex-col gap-2 p-5" aria-busy="true">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-2/3" />
        </div>
      ) : rows.length === 0 ? (
        <p role="status" className="flex items-center gap-2.5 px-5 py-5 text-body2 text-ink-700">
          <span className="text-success [&>svg]:h-5 [&>svg]:w-5">
            <CheckCircleIcon />
          </span>
          {t("today.allClear")}
        </p>
      ) : (
        <ul role="list" className="grid divide-y divide-ink-200 lg:grid-cols-2 lg:divide-y-0 lg:[&>li:nth-child(n+3)]:border-t lg:[&>li:nth-child(even)]:border-s lg:[&>li]:border-ink-200">
          {rows.map((row) => (
            <li key={row.key} className="min-w-0">
              <AttentionRow row={row} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function AttentionRow({ row }: { row: Row }): ReactNode {
  const t = useT();
  return (
    <Link
      to={row.to}
      className="group flex h-full min-w-0 items-center gap-3 px-4 py-3 sm:gap-3.5 sm:px-5 transition-colors hover:bg-ink-100/60 focus-visible:-outline-offset-2"
    >
      <span
        className={`flex h-9 min-w-9 shrink-0 items-center justify-center rounded-md px-2 text-body1 font-semibold tabular-nums ${COUNT_CLASS[row.tone]}`}
      >
        {row.count === null ? "!" : formatNumber(row.count)}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-body2 font-medium text-ink-900">{row.label}</span>
        {row.detail ? (
          <span className={`block truncate text-caption ${TONE_TEXT[row.tone]}`}>{row.detail}</span>
        ) : null}
      </span>
      {row.tone !== "neutral" ? (
        <span className="sr-only">{t(row.tone === "alert" ? "dashboard.att.urgent" : "dashboard.att.soon")}</span>
      ) : null}
      <span
        aria-hidden="true"
        className="shrink-0 text-ink-400 transition-transform group-hover:translate-x-0.5 group-hover:text-ink-700 rtl:group-hover:-translate-x-0.5 rtl:-scale-x-100"
      >
        <ChevronRightIcon size={16} />
      </span>
    </Link>
  );
}
