import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";

import {
  approveRefund,
  rejectRefund,
  getReturnSummary,
  listRefunds,
  listReturns,
  NEXT_RETURN_STATUS,
  RETURN_STATUSES,
  transitionReturn,
} from "../../lib/api/returns";
import { problemMessage } from "../../lib/api/problem-message";
import { useCan } from "../../lib/auth/use-can";
import { useT } from "../../lib/i18n";
import { formatNumber } from "../../lib/format";
import { Button, Card, EmptyState, PageHeader, Select, Skeleton, Tabs, useToast, ErrorState } from "../../components/ui";

import { ClaimsPanel } from "./ClaimsPanel";
import { AskRefundDialog } from "./AskRefundDialog";
import { InspectReturnDialog } from "./InspectReturnDialog";

type Tab = "returns" | "refunds" | "claims" | "summary";

/**
 * Returns and refunds (MR-01). Staff advance a return through its state
 * flow and approve pending refunds. The four-eyes rule is enforced by the
 * server; a refund the same user requested is rejected there.
 */
export function ReturnsPage() {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>("returns");
  const canWrite = useCan("orders:write");
  const canStock = useCan("inventory:write");
  const [inspecting, setInspecting] = useState<{ id: string; orderNumber: string } | null>(null);
  const canRefund = useCan("refunds:approve");
  const [asking, setAsking] = useState<{ id: string; orderId: string; orderNumber: string } | null>(null);
  const [status, setStatus] = useState("");

  const returnsQuery = useQuery({
    queryKey: ["returns", status],
    queryFn: () => listReturns({ ...(status ? { status } : {}) }),
    enabled: tab === "returns",
  });
  const refundsQuery = useQuery({
    queryKey: ["refunds", status],
    queryFn: () => listRefunds({ ...(status ? { status } : {}) }),
    enabled: tab === "refunds",
  });

  const advance = useMutation({
    mutationFn: ({ id, next }: { id: string; next: string }) =>
      transitionReturn(id, next as (typeof RETURN_STATUSES)[number]),
    onSuccess: () => {
      toast.showToast("success", t("returns.advanced"));
      void queryClient.invalidateQueries({ queryKey: ["returns"] });
    },
    onError: (error) =>
      toast.showToast("error", problemMessage(error, t("returns.actionFailed"))),
  });

  const summaryQuery = useQuery({
    queryKey: ["returns-summary"],
    queryFn: getReturnSummary,
    enabled: tab === "summary",
  });

  const approve = useMutation({
    mutationFn: (id: string) => approveRefund(id),
    onSuccess: () => {
      toast.showToast("success", t("returns.refundApproved"));
      void queryClient.invalidateQueries({ queryKey: ["refunds"] });
    },
    onError: (error) =>
      toast.showToast("error", problemMessage(error, t("returns.actionFailed"))),
  });

  const reject = useMutation({
    mutationFn: (id: string) => rejectRefund(id),
    onSuccess: () => {
      toast.showToast("success", t("refund.rejected"));
      void queryClient.invalidateQueries({ queryKey: ["refunds"] });
    },
    onError: (error) =>
      toast.showToast("error", problemMessage(error, t("returns.actionFailed"))),
  });
  const refundState = (s: string) => (["pending_approval", "approved", "rejected"].includes(s) ? t(`refund.state.${s}`) : s);

  const statusOptions = [
    { value: "", label: t("returns.allStatuses") },
    ...RETURN_STATUSES.map((s) => ({ value: s, label: t(`returns.state.${s}`) })),
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("returns.title")}
        description={t("returns.description")}
      />
      <Tabs
        value={tab}
        onChange={(id) => setTab(id as Tab)}
        items={[
          { id: "returns", label: t("returns.tabReturns") },
          { id: "refunds", label: t("returns.tabRefunds") },
          { id: "claims", label: t("claims.title") },
          { id: "summary", label: t("returns.tabSummary") },
        ]}
      />
      {tab === "returns" ? (
        <Select
          label={t("returns.status")}
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          options={statusOptions}
        />
      ) : null}

      {tab === "summary" ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {(summaryQuery.data?.byCause ?? []).length > 0 ? (
            <Card className="overflow-x-auto p-0 lg:col-span-2">
              <h2 className="p-4 font-semibold">{t("inspect.byCause")}</h2>
              <table className="w-full text-start text-body2">
                <tbody>
                  {(summaryQuery.data?.byCause ?? []).map((row) => (
                    <tr key={row.cause ?? "none"} className="border-t border-ink-100">
                      <td className="p-3">{t(row.cause ? `inspect.cause.${row.cause}` : "inspect.causeOld")}</td>
                      <td className="p-3">{formatNumber(row.units)} {t("returns.units")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          ) : null}
          <Card className="overflow-x-auto p-0">
            <h2 className="p-4 font-semibold">{t("returns.summaryByReason")}</h2>
            {(summaryQuery.data?.byReason ?? []).length === 0 ? (
              <EmptyState title={t("returns.summaryEmpty")} />
            ) : (
              <table className="w-full text-start text-body2">
                <tbody>
                  {(summaryQuery.data?.byReason ?? []).map((row) => (
                    <tr key={row.reasonCode} className="border-t border-ink-100">
                      <td className="p-3">{t(`returns.reason.${row.reasonCode}`)}</td>
                      <td className="p-3">{formatNumber(row.returns)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
          <Card className="overflow-x-auto p-0">
            <h2 className="p-4 font-semibold">{t("returns.summaryBySku")}</h2>
            {(summaryQuery.data?.bySku ?? []).length === 0 ? (
              <EmptyState title={t("returns.summaryEmpty")} />
            ) : (
              <table className="w-full text-start text-body2">
                <tbody>
                  {(summaryQuery.data?.bySku ?? []).map((row) => (
                    <tr key={row.sku} className="border-t border-ink-100">
                      <td className="p-3 font-mono">{row.sku}</td>
                      <td className="p-3">{formatNumber(row.units)} {t("returns.units")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
        </div>
      ) : null}

      {tab === "claims" ? <ClaimsPanel /> : null}

      {tab === "returns" ? (
        <Card className="overflow-x-auto p-0">
          {returnsQuery.isError && returnsQuery.data === undefined ? (
<ErrorState error={returnsQuery.error} onRetry={() => void returnsQuery.refetch()} />
) : returnsQuery.isLoading ? (
            <Skeleton className="m-4 h-32" />
          ) : (returnsQuery.data?.returns ?? []).length === 0 ? (
            <EmptyState title={t("returns.emptyReturns")} />
          ) : (
            <table className="w-full text-start text-body2">
              <thead className="text-ink-600">
                <tr>
                  <th className="p-3 text-start">{t("returns.col.order")}</th>
                  <th className="p-3 text-start">{t("returns.col.reason")}</th>
                  <th className="p-3 text-start">{t("returns.col.status")}</th>
                  <th className="p-3 text-start">{t("returns.col.action")}</th>
                </tr>
              </thead>
              <tbody>
                {(returnsQuery.data?.returns ?? []).map((row) => {
                  const next = NEXT_RETURN_STATUS[row.status];
                  return (
                    <tr key={row.id} className="border-t border-ink-100">
                      <td className="p-3">
                        <Link className="text-primary hover:underline" to={`/orders/${row.orderId}`}>
                          {row.orderNumber ?? row.orderId.slice(0, 8)}
                        </Link>
                      </td>
                      <td className="p-3">{t(`returns.reason.${row.reasonCode}`)}</td>
                      <td className="p-3">{t(`returns.state.${row.status}`)}</td>
                      <td className="p-3">
                        {canStock && (row.status === "received" || row.status === "inspected") ? (
                          <Button size="sm" onClick={() => setInspecting({ id: row.id, orderNumber: row.orderNumber ?? row.orderId.slice(0, 8) })}>
                            {t("inspect.open")}
                          </Button>
                        ) : next && (canWrite || (canStock && next === "received")) ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            loading={advance.isPending}
                            onClick={() =>
                              advance.mutate({ id: row.id, next })
                            }
                          >
                            {t("returns.advanceTo", { status: t(`returns.state.${next}`) })}
                          </Button>
                        ) : null}
                        {canRefund && ["dispositioned", "closed"].includes(row.status) ? (
                          <Button size="sm" variant="outlined" className="ms-2" onClick={() => setAsking({ id: row.id, orderId: row.orderId, orderNumber: row.orderNumber ?? row.orderId.slice(0, 8) })}>{t("refund.ask")}</Button>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </Card>
      ) : tab === "refunds" ? (
        <Card className="overflow-x-auto p-0">
          {refundsQuery.isError && refundsQuery.data === undefined ? (
<ErrorState error={refundsQuery.error} onRetry={() => void refundsQuery.refetch()} />
) : refundsQuery.isLoading ? (
            <Skeleton className="m-4 h-32" />
          ) : (refundsQuery.data?.refunds ?? []).length === 0 ? (
            <EmptyState title={t("returns.emptyRefunds")} />
          ) : (
            <table className="w-full text-start text-body2">
              <thead className="text-ink-600">
                <tr>
                  <th className="p-3 text-start">{t("returns.col.order")}</th>
                  <th className="p-3 text-start">{t("returns.col.amount")}</th>
                  <th className="p-3 text-start">{t("returns.col.status")}</th>
                  <th className="p-3 text-start">{t("returns.col.action")}</th>
                </tr>
              </thead>
              <tbody>
                {(refundsQuery.data?.refunds ?? []).map((row) => (
                  <tr key={row.id} className="border-t border-ink-100">
                    <td className="p-3"><Link className="font-mono text-primary hover:underline" to={`/orders/${row.orderId}`}>{row.orderNumber ?? row.orderId.slice(0, 8)}</Link>{row.byAutomation ? <span className="block text-caption text-ink-600">{t("refund.byFlow")}</span> : null}</td>
                    <td className="p-3">
                      {formatNumber(row.amountMinor / 100)}
                    </td>
                    <td className="p-3">{refundState(row.status)}</td>
                    <td className="p-3">
                      {row.status === "pending_approval" ? (
                        <span className="flex flex-wrap gap-2">
                          <Button
                            size="sm"
                            loading={approve.isPending}
                            disabled={reject.isPending}
                            onClick={() => approve.mutate(row.id)}
                          >
                            {t("returns.approve")}
                          </Button>
                          <Button size="sm" variant="danger-outlined" loading={reject.isPending} disabled={approve.isPending} onClick={() => reject.mutate(row.id)}>{t("refund.reject")}</Button>
                        </span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      ) : null}
      {asking ? <AskRefundDialog {...asking} onClose={() => setAsking(null)} /> : null}
      {inspecting ? (
        <InspectReturnDialog returnId={inspecting.id} orderNumber={inspecting.orderNumber} onClose={() => setInspecting(null)} />
      ) : null}
    </div>
  );
}
