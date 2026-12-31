import { Link } from "react-router-dom";

import type {
  DomainFreshness,
  HealthIssue,
  HealthOverviewResponse,
  ProviderOverview,
} from "../../../lib/api/integration-health";
import { formatDate, formatNumber } from "../../../lib/format";
import { useT } from "../../../lib/i18n";
import { Button, Card, CardHeader, EmptyState, StatCard, Table, Tag, TD, TH, THead, TR } from "../../../components/ui";
import {
  Count,
  Fact,
  FRESH_TONE,
  formatDuration,
  ProviderMark,
  RUN_TONE,
  SEVERITY_TONE,
  StateBadge,
  stepList,
  SYNC_TONE,
  When,
  STOPPED,
} from "./bits";

/** The six headline figures, each from real, scoped data. */
export function SummaryTiles({ data }: { data: HealthOverviewResponse }) {
  const t = useT();
  const s = data.summary;
  const oldest = s.oldestData;
  return (
    <section aria-label={t("hc.sum.label")} className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      <StatCard label={t("hc.sum.integrations")} value={formatNumber(s.integrations)} hint={t("hc.sum.integrationsHint")} accent="blue" />
      <StatCard label={t("hc.sum.connected")} value={`${formatNumber(s.connected)} / ${formatNumber(s.integrations)}`} hint={t("hc.sum.connectedHint")} accent="green" />
      <StatCard
        label={t("hc.sum.attention")}
        value={formatNumber(s.needingAttention)}
        tone={s.needingAttention > 0 ? "alert" : "neutral"}
        hint={s.needingAttention > 0 ? t("hc.sum.attentionHint") : t("hc.sum.attentionNone")}
        accent="violet"
      />
      <StatCard
        label={t("hc.sum.active")}
        value={formatNumber(s.activeRuns)}
        hint={data.sync.activeRun ? t("hc.sum.activeFor", { duration: formatDuration(data.sync.activeRun.elapsedMs, t) }) : t("hc.sum.activeNone")}
        accent="teal"
      />
      <StatCard
        label={t("hc.sum.failed")}
        value={s.failedItems === null ? t("hc.hidden") : formatNumber(s.failedItems)}
        tone={s.failedItems !== null && s.failedItems > 0 ? "alert" : "neutral"}
        hint={s.failedItems === null ? t("hc.hiddenHelp") : t("hc.sum.failedHint")}
        accent="rose"
      />
      <StatCard
        label={t("hc.sum.oldest")}
        value={oldest ? (oldest.ageMs === null ? t("hc.fresh.level.never") : formatDuration(oldest.ageMs, t)) : "—"}
        tone={oldest && (oldest.level === "stale" || oldest.level === "never") ? "alert" : oldest?.level === "late" ? "warning" : "neutral"}
        hint={oldest ? t("hc.sum.oldestHint", { area: t(`hc.domain.${oldest.domain}`), provider: t(`health.provider.${oldest.provider}`) }) : t("hc.sum.oldestNone")}
        accent="amber"
      />
    </section>
  );
}

/** One integration: connection and sync side by side (two separate facts), then what is waiting. */
export function ProviderCard({ p, compact = false }: { p: ProviderOverview; compact?: boolean }) {
  const t = useT();
  const set = p.connection.state !== "not-set-up";
  const freshest = p.freshness;
  return (
    <Card className="flex flex-col gap-4 p-5" data-testid={`provider-${p.provider}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <ProviderMark provider={p.provider} />
          <div className="min-w-0">
            <h3 className="text-body1 font-semibold text-ink-900">{t(`health.provider.${p.provider}`)}</h3>
            <p className="truncate text-caption text-ink-600" dir="ltr">
              {p.connection.identity ?? t(`hc.identity.${p.provider}`)}
            </p>
          </div>
        </div>
        <StateBadge state={p.state} />
      </div>

      {!set ? (
        <p className="text-body2 text-ink-600">{t(`hc.notSetUp.${p.provider}`)}</p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-md bg-ink-100/60 p-3">
              <p className="eyebrow mb-2">{t("hc.conn.title")}</p>
              <Tag tone={p.connection.state === "connected" ? "success" : p.connection.state === "error" ? "alert" : "neutral"}>
                {t(`hc.conn.${p.connection.state}`)}
              </Tag>
              <dl className="mt-2 grid gap-2">
                <Fact label={t("hc.conn.since")}>
                  <When at={p.connection.connectedSince} />
                </Fact>
                {p.connection.lastError ? (
                  <Fact label={t("health.fact.lastError")}>
                    <span className="font-normal text-alert-dark" title={p.connection.lastError}>
                      {p.connection.lastError}
                    </span>
                  </Fact>
                ) : null}
              </dl>
            </div>
            <div className="rounded-md bg-ink-100/60 p-3">
              <p className="eyebrow mb-2">{t("hc.sync.title")}</p>
              <Tag tone={SYNC_TONE[p.sync.state]}>
                {p.sync.state === "running"
                  ? t("hc.sync.runningFor", { duration: formatDuration(p.sync.activeElapsedMs, t) })
                  : t(`hc.sync.state.${p.sync.state}`)}
              </Tag>
              <dl className="mt-2 grid gap-2">
                <Fact label={t("hc.sync.lastResult")}>
                  <When at={p.sync.lastResultAt} empty={t("health.fact.never")} />
                </Fact>
                <Fact label={t("hc.sync.lastSuccess")}>
                  <When at={p.sync.lastSuccessAt} empty={t("hc.fresh.notInWindow")} />
                </Fact>
                {p.sync.failedSteps.length > 0 ? (
                  <Fact label={t("hc.sync.failedSteps")}>
                    <span className="font-normal text-alert-dark">{stepList(t, p.sync.failedSteps)}</span>
                  </Fact>
                ) : null}
                {p.sync.skippedSteps.length > 0 ? (
                  <Fact label={t("hc.sync.skippedSteps")} hint={t("hc.sync.skippedHelp")}>
                    <span className="font-normal">{stepList(t, p.sync.skippedSteps)}</span>
                  </Fact>
                ) : null}
              </dl>
            </div>
          </div>

          {!compact && p.provider === "bosta"
            ? freshest.map((d) => (
                <div key={d.domain} className="rounded-md bg-ink-100/60 p-3">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <p className="eyebrow">{t("hc.bostaBox")}</p>
                    <Tag tone={FRESH_TONE[d.level]}>{t(`hc.fresh.level.${d.level}`)}</Tag>
                  </div>
                  <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
                    <Fact
                      label={t("hc.bostaBox.success")}
                      hint={d.lastSuccessSource ? t(`hc.fresh.source.${d.lastSuccessSource}`) : undefined}
                    >
                      <When at={d.lastSuccessAt} empty={t("hc.fresh.notInWindow")} />
                    </Fact>
                    <Fact
                      label={t("hc.bostaBox.attempt")}
                      hint={d.lastAttemptError ?? t("hc.fresh.target", { duration: formatDuration(d.targetMs, t) })}
                    >
                      {d.lastAttemptAt ? (
                        <span className={d.lastAttemptStatus === "failed" ? "text-alert-dark" : undefined}>
                          {t(`hc.attempt.${d.lastAttemptStatus ?? "success"}`)} · <When at={d.lastAttemptAt} />
                        </span>
                      ) : (
                        "—"
                      )}
                    </Fact>
                    <Fact label={t("hc.bostaPass")} hint={t("hc.bostaPassHelp")}>
                      <When at={p.connection.lastCheckedAt} empty={t("health.fact.never")} />
                    </Fact>
                  </dl>
                </div>
              ))
            : null}

          {!compact ? (
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
              {(p.provider === "bosta" ? [] : freshest).map((d) => (
                <Fact key={d.domain} label={t(`hc.domain.${d.domain}`)}>
                  <Tag tone={FRESH_TONE[d.level]}>{d.ageMs === null ? t(`hc.fresh.level.${d.level}`) : formatDuration(d.ageMs, t)}</Tag>
                </Fact>
              ))}
              {p.provider === "shopify" ? (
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
              <Fact label={t("hc.history.title")}>
                {p.history.complete === null ? "—" : p.history.complete
                  ? t("hc.history.complete")
                  : t(p.history.status && STOPPED.includes(p.history.status) ? `hc.history.${p.history.status}` : "hc.history.reading")}
              </Fact>
            </dl>
          ) : null}
        </>
      )}
      {!compact ? (
        <div className="mt-auto flex justify-end">
          <Link
            to={`/integrations/health/${p.provider}`}
            className="text-body2 font-semibold text-primary underline-offset-2 hover:underline"
          >
            {t("hc.openDetails", { name: t(`health.provider.${p.provider}`) })}
          </Link>
        </div>
      ) : null}
    </Card>
  );
}

/** What the sync is doing now: the active run (by its lock), else the last result and the next one. */
export function SyncNow({
  data,
  canRun,
  onRun,
  running,
  onOpenRun,
}: {
  data: HealthOverviewResponse;
  canRun: boolean;
  onRun: () => void;
  running: boolean;
  onOpenRun: (id: string) => void;
}) {
  const t = useT();
  const { activeRun, lastCompletedRun, lastInterruption, nextScheduledAt, inProgress } = data.sync;
  const anyConnected = data.summary.connected > 0;
  return (
    <Card className="flex flex-col gap-3 p-5">
      <CardHeader
        title={t("hc.now.title")}
        hint={t("hc.now.hint")}
        actions={
          canRun && anyConnected ? (
            <Button size="sm" variant="secondary" onClick={onRun} disabled={running || inProgress}>
              {inProgress ? t("sync.running") : t("sync.now")}
            </Button>
          ) : undefined
        }
      />
      <div className="grid gap-3 md:grid-cols-3">
        <div className="rounded-md bg-ink-100/60 p-3">
          <p className="eyebrow mb-1.5">{t("hc.now.active")}</p>
          {activeRun ? (
            <button type="button" className="flex flex-col items-start gap-1 text-start" onClick={() => onOpenRun(activeRun.id)}>
              <span className="flex items-center gap-2 text-body2 font-semibold text-ink-900">
                <span aria-hidden="true" className="h-2 w-2 animate-pulse rounded-full bg-info" />
                {t("hc.sync.runningFor", { duration: formatDuration(activeRun.elapsedMs, t) })}
              </span>
              <span className="text-caption text-ink-600">
                {t(`hc.runs.trigger.${activeRun.trigger}`)} · {formatDate(activeRun.startedAt)}
              </span>
            </button>
          ) : inProgress ? (
            <p className="text-body2 font-semibold text-ink-900">{t("sync.running")}</p>
          ) : (
            <p className="text-body2 text-ink-600">{t("hc.now.none")}</p>
          )}
        </div>
        <div className="rounded-md bg-ink-100/60 p-3">
          <p className="eyebrow mb-1.5">{t("hc.now.last")}</p>
          {lastCompletedRun ? (
            <button type="button" className="flex flex-col items-start gap-1 text-start" onClick={() => onOpenRun(lastCompletedRun.id)}>
              <Tag tone={RUN_TONE[lastCompletedRun.status]}>{t(`hc.runs.status.${lastCompletedRun.status}`)}</Tag>
              <span className="text-caption text-ink-600">
                <When at={lastCompletedRun.finishedAt ?? lastCompletedRun.startedAt} /> · {formatDuration(lastCompletedRun.durationMs, t)} ·{" "}
                {t(`hc.runs.trigger.${lastCompletedRun.trigger}`)}
              </span>
              <span className="text-caption text-ink-500">{t("hc.now.lastAnyKind")}</span>
            </button>
          ) : (
            <p className="text-body2 text-ink-600">{t("health.run.none")}</p>
          )}
          {lastInterruption ? (
            <p className="mt-2 text-caption text-ink-600">
              {t("hc.now.interrupted")} <When at={lastInterruption.startedAt} />
            </p>
          ) : null}
        </div>
        <div className="rounded-md bg-ink-100/60 p-3">
          <p className="eyebrow mb-1.5">{t("hc.now.next")}</p>
          <p className="text-body2 font-semibold text-ink-900">
            {nextScheduledAt ? <When at={nextScheduledAt} /> : t("hc.now.noSchedule")}
          </p>
          {nextScheduledAt ? <p className="mt-1 text-caption text-ink-600">{t("sync.auto")}</p> : null}
        </div>
      </div>
    </Card>
  );
}

/** Freshness of every measured area: last success, last attempt, how old, against which target. */
export function FreshnessTable({ rows, windowDays, showProvider = true }: { rows: DomainFreshness[]; windowDays: number; showProvider?: boolean }) {
  const t = useT();
  if (rows.length === 0) return <EmptyState title={t("hc.fresh.empty")} description={t("hc.fresh.emptyHint")} />;
  return (
    <>
      <Table ariaLabel={t("hc.fresh.title")}>
        <THead>
          <tr>
            <TH>{t("hc.fresh.col.area")}</TH>
            <TH>{t("hc.fresh.col.status")}</TH>
            <TH numeric>{t("hc.fresh.col.age")}</TH>
            <TH>{t("hc.fresh.col.lastSuccess")}</TH>
            <TH>{t("hc.fresh.col.lastAttempt")}</TH>
            <TH>{t("hc.fresh.col.readUpTo")}</TH>
          </tr>
        </THead>
        <tbody>
          {rows.map((d) => (
            <TR key={`${d.provider}-${d.domain}`}>
              <TD>
                <span className="font-semibold text-ink-900">{t(`hc.domain.${d.domain}`)}</span>
                {showProvider ? <span className="block text-caption text-ink-500">{t(`health.provider.${d.provider}`)}</span> : null}
              </TD>
              <TD>
                <Tag tone={FRESH_TONE[d.level]}>{t(`hc.fresh.level.${d.level}`)}</Tag>
                <span className="block whitespace-nowrap pt-1 text-caption text-ink-500">{t("hc.fresh.target", { duration: formatDuration(d.targetMs, t) })}</span>
              </TD>
              <TD numeric>{d.ageMs === null ? "—" : formatDuration(d.ageMs, t)}</TD>
              <TD>
                <When at={d.lastSuccessAt} empty={t("hc.fresh.notInWindowDays", { days: formatNumber(windowDays) })} />
                {d.lastSuccessSource ? (
                  <span className="block text-caption text-ink-500">{t(`hc.fresh.source.${d.lastSuccessSource}`)}</span>
                ) : null}
              </TD>
              <TD>
                {d.lastAttemptAt ? (
                  <span className="flex flex-col gap-0.5">
                    <span className={d.lastAttemptStatus === "failed" ? "text-alert-dark" : undefined}>
                      {t(`hc.attempt.${d.lastAttemptStatus ?? "success"}`)} · <When at={d.lastAttemptAt} />
                    </span>
                    {d.failureStreak > 1 ? (
                      <span className="text-caption text-alert-dark">{t("hc.fresh.streak", { count: formatNumber(d.failureStreak) })}</span>
                    ) : null}
                    {d.lastAttemptError ? (
                      <span className="max-w-xs truncate text-caption text-ink-500" title={d.lastAttemptError}>
                        {d.lastAttemptError}
                      </span>
                    ) : null}
                  </span>
                ) : (
                  "—"
                )}
              </TD>
              <TD>
                <When at={d.sourceReadUpTo} />
              </TD>
            </TR>
          ))}
        </tbody>
      </Table>
      <p className="px-5 pb-4 pt-3 text-caption text-ink-500">{t("hc.fresh.note")}</p>
    </>
  );
}

/** Open problems, most severe first, each with the one thing to do about it. */
export function IssueList({
  issues,
  onAction,
  canWrite,
  canRun,
}: {
  issues: HealthIssue[];
  onAction: (issue: HealthIssue) => void;
  canWrite: boolean;
  canRun: boolean;
}) {
  const t = useT();
  if (issues.length === 0) {
    return <EmptyState title={t("hc.issues.empty")} description={t("hc.issues.emptyHint")} />;
  }
  const actionable = (i: HealthIssue) =>
    i.action === "open-run"
      ? i.runId !== null || i.steps.length > 0
      : i.action === "retry-edits" || i.action === "retry-webhooks"
        ? canWrite
        : i.action === "sync-now"
          ? canRun
          : i.action === "open-integrations";
  return (
    <ul className="divide-y divide-ink-200/80" aria-label={t("hc.issues.title")}>
      {issues.map((i) => (
        <li key={i.id} className="flex flex-wrap items-start gap-x-4 gap-y-2 px-5 py-4">
          <span
            aria-hidden="true"
            className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${i.severity === "critical" ? "bg-alert" : "bg-warning"}`}
          />
          <div className="min-w-[14rem] flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <Tag tone={SEVERITY_TONE[i.severity]}>{t(`hc.sev.${i.severity}`)}</Tag>
              <Tag tone="neutral">{t(`health.provider.${i.provider}`)}</Tag>
              <h3 className="text-body2 font-semibold text-ink-900">
                {t(`hc.issue.${i.category}`, {
                  count: i.count === null ? "" : formatNumber(i.count),
                  area: i.domain ? t(`hc.domain.${i.domain}`) : stepList(t, i.steps, 1),
                  steps: stepList(t, i.steps, 3),
                  business: i.currency?.business ?? "",
                  shop: i.currency?.shop ?? "",
                })}
              </h3>
            </div>
            <p className="mt-1 text-body2 text-ink-600">
              {t(`hc.issueHelp.${i.category}`, {
                business: i.currency?.business ?? "",
                shop: i.currency?.shop ?? "",
              })}
            </p>
            <p className="mt-1 flex flex-wrap gap-x-3 text-caption text-ink-500">
              {i.firstSeenAt ? (
                <span>
                  {t("hc.issue.since")} <When at={i.firstSeenAt} />
                </span>
              ) : null}
              {i.lastSeenAt ? (
                <span>
                  {t("hc.issue.last")} <When at={i.lastSeenAt} />
                </span>
              ) : null}
            </p>
            {i.error ? (
              <p className="mt-1 max-w-2xl truncate font-mono text-caption text-ink-600" title={i.error} dir="ltr">
                {i.error}
              </p>
            ) : null}
          </div>
          {actionable(i) ? (
            <Button size="sm" variant="secondary" onClick={() => onAction(i)}>
              {t(`hc.action.${i.action}`)}
            </Button>
          ) : (
            <span className="max-w-[16rem] text-caption text-ink-500">{t(`hc.actionNote.${i.action}`)}</span>
          )}
        </li>
      ))}
    </ul>
  );
}
