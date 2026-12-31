import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";

import {
  getHealthRun,
  listHealthRuns,
  type HealthProvider,
  type HealthRun,
  type RunListFilter,
} from "../../../lib/api/integration-health";
import { formatDate, formatNumber } from "../../../lib/format";
import { useT } from "../../../lib/i18n";
import {
  Button,
  Drawer,
  EmptyState,
  ErrorState,
  Input,
  Select,
  Skeleton,
  Table,
  Tag,
  TD,
  TH,
  THead,
  TR,
} from "../../../components/ui";
import { formatDuration, labelOr, RUN_TONE, stepList, When } from "./bits";

const STATUSES: HealthRun["status"][] = ["running", "success", "partial", "failed", "interrupted"];
const TRIGGERS: HealthRun["trigger"][] = ["scheduled", "manual", "change", "startup"];

export interface HistoryFilter {
  status: "" | HealthRun["status"] | "problems";
  trigger: "" | HealthRun["trigger"];
  from: string;
  to: string;
}

export const EMPTY_FILTER: HistoryFilter = { status: "", trigger: "", from: "", to: "" };

function toQuery(f: HistoryFilter, provider: HealthProvider | undefined): RunListFilter {
  const status: HealthRun["status"][] | undefined =
    f.status === "problems" ? ["partial", "failed", "interrupted"] : f.status ? [f.status] : undefined;
  return {
    status,
    trigger: f.trigger ? [f.trigger] : undefined,
    from: f.from || undefined,
    to: f.to || undefined,
    provider,
    limit: 25,
  };
}

/**
 * Sync runs, newest first. Filters and paging happen on the server (keyset
 * cursor), so only one page is ever in the browser. Opening a row shows the
 * run's steps.
 */
export function RunHistory({
  provider,
  filter,
  onFilterChange,
  onOpenRun,
}: {
  provider?: HealthProvider;
  filter: HistoryFilter;
  onFilterChange: (f: HistoryFilter) => void;
  onOpenRun: (id: string) => void;
}) {
  const t = useT();
  // Cursors of the pages before the current one (a stack), so "newer" goes back.
  const [cursors, setCursors] = useState<string[]>([]);
  const cursor = cursors.at(-1);
  const query = toQuery(filter, provider);
  const runs = useQuery({
    queryKey: ["integration-health", "runs", query, cursor ?? null],
    queryFn: ({ signal }) => listHealthRuns({ ...query, cursor }, signal),
    placeholderData: keepPreviousData,
    staleTime: 15_000,
  });
  const change = (patch: Partial<HistoryFilter>) => {
    setCursors([]);
    onFilterChange({ ...filter, ...patch });
  };
  const filtered = filter.status !== "" || filter.trigger !== "" || filter.from !== "" || filter.to !== "";
  const badRange = filter.from !== "" && filter.to !== "" && filter.from > filter.to;

  return (
    <div className="flex flex-col">
      <div className="grid grid-cols-2 items-end gap-3 px-5 pb-4 md:grid-cols-[repeat(4,minmax(0,1fr))_auto]">
        <Select
          label={t("hc.runs.filter.status")}
          value={filter.status}
          onChange={(e) => change({ status: e.target.value as HistoryFilter["status"] })}
          options={[
            { value: "", label: t("hc.runs.filter.allStatuses") },
            { value: "problems", label: t("hc.runs.filter.problems") },
            ...STATUSES.map((s) => ({ value: s, label: t(`hc.runs.status.${s}`) })),
          ]}
        />
        <Select
          label={t("hc.runs.filter.trigger")}
          value={filter.trigger}
          onChange={(e) => change({ trigger: e.target.value as HistoryFilter["trigger"] })}
          options={[{ value: "", label: t("hc.runs.filter.allTriggers") }, ...TRIGGERS.map((s) => ({ value: s, label: t(`hc.runs.trigger.${s}`) }))]}
        />
        <Input type="date" label={t("hc.runs.filter.from")} value={filter.from} max={filter.to || undefined} onChange={(e) => change({ from: e.target.value })} />
        <Input type="date" label={t("hc.runs.filter.to")} value={filter.to} min={filter.from || undefined} onChange={(e) => change({ to: e.target.value })} />
        {filtered ? (
          <Button variant="secondary" size="sm" onClick={() => change(EMPTY_FILTER)}>
            {t("hc.runs.filter.clear")}
          </Button>
        ) : null}
      </div>

      {badRange ? (
        <p className="px-5 pb-4 text-body2 text-alert-dark">{t("hc.runs.badRange")}</p>
      ) : runs.isLoading ? (
        <div className="flex flex-col gap-2 px-5 pb-5">
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="h-10" />
          ))}
        </div>
      ) : runs.isError ? (
        <ErrorState error={runs.error} onRetry={() => void runs.refetch()} className="mx-5 mb-5" />
      ) : (runs.data?.items.length ?? 0) === 0 ? (
        <EmptyState
          title={filtered ? t("hc.runs.emptyFiltered") : t("hc.runs.empty")}
          description={filtered ? t("hc.runs.emptyFilteredHint") : t("hc.runs.emptyHint")}
          className="mx-5 mb-5"
        />
      ) : (
        <>
          <div className={runs.isFetching ? "opacity-70 transition-opacity" : "transition-opacity"}>
            <Table ariaLabel={t("hc.runs.title")}>
              <THead>
                <tr>
                  <TH>{t("hc.runs.col.started")}</TH>
                  <TH>{t("hc.runs.col.result")}</TH>
                  <TH numeric>{t("hc.runs.col.duration")}</TH>
                  <TH>{t("hc.runs.col.trigger")}</TH>
                  <TH>{t("hc.runs.col.failed")}</TH>
                  <TH>{t("hc.runs.col.id")}</TH>
                </tr>
              </THead>
              <tbody>
                {runs.data!.items.map((r) => (
                  <TR key={r.id}>
                    <TD>
                      <button
                        type="button"
                        onClick={() => onOpenRun(r.id)}
                        className="flex flex-col items-start text-start font-semibold text-ink-900 underline-offset-2 hover:underline"
                      >
                        <span className="whitespace-nowrap">{formatDate(r.startedAt)}</span>
                        <span className="text-caption font-normal text-ink-500">
                          <When at={r.startedAt} />
                        </span>
                      </button>
                    </TD>
                    <TD>
                      <Tag tone={RUN_TONE[r.status]}>{t(`hc.runs.status.${r.status}`)}</Tag>
                      {r.status === "running" && r.lockHeld === false ? (
                        <span className="block pt-1 text-caption text-ink-500">{t("hc.runs.closing")}</span>
                      ) : null}
                    </TD>
                    <TD numeric>{r.durationMs === null ? "—" : formatDuration(r.durationMs, t)}</TD>
                    <TD>
                      <span className="block">{t(`hc.runs.trigger.${r.trigger}`)}</span>
                      <span className="text-caption text-ink-500">{t(`hc.runs.kind.${r.kind}`)}</span>
                    </TD>
                    <TD className="max-w-[16rem]">
                      {r.failedSteps.length > 0 ? <span className="text-alert-dark" title={stepList(t, r.failedSteps)}>{stepList(t, r.failedSteps, 2)}</span> : <span className="text-ink-500">—</span>}
                    </TD>
                    <TD>
                      <code className="text-caption text-ink-500" dir="ltr" title={r.id}>
                        {r.id.slice(0, 8)}
                      </code>
                    </TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          </div>
          <nav aria-label={t("hc.runs.paging")} className="flex items-center justify-between gap-3 px-5 py-4">
            <span className="text-caption text-ink-500">{t("hc.runs.page", { n: formatNumber(cursors.length + 1) })}</span>
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" disabled={cursors.length === 0} onClick={() => setCursors((c) => c.slice(0, -1))}>
                {t("hc.runs.newer")}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={!runs.data?.nextCursor}
                onClick={() => runs.data?.nextCursor && setCursors((c) => [...c, runs.data!.nextCursor!])}
              >
                {t("hc.runs.older")}
              </Button>
            </div>
          </nav>
        </>
      )}
    </div>
  );
}

/** One run with every step: result, time, what it reported, its error. */
export function RunDrawer({ id, onClose }: { id: string | null; onClose: () => void }) {
  const t = useT();
  const run = useQuery({
    queryKey: ["integration-health", "run", id],
    queryFn: ({ signal }) => getHealthRun(id!, signal),
    enabled: id !== null,
    refetchInterval: (q) => (q.state.data?.run.status === "running" ? 10_000 : false),
  });
  const r = run.data?.run;
  return (
    <Drawer open={id !== null} onClose={onClose} title={t("hc.run.title")}>
      {run.isLoading ? (
        <Skeleton className="h-48" />
      ) : run.isError ? (
        <ErrorState error={run.error} onRetry={() => void run.refetch()} />
      ) : r ? (
        <div className="flex flex-col gap-5">
          <div className="flex flex-wrap items-center gap-2">
            <Tag tone={RUN_TONE[r.status]}>{t(`hc.runs.status.${r.status}`)}</Tag>
            <Tag tone="neutral">{t(`hc.runs.trigger.${r.trigger}`)}</Tag>
            <Tag tone="neutral">{t(`hc.runs.kind.${r.kind}`)}</Tag>
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-body2">
            <div>
              <dt className="text-caption text-ink-500">{t("hc.runs.col.started")}</dt>
              <dd className="font-semibold text-ink-900">{formatDate(r.startedAt)}</dd>
            </div>
            <div>
              <dt className="text-caption text-ink-500">{t("hc.runs.col.finished")}</dt>
              <dd className="font-semibold text-ink-900">{r.finishedAt ? formatDate(r.finishedAt) : "—"}</dd>
            </div>
            <div>
              <dt className="text-caption text-ink-500">{t("hc.runs.col.duration")}</dt>
              <dd className="font-semibold text-ink-900">{formatDuration(r.durationMs, t)}</dd>
            </div>
            <div>
              <dt className="text-caption text-ink-500">{t("hc.runs.col.id")}</dt>
              <dd className="break-all font-mono text-caption text-ink-700" dir="ltr">
                {r.id}
              </dd>
            </div>
          </dl>
          {r.status === "running" ? (
            <p className="rounded-md bg-info-light/50 p-3 text-body2 text-ink-700">
              {r.lockHeld ? t("hc.run.runningNote") : t("hc.runs.closing")}
            </p>
          ) : null}
          {r.status === "interrupted" ? <p className="rounded-md bg-ink-100 p-3 text-body2 text-ink-700">{t("sync.interruptedNote")}</p> : null}
          {r.steps.length > 0 ? (
            <section>
              <h3 className="mb-2 text-body2 font-semibold text-ink-900">{t("hc.run.steps")}</h3>
              <ol className="flex flex-col gap-2">
                {r.steps.map((s) => (
                  <li key={s.name} className="rounded-md border border-ink-200 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-ink-900">{labelOr(t, `sync.step.${s.name}`, s.name)}</span>
                      <span className="flex items-center gap-2">
                        {s.status !== "skipped" ? <span className="text-caption text-ink-500">{formatDuration(s.durationMs, t)}</span> : null}
                        {s.partial ? <Tag tone="warning">{t("hc.step.partial")}</Tag> : null}
                        <Tag tone={s.status === "success" ? "success" : s.status === "failed" ? "alert" : "neutral"}>{t(`hc.step.${s.status}`)}</Tag>
                      </span>
                    </div>
                    {s.summary ? (
                      <p className="mt-1 text-caption text-ink-600" dir="ltr">
                        {s.summary}
                      </p>
                    ) : null}
                    {s.error ? (
                      <p className="mt-1 break-words font-mono text-caption text-alert-dark" dir="ltr">
                        {s.error}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ol>
              <p className="mt-2 text-caption text-ink-500">{t("hc.run.summaryNote")}</p>
            </section>
          ) : r.status !== "running" ? (
            <p className="text-body2 text-ink-600">{t("hc.run.noSteps")}</p>
          ) : null}
          {r.error && r.steps.length === 0 ? (
            <p className="break-words font-mono text-caption text-ink-600" dir="ltr">
              {r.error}
            </p>
          ) : null}
        </div>
      ) : null}
    </Drawer>
  );
}
