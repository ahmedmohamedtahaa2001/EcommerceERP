import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";

import { listHandovers, openHandover, type HandoverSummary } from "../../lib/api/handovers";
import { problemMessage } from "../../lib/api/problem-message";
import { useSession } from "../../lib/auth/store";
import { formatDayAndTime, formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Button, Card, EmptyState, ErrorState, PageHeader, Skeleton, Table, Tag, TD, TH, THead, TR, useToast } from "../../components/ui";

export const HANDOVER_TONES = { open: "warning", closed: "success", void: "neutral" } as const satisfies Record<HandoverSummary["status"], string>;

/** Every pickup by a courier: what is being scanned now, and what was handed over, to whom. */
export function HandoversPage() {
  const t = useT();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const { session } = useSession();
  const canWrite = session?.user.permissions?.includes("shipments:write") ?? false;
  const list = useQuery({ queryKey: ["handovers"], queryFn: listHandovers });
  const open = useMutation({
    mutationFn: openHandover,
    onSuccess: (sheet) => navigate(`/warehouse/handovers/${sheet.id}`),
    onError: (e) => showToast("error", problemMessage(e, t("handover.error"))),
  });
  const rows = list.data?.handovers ?? [];
  return (
    <div className="space-y-6">
      <PageHeader title={t("handover.title")} description={t("handover.description")}
        actions={canWrite ? <Button loading={open.isPending} onClick={() => open.mutate()}>{t("handover.new")}</Button> : null} />
      <Card className="p-0">
        {list.isError && list.data === undefined ? <ErrorState error={list.error} onRetry={() => void list.refetch()} />
          : list.isLoading ? <Skeleton className="m-4 h-40" />
          : rows.length === 0 ? <EmptyState title={t("handover.empty")} description={t("handover.emptyHint")} /> : (
            <Table ariaLabel={t("handover.title")}>
              <THead><TR>
                <TH>{t("handover.col.when")}</TH><TH>{t("handover.col.courier")}</TH><TH>{t("handover.col.status")}</TH>
                <TH>{t("handover.col.parcels")}</TH><TH>{t("handover.col.waiting")}</TH><TH>{t("handover.col.receiver")}</TH><TH>{t("handover.col.by")}</TH>
              </TR></THead>
              <tbody>
                {rows.map((h) => (
                  <TR key={h.id}>
                    <TD><Link className="text-primary hover:underline" to={`/warehouse/handovers/${h.id}`}>{t("orders.placedAt", formatDayAndTime(h.closedAt ?? h.openedAt))}</Link></TD>
                    <TD>{h.carrier ?? "—"}</TD>
                    <TD><Tag tone={HANDOVER_TONES[h.status]}>{t(`handover.status.${h.status}`)}</Tag></TD>
                    <TD>{formatNumber(h.parcels)}</TD>
                    <TD className={h.notScannedByCourier > 0 ? "text-warning" : ""}>{h.status === "closed" ? formatNumber(h.notScannedByCourier) : "—"}</TD>
                    <TD>{h.receiverName ?? "—"}</TD>
                    <TD>{h.closedBy ?? h.openedBy ?? "—"}</TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          )}
      </Card>
    </div>
  );
}
