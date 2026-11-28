import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import { getAttention, getSetupChecklist, type AttentionQueue } from "../../lib/api/finance";
import { useT } from "../../lib/i18n";
import { formatNumber } from "../../lib/format";
import { Card, Skeleton } from "../../components/ui";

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
        <span className="text-heading5 font-bold text-ink-900">{formatNumber(queue.count)}</span>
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
        <QueueCard title={t("needs.onHold")} hint={t("needs.none")} queue={a.onHold} to="/orders?status=on_hold" urgentAfterHours={24} />
        <Link
          to="/exceptions"
          className={`block rounded-lg border p-4 transition-colors hover:bg-ink-100/60 ${
            a.problems.overdue > 0 ? "border-alert bg-alert/5" : "border-ink-200 bg-surface"
          }`}
        >
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-body2 font-semibold text-ink-800">{t("needs.problems")}</span>
            <span className="text-heading5 font-bold text-ink-900">{formatNumber(a.problems.count)}</span>
          </div>
          <p className={`mt-1 text-caption ${a.problems.overdue > 0 ? "font-semibold text-alert" : "text-ink-600"}`}>
            {a.problems.overdue > 0 ? t("needs.overdue", { n: formatNumber(a.problems.overdue) }) : t("needs.none")}
          </p>
        </Link>
      </div>
    </section>
  );
}

/** Setup checklist, computed from the data; hidden once everything is done. */
export function SetupChecklist() {
  const t = useT();
  const q = useQuery({ queryKey: ["setup-checklist"], queryFn: getSetupChecklist });
  if (!q.data || q.data.doneCount === q.data.total) return null;
  const { items, doneCount, total } = q.data;
  return (
    <Card className="p-4">
      <div className="mb-3 flex items-baseline justify-between gap-2">
        <h2 className="text-heading6 font-semibold text-ink-900">{t("setup.title")}</h2>
        <span className="text-caption text-ink-600">{t("setup.progress", { done: formatNumber(doneCount), total: formatNumber(total) })}</span>
      </div>
      <div className="mb-3 h-2 w-full overflow-hidden rounded bg-ink-200" aria-hidden="true">
        <div className="h-full bg-success" style={{ width: `${(doneCount / total) * 100}%` }} />
      </div>
      <ul className="grid gap-2 sm:grid-cols-2">
        {items.map((item) => (
          <li key={item.key} className="flex items-center gap-2 text-body2">
            <span
              aria-hidden="true"
              className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-caption ${
                item.done ? "bg-success text-white" : "border border-ink-400"
              }`}
            >
              {item.done ? "✓" : ""}
            </span>
            {item.done ? (
              <span className="text-ink-500 line-through">{t(`setup.item.${item.key}`)}</span>
            ) : (
              <Link className="text-info hover:underline" to={item.href}>
                {t(`setup.item.${item.key}`)}
              </Link>
            )}
            <span className="sr-only">{item.done ? t("setup.done") : t("setup.todo")}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
