import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { getHealthOverview, type HealthIssue, type HealthOverviewResponse } from "../../../lib/api/integration-health";
import { runSync } from "../../../lib/api/sync";
import { problemMessage } from "../../../lib/api/problem-message";
import { useSession } from "../../../lib/auth/store";
import { useT } from "../../../lib/i18n";
import {
  Button,
  Card,
  CardHeader,
  EmptyState,
  ErrorState,
  PageHeader,
  Skeleton,
  StaleDataNotice,
  Tabs,
  useToast,
} from "../../../components/ui";
import { When } from "./bits";
import { FreshnessTable, IssueList, ProviderCard, SummaryTiles, SyncNow } from "./overview-parts";
import { JobsCard } from "./JobsCard";
import { ItemsPanel } from "./ItemsPanel";
import { RecoveryPanels } from "./Recovery";
import { EMPTY_FILTER, RunDrawer, RunHistory, type HistoryFilter } from "./RunHistory";
import { SyncTrends } from "./SyncTrends";

const TABS = ["overview", "activity", "issues", "freshness", "jobs"] as const;
type Tab = (typeof TABS)[number];

/** Who may do what on these screens (the API checks again). */
export function useHealthPermissions() {
  const { session } = useSession();
  const permissions = session?.user.permissions ?? [];
  return {
    canRead: permissions.includes("orders:read"),
    canSeeJobs: permissions.includes("settings:read"),
    canRun: permissions.includes("orders:write"),
    canWrite: permissions.includes("settings:write"),
  };
}

/** The overview, polled faster while a sync runs; refreshed by sync events too (useLiveUpdates). */
export function useHealthOverview(enabled: boolean) {
  return useQuery({
    queryKey: ["integration-health", "overview"],
    queryFn: ({ signal }) => getHealthOverview(signal),
    enabled,
    // Polling pauses while the tab is hidden (React Query default).
    refetchInterval: (q) => (q.state.data?.sync.inProgress ? 10_000 : 60_000),
  });
}

/** "Sync everything now" through the existing sync API (joins a running sync). */
export function useSyncNow() {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: runSync,
    onSuccess: (r) => {
      toast.showToast("success", r.started ? t("sync.started") : t("sync.alreadyRunning"));
      void queryClient.invalidateQueries({ queryKey: ["integration-health"] });
      void queryClient.invalidateQueries({ queryKey: ["sync-status"] });
    },
    onError: (error) => toast.showToast("error", problemMessage(error, t("sync.failed"))),
  });
}

/** Header line: when the figures were read, and a warning when a refresh failed (shown data is older). */
export function CheckedLine({ data, refreshFailed, onRetry }: { data: HealthOverviewResponse; refreshFailed: boolean; onRetry: () => void }) {
  const t = useT();
  return refreshFailed ? (
    <StaleDataNotice onRetry={onRetry} />
  ) : (
    <p className="text-caption text-ink-500">
      {t("hc.checked")} <When at={data.checkedAt} />
    </p>
  );
}

/** What an issue's button does. */
export function useIssueAction(options: { openRun: (id: string) => void; showProblems: () => void; goToRecovery: (anchor: string) => void }) {
  const navigate = useNavigate();
  const sync = useSyncNow();
  return {
    syncing: sync.isPending,
    act: (issue: HealthIssue) => {
      switch (issue.action) {
        case "open-run":
          if (issue.runId) options.openRun(issue.runId);
          else options.showProblems();
          return;
        case "retry-edits":
          options.goToRecovery("failed-edits");
          return;
        case "retry-webhooks":
          options.goToRecovery("dead-webhooks");
          return;
        case "sync-now":
          sync.mutate();
          return;
        case "open-integrations":
          navigate("/integrations");
          return;
        default:
          return;
      }
    },
    syncNow: () => sync.mutate(),
  };
}

function scrollToAnchor(id: string) {
  // After the tab's panel has rendered.
  window.setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
}

/**
 * Integration Health Center: are the integrations connected and working,
 * is a sync running, how fresh is the data, what failed and what to do.
 * Every figure comes from `/v1/integrations/health/*`; nothing is invented.
 */
export function IntegrationHealthPage() {
  const t = useT();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const tab: Tab = (TABS as readonly string[]).includes(params.get("tab") ?? "") ? (params.get("tab") as Tab) : "overview";
  const setTab = (next: string) =>
    setParams(
      (p) => {
        p.set("tab", next);
        return p;
      },
      { replace: true },
    );
  const { canRead, canRun, canWrite, canSeeJobs } = useHealthPermissions();
  const overview = useHealthOverview(canRead);
  const [runId, setRunId] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryFilter>(EMPTY_FILTER);
  const issueAction = useIssueAction({
    openRun: setRunId,
    showProblems: () => {
      setHistory({ ...EMPTY_FILTER, status: "problems" });
      setTab("activity");
    },
    goToRecovery: (anchor) => {
      setTab("issues");
      scrollToAnchor(anchor);
    },
  });
  const data = overview.data;
  const issueCount = data?.issues.length ?? 0;

  if (!canRead) {
    return (
      <div className="mx-auto flex w-full max-w-content flex-col gap-4">
        <PageHeader title={t("hc.title")} />
        <EmptyState title={t("hc.noAccess")} description={t("hc.noAccessHint")} />
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-content flex-col gap-5">
      <PageHeader
        eyebrow={
          <Link to="/integrations" className="hover:text-ink-900 hover:underline">
            {t("health.back")}
          </Link>
        }
        title={t("hc.title")}
        description={t("hc.description")}
        meta={data ? <CheckedLine data={data} refreshFailed={overview.isRefetchError} onRetry={() => void overview.refetch()} /> : undefined}
        actions={
          <Button variant="secondary" onClick={() => void queryClient.invalidateQueries({ queryKey: ["integration-health"] })} disabled={overview.isFetching}>
            {t("health.refresh")}
          </Button>
        }
      />

      {overview.isLoading ? (
        <div className="flex flex-col gap-4" aria-busy="true">
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-28" />
            ))}
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Skeleton className="h-80" />
            <Skeleton className="h-80" />
          </div>
        </div>
      ) : overview.isError && !data ? (
        <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />
      ) : data ? (
        <Tabs
          label={t("hc.tabs")}
          value={tab}
          onChange={setTab}
          items={TABS.filter((id) => id !== "jobs" || canSeeJobs).map((id) => ({
            id,
            label: id === "issues" && issueCount > 0 ? `${t(`hc.tab.${id}`)} (${issueCount})` : t(`hc.tab.${id}`),
          }))}
        >
          {tab === "overview" ? (
            <div className="flex flex-col gap-5">
              <SummaryTiles data={data} />
              <section aria-label={t("hc.cards")} className="grid gap-4 lg:grid-cols-2">
                {data.providers.map((p) => (
                  <ProviderCard key={p.provider} p={p} />
                ))}
              </section>
              <SyncNow data={data} canRun={canRun} onRun={issueAction.syncNow} running={issueAction.syncing} onOpenRun={setRunId} />
              <Card className="py-5">
                <CardHeader
                  className="px-5 pb-3"
                  title={t("hc.issues.title")}
                  hint={t("hc.issues.hint")}
                  actions={
                    issueCount > 3 ? (
                      <Button size="sm" variant="secondary" onClick={() => setTab("issues")}>
                        {t("hc.issues.all", { count: issueCount })}
                      </Button>
                    ) : undefined
                  }
                />
                <IssueList issues={data.issues.slice(0, 3)} onAction={issueAction.act} canWrite={canWrite} canRun={canRun} />
              </Card>
              <Card className="pt-5">
                <CardHeader className="px-5 pb-3" title={t("hc.fresh.title")} hint={t("hc.fresh.hint")} />
                <FreshnessTable rows={data.providers.flatMap((p) => p.freshness)} windowDays={data.windowDays} />
              </Card>
              <SyncTrends />
            </div>
          ) : tab === "activity" ? (
            <div className="flex flex-col gap-5">
              <SyncNow data={data} canRun={canRun} onRun={issueAction.syncNow} running={issueAction.syncing} onOpenRun={setRunId} />
              <Card className="pt-5">
                <CardHeader className="px-5 pb-3" title={t("hc.runs.title")} hint={t("hc.runs.hint")} />
                <RunHistory filter={history} onFilterChange={setHistory} onOpenRun={setRunId} />
              </Card>
              <SyncTrends />
            </div>
          ) : tab === "issues" ? (
            <div className="flex flex-col gap-5">
              <Card className="py-5">
                <CardHeader className="px-5 pb-3" title={t("hc.issues.title")} hint={t("hc.issues.hint")} />
                <IssueList issues={data.issues} onAction={issueAction.act} canWrite={canWrite} canRun={canRun} />
              </Card>
              <ItemsPanel />
              <RecoveryPanels canWrite={canWrite} canSeeWebhooks={data.visibility.webhooks} />
            </div>
          ) : tab === "jobs" && canSeeJobs ? (
            <JobsCard />
          ) : (
            <Card className="pt-5">
              <CardHeader className="px-5 pb-3" title={t("hc.fresh.title")} hint={t("hc.fresh.hint")} />
              <FreshnessTable rows={data.providers.flatMap((p) => p.freshness)} windowDays={data.windowDays} />
            </Card>
          )}
        </Tabs>
      ) : null}

      <RunDrawer id={runId} onClose={() => setRunId(null)} />
    </div>
  );
}
