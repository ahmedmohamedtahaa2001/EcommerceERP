import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import { getAttention, getSetupChecklist, type AttentionQueue } from "../../lib/api/finance";
import { useT } from "../../lib/i18n";
import { formatNumber } from "../../lib/format";
import { Skeleton } from "../../components/ui";

function waited(hours: number, t: (k: string, p?: Record<string, string | number>) => string) {
  if (hours < 1) return t("needs.justNow");
  return hours >= 48 ? t("needs.days", { n: formatNumber(Math.floor(hours / 24)) }) : t("needs.hours", { n: formatNumber(hours) });
}

function QueueCard({
  title,
  hint,
  queue,
  to,
  urgentAfterHours,
}: {
  title: string;
  hint: string;
  queue: AttentionQueue;
  to: string;
  urgentAfterHours: number;
}) {
  const t = useT();
  const oldest = queue.oldest[0];
  const urgent = oldest !== undefined && oldest.waitingHours >= urgentAfterHours;
  return (
    <Link
      to={to}
      className={`block rounded-lg border p-4 transition-colors hover:bg-ink-100/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary ${
        urgent ? "border-warning bg-warning/5" : "border-ink-200 bg-surface"
      }`}
    >
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-body2 font-semibold text-ink-800">{title}</span>
        <span className="text-heading5 font-semibold text-ink-900">{formatNumber(queue.count)}</span>
      </div>
      <p className="mt-1 text-caption text-ink-600">
        {oldest
          ? t("needs.oldest", { order: oldest.orderNumber, wait: waited(oldest.waitingHours, t) })
          : hint}
      </p>
    </Link>
  );
}

/**
 * "Needs you now" (Bosla comparison): the four queues that block money —
 * orders waiting for the customer's yes, orders to pack and ship, held
 * orders, and open problems — each with how long the oldest has waited.
 */
export function NeedsYouNow() {
  const t = useT();
  const q = useQuery({ queryKey: ["attention"], queryFn: getAttention, refetchInterval: 60_000 });
  if (q.isLoading) return <Skeleton className="h-28" />;
  if (!q.data) return null;
  const a = q.data;
  return (
    <section aria-label={t("needs.title")}>
      <h2 className="mb-3 text-heading6 font-semibold text-ink-900">{t("needs.title")}</h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <QueueCard title={t("needs.toConfirm")} hint={t("needs.none")} queue={a.toConfirm} to="/confirmations" urgentAfterHours={6} />
        <QueueCard title={t("needs.toShip")} hint={t("needs.none")} queue={a.toShip} to="/shipping" urgentAfterHours={24} />
        <QueueCard title={t("needs.onHold")} hint={t("needs.none")} queue={a.onHold} to="/orders?status=on_hold&range=all" urgentAfterHours={24} />
        <Link
          to="/exceptions"
          className={`block rounded-lg border p-4 transition-colors hover:bg-ink-100/60 ${
            a.problems.overdue > 0 ? "border-alert bg-alert/5" : "border-ink-200 bg-surface"
          }`}
        >
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-body2 font-semibold text-ink-800">{t("needs.problems")}</span>
            <span className="text-heading5 font-semibold text-ink-900">{formatNumber(a.problems.count)}</span>
          </div>
          <p className={`mt-1 text-caption ${a.problems.overdue > 0 ? "font-semibold text-alert" : "text-ink-600"}`}>
            {a.problems.overdue > 0 ? t("needs.overdue", { n: formatNumber(a.problems.overdue) }) : t("needs.none")}
          </p>
        </Link>
      </div>
    </section>
  );
}

/**
 * Setup checklist, computed from the data; hidden once everything is done.
 * Kept small and low on the page: only the steps still open are shown, each
 * a link to where it is done.
 */
export function SetupChecklist() {
  const t = useT();
  const q = useQuery({ queryKey: ["setup-checklist"], queryFn: getSetupChecklist });
  if (!q.data || q.data.doneCount === q.data.total) return null;
  const { items, doneCount, total } = q.data;
  const open = items.filter((item) => !item.done);
  return (
    <section aria-labelledby="setup-title" className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-lg bg-surface px-5 py-4 shadow-sm">
      <div className="flex min-w-[12rem] flex-col gap-2">
        <h2 id="setup-title" className="text-body2 font-semibold text-ink-900">
          {t("dashboard.setup.show", { done: formatNumber(doneCount), total: formatNumber(total) })}
        </h2>
        <div className="h-1.5 w-48 overflow-hidden rounded-pill bg-ink-200" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={doneCount} aria-labelledby="setup-title">
          <div className="h-full rounded-pill bg-primary" style={{ width: `${(doneCount / total) * 100}%` }} />
        </div>
      </div>
      {/* The open steps share the remaining width, so the bar has no empty tail. */}
      <ul role="list" className="flex min-w-0 flex-1 flex-wrap gap-2">
        {open.map((item) => (
          <li key={item.key} className="flex min-w-0 flex-1 basis-40">
            <Link
              to={item.href}
              className="flex min-w-0 flex-1 items-center justify-center gap-1.5 text-center sm:whitespace-nowrap rounded-md border border-ink-200 px-3 py-1.5 text-small font-medium text-ink-800 transition-colors hover:border-ink-300 hover:bg-ink-100"
            >
              <span aria-hidden="true" className="h-3.5 w-3.5 rounded-full border border-ink-400" />
              {t(`setup.item.${item.key}`)}
              <span className="sr-only">{t("setup.todo")}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
