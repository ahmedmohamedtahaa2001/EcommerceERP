import { useEffect } from "react";
import { Link } from "react-router-dom";
import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { listConfirmations } from "../../lib/api/finance";
import { formatDayAndTime, formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Card, EmptyState, ErrorState, Pagination, Skeleton, Table, TD, TH, THead, TR } from "../../components/ui";
import { DueAmount } from "./DueAmount";

const PAGE_SIZE = 25;

/** Calls that are answered, newest first. */
export function AnsweredList({ q, outcome, by, page, onPage }: { q: string; outcome: string; by: string; page: number; onPage: (page: number) => void }) {
  const t = useT();
  const answered = useQuery({
    queryKey: ["confirmations", "resolved", q, outcome, by, page],
    queryFn: () => listConfirmations("resolved", { q, outcome, by, page, pageSize: PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });
  // A page past the end knows no total: go back to the first.
  const gone = answered.data !== undefined && !answered.isPlaceholderData && answered.data.confirmations.length === 0 && page > 1;
  useEffect(() => { if (gone) onPage(1); }, [gone, onPage]);
  return (
    <>
      <Card className="p-0">
        {answered.isError && answered.data === undefined ? (
          <ErrorState error={answered.error} onRetry={() => void answered.refetch()} />
        ) : answered.isLoading ? (
          <Skeleton className="m-4 h-40" />
        ) : (answered.data?.confirmations ?? []).length === 0 ? (
          <EmptyState title={t(q || outcome || by ? "call.emptySearch" : "confirm.empty.resolved")} />
        ) : (
          <Table ariaLabel={t("call.filter.resolved")}>
            <THead>
              <TR>
                <TH>{t("confirm.col.order")}</TH>
                <TH>{t("confirm.col.customer")}</TH>
                <TH>{t("confirm.col.amount")}</TH>
                <TH>{t("confirm.col.outcome")}</TH>
                <TH>{t("confirm.col.by")}</TH>
                <TH>{t("call.col.when")}</TH>
              </TR>
            </THead>
            <tbody>
              {answered.data!.confirmations.map((row) => (
                <TR key={row.taskId}>
                  <TD><Link className="font-mono text-primary hover:underline" to={`/orders/${encodeURIComponent(row.orderId)}`}>{row.orderNumber}</Link></TD>
                  <TD>{row.customerName ?? "—"}</TD>
                  <TD><DueAmount row={row} /></TD>
                  <TD className={row.outcome === "confirmed" ? "text-success" : row.outcome === "cancelled" ? "text-alert" : ""}>
                    {row.outcome === "closed_elsewhere" ? t("call.outcome.closed_elsewhere") : t(`confirm.outcome.${row.outcome ?? "no_answer"}`)}
                  </TD>
                  <TD className="text-caption text-ink-600">
                    {row.outcome === "closed_elsewhere" ? "—" : row.source === "customer_reply" ? t("confirm.byCustomer") : (row.confirmedByName ?? t("confirm.byTeam"))}
                  </TD>
                  <TD className="whitespace-nowrap">{row.resolvedAt ? t("orders.placedAt", formatDayAndTime(row.resolvedAt)) : "—"}</TD>
                </TR>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {answered.data ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-caption text-ink-600">{t("call.total", { n: formatNumber(answered.data.total) })}</span>
          <Pagination page={page} totalPages={Math.max(1, Math.ceil(answered.data.total / PAGE_SIZE))} onPageChange={onPage} />
        </div>
      ) : null}
    </>
  );
}
