import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";

import { formatDate } from "../../../lib/format";
import { useT } from "../../../lib/i18n";
import { Button, Card, CardHeader, EmptyState, ErrorState, PageHeader, Skeleton } from "../../../components/ui";
import { Count, Fact, formatDuration, ProviderMark, StateBadge, STOPPED, When } from "./bits";
import { CheckedLine, useHealthOverview, useHealthPermissions, useIssueAction } from "./IntegrationHealthPage";
import { FreshnessTable, IssueList, ProviderCard } from "./overview-parts";
import { ItemsPanel } from "./ItemsPanel";
import { RecoveryPanels } from "./Recovery";
import { EMPTY_FILTER, RunDrawer, RunHistory, type HistoryFilter } from "./RunHistory";

function scrollToAnchor(id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
}

/**
 * One integration in detail: identity and connection, what it is doing,
 * how fresh each of its areas is, its open issues, the runs it took part
 * in, and what can be retried.
 */
export function ProviderHealthPage() {
  const t = useT();
  const queryClient = useQueryClient();
  const { provider: raw } = useParams();
  const provider = raw === "shopify" || raw === "bosta" ? raw : null;
  const { canRead, canRun, canWrite } = useHealthPermissions();
  const overview = useHealthOverview(canRead && provider !== null);
  const [runId, setRunId] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryFilter>(EMPTY_FILTER);
  const issueAction = useIssueAction({
    openRun: setRunId,
    showProblems: () => {
      setHistory({ ...EMPTY_FILTER, status: "problems" });
      scrollToAnchor("history");
    },
    goToRecovery: scrollToAnchor,
  });

  const back = (
    <Link to="/integrations/health" className="hover:text-ink-900 hover:underline">
      {t("hc.detail.back")}
    </Link>
  );
  if (!provider || !canRead) {
    return (
      <div className="mx-auto flex w-full max-w-content flex-col gap-4">
        <PageHeader eyebrow={back} title={t("hc.title")} />
        <EmptyState title={provider ? t("hc.noAccess") : t("hc.detail.notFound")} description={provider ? t("hc.noAccessHint") : undefined} />
      </div>
    );
  }

  const data = overview.data;
  const p = data?.providers.find((x) => x.provider === provider);
  const issues = data?.issues.filter((i) => i.provider === provider) ?? [];
  const connected = p ? p.connection.state === "connected" || p.connection.state === "error" : false;

  return (
    <div className="mx-auto flex w-full max-w-content flex-col gap-5">
      <PageHeader
        eyebrow={back}
        title={
          <span className="flex items-center gap-3">
            <ProviderMark provider={provider} size="lg" />
            {t(`health.provider.${provider}`)}
          </span>
        }
        meta={
          p && data ? (
            <>
              <StateBadge state={p.state} />
              <span dir="ltr">{p.connection.identity ?? t(`hc.identity.${provider}`)}</span>
              <CheckedLine data={data} refreshFailed={overview.isRefetchError} onRetry={() => void overview.refetch()} />
            </>
          ) : undefined
        }
        actions={
          <>
            <Button variant="secondary" onClick={() => void queryClient.invalidateQueries({ queryKey: ["integration-health"] })} disabled={overview.isFetching}>
              {t("health.refresh")}
            </Button>
            {canRun && connected ? (
              <Button onClick={issueAction.syncNow} disabled={issueAction.syncing || data?.sync.inProgress}>
                {data?.sync.inProgress ? t("sync.running") : t("sync.now")}
              </Button>
            ) : null}
          </>
        }
      />

      {overview.isLoading ? (
        <Skeleton className="h-80" />
      ) : overview.isError && !data ? (
        <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />
      ) : p && data ? (
        <>
          <section aria-label={t("hc.detail.summary")} className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <ProviderCard p={p} compact />
            <Card className="flex flex-col gap-4 p-5">
              <CardHeader title={t("hc.detail.summary")} as="h2" />
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
                <Fact label={t("hc.detail.activity")}>
                  {p.sync.state === "running" ? t("hc.sync.runningFor", { duration: formatDuration(p.sync.activeElapsedMs, t) }) : t("hc.now.none")}
                </Fact>
                <Fact label={t("hc.now.next")}>{data.sync.nextScheduledAt ? <When at={data.sync.nextScheduledAt} /> : t("hc.now.noSchedule")}</Fact>
                <Fact label={t("hc.conn.checked")}>
                  <When at={p.connection.lastCheckedAt} empty={t("health.fact.never")} />
                </Fact>
                <Fact label={t("hc.history.title")}>
                  {p.history.complete === null
                    ? "—"
                    : p.history.complete
                      ? t("hc.history.complete")
                      : p.history.status && STOPPED.includes(p.history.status)
                      ? t(`hc.history.${p.history.status}`)
                      : p.history.readBackTo
                        ? t("hc.history.backTo", { date: formatDate(p.history.readBackTo, undefined, { year: "numeric", month: "short", day: "numeric" }) })
                        : t("hc.history.reading")}
                </Fact>
                {provider === "shopify" ? (
                  <>
                    <Fact label={t("health.fact.pendingEdits")}>
                      <Count value={p.pending.editsWaiting} />
                    </Fact>
                    <Fact label={t("health.fact.failedEdits")}>
                      <Count value={p.pending.editsFailed} />
                    </Fact>
                    <Fact label={t("health.fact.failedImports")}>
                      <Count value={p.pending.failedImports} />
                    </Fact>
                  </>
                ) : null}
                <Fact label={t("health.fact.waitingWebhooks")}>
                  <Count value={p.pending.webhooksWaiting} hidden />
                </Fact>
                <Fact label={t("health.fact.deadWebhooks")}>
                  <Count value={p.pending.webhooksDead} hidden />
                </Fact>
                <Fact label={t("health.fact.lastWebhook")}>
                  {p.pending.webhooksDead === null ? <Count value={null} hidden /> : <When at={p.pending.lastWebhookAt} empty={t("health.fact.never")} />}
                </Fact>
              </dl>
              {provider === "shopify" ? <p className="text-caption text-ink-500">{t("hc.detail.relinkNote")}</p> : null}
            </Card>
          </section>

          <Card className="py-5">
            <CardHeader className="px-5 pb-3" title={t("hc.detail.issues")} hint={t("hc.issues.hint")} />
            <IssueList issues={issues} onAction={issueAction.act} canWrite={canWrite} canRun={canRun} />
          </Card>

          {p.freshness.length > 0 ? (
            <Card className="pt-5">
              <CardHeader className="px-5 pb-3" title={t("hc.fresh.title")} hint={t("hc.fresh.hint")} />
              <FreshnessTable rows={p.freshness} windowDays={data.windowDays} showProvider={false} />
            </Card>
          ) : null}

          <Card id="history" className="pt-5">
            <CardHeader className="px-5 pb-3" title={t("hc.detail.history")} hint={t(`hc.detail.historyHint.${provider}`)} />
            <RunHistory provider={provider} filter={history} onFilterChange={setHistory} onOpenRun={setRunId} />
          </Card>

          {connected ? <ItemsPanel provider={provider} /> : null}
          {connected ? <RecoveryPanels canWrite={canWrite} canSeeWebhooks={data.visibility.webhooks} provider={provider} /> : null}
        </>
      ) : null}

      <RunDrawer id={runId} onClose={() => setRunId(null)} />
    </div>
  );
}
