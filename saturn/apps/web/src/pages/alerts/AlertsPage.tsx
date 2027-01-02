import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { acknowledgeAlert, listAlerts, type TeamAlert } from "../../lib/api/alerts";
import { problemMessage } from "../../lib/api/problem-message";
import { useSession } from "../../lib/auth/store";
import { useT } from "../../lib/i18n";
import { formatNumber, formatRelative } from "../../lib/format";
import { AlertChecksCard } from "./AlertChecksCard";
import { Button, Card, EmptyState, PageHeader, Skeleton, Table, Tabs, TD, TH, THead, TR, useToast, ErrorState } from "../../components/ui";

const SEVERITY_STYLE: Record<string, string> = {
  critical: "bg-alert-light text-alert",
  warning: "bg-warning-light text-ink-800",
  info: "bg-info-light text-info",
};

/** Where each alert SATURN raises itself is dealt with. */
const WHERE: Record<string, string> = {
  STORE_NOT_SYNCED: "/integrations/health",
  EDITS_NOT_SENT: "/integrations/health",
  OVERSOLD: "/inventory/availability",
  WHATSAPP_DOWN: "/connections",
  ORDERS_HELD: "/orders/held",
  PROBLEMS_LATE: "/exceptions",
  TICKETS_LATE: "/support",
  MESSAGES_FAILED: "/automations",
  FLOWS_FAILING: "/automations/runs?view=attention",
  PARCELS_UNSCANNED: "/warehouse/handovers",
  LOW_STOCK: "/inventory/availability",
};

/**
 * Team alerts: raised by the timed checks (AlertChecksCard) and by automations (the
 * n8n Shopify workflow posts new orders, low stock, payment and import
 * problems here). Open alerts stay until someone acknowledges them, or until
 * a timed check finds the problem gone.
 */
export function AlertsPage() {
  const t = useT();
  const { session } = useSession();
  const canWrite = session?.user.permissions?.includes("orders:write") ?? false;
  const [view, setView] = useState<"open" | "all">("open");
  const qc = useQueryClient();
  const { showToast } = useToast();

  const list = useQuery({
    queryKey: ["alerts", view],
    queryFn: () => listAlerts(view),
    refetchInterval: 30_000,
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["alerts"] });

  const ack = useMutation({
    mutationFn: (ids: string[]) => Promise.all(ids.map((id) => acknowledgeAlert(id))),
    onSuccess: () => {
      refresh();
      showToast("success", t("alerts.done"));
    },
    onError: (e) => showToast("error", problemMessage(e, t("alerts.error"))),
  });

  const rows = list.data?.alerts ?? [];
  const open = rows.filter((a) => a.acknowledgedAt === null && a.resolvedAt === null);
  // SATURN's own alerts carry their numbers, so they read in the screen's language.
  const message = (a: TeamAlert) =>
    a.source === "saturn" && a.params && WHERE[a.kind]
      ? t(`alerts.text.${a.kind}`, { n: formatNumber(a.params.n ?? 0), hours: formatNumber(a.params.hours ?? 0) })
      : a.message;
  const kindLabel = (kind: string) => {
    const key = `alerts.kind.${kind}`;
    const label = t(key);
    return label === key ? kind : label;
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("alerts.title")}
        description={t("alerts.description")}
        actions={
          canWrite && open.length > 0 ? (
            <Button
              variant="secondary"
              disabled={ack.isPending}
              onClick={() => ack.mutate(open.map((a) => a.id))}
            >
              {t("alerts.acknowledgeAll")}
            </Button>
          ) : null
        }
      />

      <Tabs
        value={view}
        onChange={(v) => setView(v as "open" | "all")}
        items={[
          { id: "open", label: t("alerts.tab.open") },
          { id: "all", label: t("alerts.tab.all") },
        ]}
      />

      <Card className="p-0">
        {list.isError && list.data === undefined ? (
<ErrorState error={list.error} onRetry={() => void list.refetch()} />
) : list.isLoading ? (
          <Skeleton className="m-4 h-40" />
        ) : rows.length === 0 ? (
          <EmptyState
            title={view === "open" ? t("alerts.empty.open") : t("alerts.empty.all")}
            description={view === "open" ? t("alerts.empty.openHint") : undefined}
          />
        ) : (
          <Table ariaLabel={t("alerts.title")}>
            <THead>
              <TR>
                <TH>{t("alerts.col.severity")}</TH>
                <TH>{t("alerts.col.kind")}</TH>
                <TH>{t("alerts.col.message")}</TH>
                <TH>{t("alerts.col.when")}</TH>
                <TH>{t("alerts.col.source")}</TH>
                {canWrite ? <TH>{t("alerts.col.actions")}</TH> : null}
              </TR>
            </THead>
            <tbody>
              {rows.map((a: TeamAlert) => (
                <TR key={a.id}>
                  <TD>
                    <span
                      className={`inline-flex rounded-pill px-2 py-0.5 text-caption font-semibold ${SEVERITY_STYLE[a.severity] ?? SEVERITY_STYLE.info}`}
                    >
                      {t(`alerts.severity.${a.severity}`)}
                    </span>
                  </TD>
                  <TD className="font-semibold">{kindLabel(a.kind)}</TD>
                  <TD className="max-w-xl whitespace-pre-wrap">
                    {message(a)}
                    {WHERE[a.kind] && !a.resolvedAt ? <Link to={WHERE[a.kind]!} className="block w-fit text-primary hover:underline">{t("alerts.open")}</Link> : null}
                  </TD>
                  <TD title={a.triggeredAt}>{formatRelative(a.triggeredAt)}</TD>
                  <TD>{a.source === "saturn" ? "SATURN" : a.source}</TD>
                  {canWrite ? (
                    <TD>
                      {a.resolvedAt ? (
                        <span className="text-caption text-success">{t("alerts.solved")}</span>
                      ) : a.acknowledgedAt ? (
                        <span className="text-caption text-ink-600">{t("alerts.acknowledged")}</span>
                      ) : (
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={ack.isPending}
                          onClick={() => ack.mutate([a.id])}
                        >
                          {t("alerts.acknowledge")}
                        </Button>
                      )}
                    </TD>
                  ) : null}
                </TR>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      <AlertChecksCard />
    </div>
  );
}
