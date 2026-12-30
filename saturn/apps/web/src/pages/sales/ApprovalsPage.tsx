import { Link } from "react-router-dom";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { problemMessage } from "../../lib/api/problem-message";
import { decideApproval, listApprovals, type ApprovalRequest } from "../../lib/api/sales";
import { useSession } from "../../lib/auth/store";
import { useT } from "../../lib/i18n";
import { formatMoney, formatRelative } from "../../lib/format";
import { Button, Card, EmptyState, PageHeader, Skeleton, Tabs, Tag, useToast, ErrorState } from "../../components/ui";

/**
 * Approvals (Botopia comparison, human in the loop): actions that need a
 * second pair of eyes — a big discount on a quote today, refunds and
 * reorders next. Approve, or reject with a reason the requester will see.
 */
export function ApprovalsPage() {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const { session } = useSession();
  const may = (right: string) => session?.user.permissions?.includes(right) ?? false;
  const canDecide = (a: ApprovalRequest) => may(a.kind === "order.cancel" ? "orders:approve_cancel" : "approvals:decide");
  const [view, setView] = useState<"pending" | "decided">("pending");
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const list = useQuery({
    queryKey: ["approvals", view],
    queryFn: () => listApprovals(view === "pending" ? "pending" : undefined),
  });
  const decide = useMutation({
    mutationFn: (a: { id: string; decision: "approved" | "rejected" }) => decideApproval(a.id, a.decision, reasons[a.id]),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["approvals"] });
      void qc.invalidateQueries({ queryKey: ["quotes"] });
      if (r.cancellation && r.cancellation.status !== "done") showToast("warning", t(`cancel.saved.${r.cancellation.status}`));
      else showToast("success", t(`ap.done.${r.status}`));
    },
    onError: (e) => showToast("error", problemMessage(e, t("ap.error"))),
  });
  const rows = (list.data?.approvals ?? []).filter((a) => (view === "pending" ? a.status === "pending" : a.status !== "pending"));

  return (
    <div className="space-y-6">
      <PageHeader title={t("ap.title")} description={t("ap.description")} />
      <Tabs
        value={view}
        onChange={(v) => setView(v as "pending" | "decided")}
        items={[
          { id: "pending", label: t("ap.tab.pending") },
          { id: "decided", label: t("ap.tab.decided") },
        ]}
      />
      {list.isError && list.data === undefined ? (
<ErrorState error={list.error} onRetry={() => void list.refetch()} />
) : list.isLoading ? (
        <Skeleton className="h-40" />
      ) : rows.length === 0 ? (
        <EmptyState title={view === "pending" ? t("ap.empty") : t("ap.emptyDecided")} />
      ) : (
        <div className="space-y-3">
          {rows.map((a: ApprovalRequest) => (
            <Card key={a.id} className="flex flex-wrap items-start justify-between gap-3 p-4">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Tag tone="info">{t(`ap.kind.${a.kind}`)}</Tag>
                  {a.status !== "pending" ? (
                    <Tag tone={a.status === "approved" ? "success" : "alert"}>{t(`ap.status.${a.status}`)}</Tag>
                  ) : null}
                </div>
                <p className="mt-1 font-semibold text-ink-900">{a.summary}</p>
                <p className="text-caption text-ink-500">
                  {t("ap.by", { name: a.requestedByName ?? "—", when: formatRelative(a.createdAt) })}
                  {a.amountMinor !== null ? ` · ${formatMoney(a.amountMinor)}` : ""}
                </p>
                {a.kind === "order.cancel" && a.subjectId ? (
                  <p className="mt-1 text-caption text-ink-700">
                    {a.status === "pending" ? `${t("ap.cancelNote")} ` : ""}
                    <Link className="text-primary hover:underline" to={`/orders/${encodeURIComponent(a.subjectId)}`}>{t("ap.openOrder")}</Link>
                  </p>
                ) : null}
                {a.decisionReason ? <p className="mt-1 text-body2">“{a.decisionReason}” — {a.decidedByName}</p> : null}
              </div>
              {a.status === "pending" && canDecide(a) ? (
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    aria-label={t("ap.reason")}
                    placeholder={t("ap.reasonPlaceholder")}
                    value={reasons[a.id] ?? ""}
                    onChange={(e) => setReasons((s) => ({ ...s, [a.id]: e.target.value }))}
                    className="h-9 w-56 rounded border border-ink-300 bg-surface px-2 text-body2"
                  />
                  <Button size="sm" disabled={decide.isPending} onClick={() => decide.mutate({ id: a.id, decision: "approved" })}>
                    {t("ap.approve")}
                  </Button>
                  <Button size="sm" variant="outlined" disabled={decide.isPending || !(reasons[a.id] ?? "").trim()}
                    onClick={() => decide.mutate({ id: a.id, decision: "rejected" })}>
                    {t("ap.reject")}
                  </Button>
                </div>
              ) : null}
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
