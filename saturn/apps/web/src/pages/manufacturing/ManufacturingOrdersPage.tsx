import { useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";

import { Button, Card, EmptyState, ErrorState, PageHeader, Skeleton, Table, Tabs, TD, TH, THead, TR } from "../../components/ui";
import { listManufacturingOrders } from "../../lib/api/manufacturing";
import { formatDate, formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { MoStatusTag, NewOrderModal, PriorityTag, useCan } from "./shared";

const FILTERS = ["active", "on_hold", "draft", "completed", "cancelled", "all"] as const;

/** Every manufacturing order, by status. */
export function ManufacturingOrdersPage() {
  const t = useT();
  const canPlan = useCan("manufacturing:write");
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("active");
  const [creating, setCreating] = useState(false);
  const q = useInfiniteQuery({
    queryKey: ["mfg-orders", filter],
    queryFn: ({ pageParam }) => listManufacturingOrders(filter === "all" ? undefined : filter, pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
  const rows = q.data?.pages.flatMap((p) => p.orders) ?? [];
  return (
    <div className="space-y-6">
      <PageHeader
        title={t("mfg.orders.title")}
        description={t("mfg.orders.description")}
        actions={canPlan ? <Button onClick={() => setCreating(true)}>{t("mfg.order.new")}</Button> : undefined}
      />
      <Tabs
        value={filter}
        onChange={(v) => setFilter(v as typeof filter)}
        items={FILTERS.map((f) => ({ id: f, label: t(`mfg.orders.filter.${f}`) }))}
      />
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.isLoading ? (
        <Skeleton className="h-40" />
      ) : rows.length === 0 ? (
        <EmptyState title={t("mfg.orders.empty")} description={t("mfg.orders.emptyHint")} />
      ) : (
        <Card className="p-0">
          <Table ariaLabel={t("mfg.orders.title")}>
            <THead>
              <TR>
                <TH>{t("mfg.col.number")}</TH>
                <TH>{t("mfg.product")}</TH>
                <TH>{t("mfg.col.pieces")}</TH>
                <TH>{t("mfg.col.finished")}</TH>
                <TH>{t("mfg.col.steps")}</TH>
                <TH>{t("mfg.plannedFinish")}</TH>
                <TH>{t("mfg.col.status")}</TH>
              </TR>
            </THead>
            <tbody>
              {rows.map((mo) => (
                <TR key={mo.id}>
                  <TD>
                    <Link className="font-mono text-primary hover:underline" to={`/manufacturing/orders/${mo.id}`}>{mo.number}</Link>
                  </TD>
                  <TD>
                    {mo.productName} <PriorityTag priority={mo.priority} />
                  </TD>
                  <TD>{formatNumber(mo.plannedQty)}</TD>
                  <TD>{mo.status === "completed" ? formatNumber(mo.finishedQty) : "—"}</TD>
                  <TD>{mo.jobsTotal > 0 ? t("mfg.stepsDone", { done: formatNumber(mo.jobsDone), total: formatNumber(mo.jobsTotal) }) : "—"}</TD>
                  <TD>{mo.plannedFinish ? formatDate(mo.plannedFinish) : "—"}</TD>
                  <TD><MoStatusTag status={mo.status} late={mo.late} /></TD>
                </TR>
              ))}
            </tbody>
          </Table>
          {q.hasNextPage ? (
            <div className="p-4 text-center">
              <Button variant="outlined" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
                {t("mfg.loadMore")}
              </Button>
            </div>
          ) : null}
        </Card>
      )}
      {creating ? <NewOrderModal open onClose={() => setCreating(false)} /> : null}
    </div>
  );
}
