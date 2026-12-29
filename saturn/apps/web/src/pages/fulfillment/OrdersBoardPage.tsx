import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import { getBoard } from "../../lib/api/fulfillment";
import { useT } from "../../lib/i18n";
import { formatMoney, formatNumber, formatRelative } from "../../lib/format";
import { Button, ErrorState, PageHeader, Skeleton } from "../../components/ui";

const PROBLEM_LANES = new Set(["item_problem", "address_problem", "other_problem"]);

/**
 * Orders board (Nexus comparison): every open order in a lane by where it
 * is — new, preparing, shipping, done — with item and address problems in
 * their own lanes so they're never lost among new orders.
 */
export function OrdersBoardPage() {
  const t = useT();
  const q = useQuery({ queryKey: ["orders-board"], queryFn: () => getBoard(), refetchInterval: 60_000 });
  return (
    <div className="space-y-4">
      <PageHeader
        title={t("board.title")}
        description={t("board.description")}
        actions={<Link to="/orders"><Button variant="outlined">{t("board.listView")}</Button></Link>}
      />
      {q.isError && !q.data ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.isLoading || !q.data ? (
        <Skeleton className="h-96" />
      ) : (
        <div className="flex gap-3 overflow-x-auto pb-2">
          {q.data.lanes
            .filter((l) => l.lane !== "closed_other" && (l.total > 0 || !PROBLEM_LANES.has(l.lane)))
            .map((lane) => (
              <section
                key={lane.lane}
                aria-label={t(`board.lane.${lane.lane}`)}
                className={`flex w-72 shrink-0 flex-col rounded-lg border ${
                  PROBLEM_LANES.has(lane.lane) ? "border-alert/40 bg-alert/5" : "border-ink-200 bg-ink-100/40"
                }`}
              >
                <header className="flex items-center justify-between px-3 py-2">
                  <h2 className="text-body2 font-semibold">{t(`board.lane.${lane.lane}`)}</h2>
                  <span className="rounded-full bg-surface px-2 text-caption font-bold">{formatNumber(lane.total)}</span>
                </header>
                <ul className="flex max-h-[70vh] flex-col gap-2 overflow-y-auto px-2 pb-2">
                  {lane.cards.map((c) => (
                    <li key={c.orderId}>
                      <Link to={`/orders/${c.orderId}`} className="block rounded border border-ink-200 bg-surface p-2 hover:shadow-md">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-body2 text-info">{c.orderNumber}</span>
                          <span className="text-caption text-ink-500">{formatRelative(c.createdAt)}</span>
                        </div>
                        <div className="truncate text-body2">{c.customerName ?? c.phone}</div>
                        <div className="flex items-center justify-between text-caption text-ink-600">
                          <span>{formatMoney(c.totalMinor)}</span>
                          <span>{c.channel}</span>
                        </div>
                        {c.problem ? <div className="mt-1 text-caption font-semibold text-alert">{t(`reason.${c.problem}`)}</div> : null}
                      </Link>
                    </li>
                  ))}
                  {lane.total > lane.cards.length ? (
                    <li className="text-center text-caption text-ink-500">{t("board.more", { n: formatNumber(lane.total - lane.cards.length) })}</li>
                  ) : null}
                </ul>
              </section>
            ))}
        </div>
      )}
    </div>
  );
}
