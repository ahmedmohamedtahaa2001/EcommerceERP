import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";

import { Button, Card, EmptyState, ErrorState, PageHeader, ProgressBar, Skeleton, useToast } from "../../components/ui";
import { problemMessage } from "../../lib/api/problem-message";
import { DEPARTMENTS, listFloorJobs, startRun, type FloorJob } from "../../lib/api/manufacturing";
import { formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { RecordRunModal, SettleModal } from "./JobDialogs";
import { JobStatusTag, PriorityTag, useCan } from "./shared";

/**
 * Shop floor: the jobs a department can work on now, most urgent first, as
 * big touch targets for a tablet on the line. Start a run, then finish it
 * with good, rework, scrap and held pieces; or record finished work in one go.
 */
export function ShopFloorPage() {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const canExecute = useCan("manufacturing:execute");
  const [params, setParams] = useSearchParams();
  const department = params.get("department") ?? "";
  const [recording, setRecording] = useState<{ job: FloorJob; runId: string | null } | null>(null);
  const [settling, setSettling] = useState<FloorJob | null>(null);
  const q = useQuery({
    queryKey: ["mfg-floor", department],
    queryFn: () => listFloorJobs(department || undefined),
    refetchInterval: 20_000,
  });
  const start = useMutation({
    mutationFn: (job: FloorJob) => startRun(job.id, null, crypto.randomUUID()),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["mfg-floor"] });
      showToast("success", t("mfg.floor.started"));
    },
    onError: (e) => showToast("error", problemMessage(e, t("mfg.error"))),
  });
  const jobs = q.data?.jobs ?? [];
  return (
    <div className="space-y-5">
      <PageHeader title={t("mfg.floor.title")} description={t("mfg.floor.description")} />
      <div className="flex flex-wrap gap-2" role="group" aria-label={t("mfg.department")}>
        {["", ...DEPARTMENTS].map((d) => (
          <Button
            key={d || "all"}
            variant={d === department ? "primary" : "outlined"}
            onClick={() => setParams(d ? { department: d } : {})}
          >
            {d ? t(`mfg.dept.${d}`) : t("mfg.floor.allDepartments")}
          </Button>
        ))}
      </div>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.isLoading ? (
        <Skeleton className="h-48" />
      ) : jobs.length === 0 ? (
        <EmptyState title={t("mfg.floor.empty")} description={t("mfg.floor.emptyHint")} />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {jobs.map((job) => (
            <Card key={job.id} className="space-y-3 p-5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <Link className="font-mono text-caption text-primary hover:underline" to={`/manufacturing/orders/${job.moId}`}>
                    {job.moNumber}
                  </Link>
                  <h2 className="text-heading6 font-semibold">{job.name}</h2>
                  <p className="text-body-sm text-ink-600">
                    {job.productName} · {t(`mfg.dept.${job.department}`)}
                    {job.executionType === "outsourced" ? ` · ${t("mfg.exec.outsourced")}` : ""}
                  </p>
                </div>
                <div className="flex flex-col items-end gap-1">
                  <JobStatusTag status={job.status} />
                  <PriorityTag priority={job.priority} />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2 text-center">
                <div>
                  <div className="text-heading5 font-semibold">{formatNumber(job.availableQty)}</div>
                  <div className="text-caption text-ink-600">{t("mfg.floor.toDo")}</div>
                </div>
                <div>
                  <div className="text-heading5 font-semibold text-success">{formatNumber(job.goodQty)}</div>
                  <div className="text-caption text-ink-600">{t("mfg.qty.good")}</div>
                </div>
                <div>
                  <div className="text-heading5 font-semibold">{formatNumber(job.reworkQty + job.scrapQty + job.holdQty)}</div>
                  <div className="text-caption text-ink-600">{t("mfg.floor.notGood")}</div>
                </div>
              </div>
              <ProgressBar
                value={job.receivedQty === 0 ? 0 : Math.round(((job.receivedQty - job.availableQty) / job.receivedQty) * 100)}
                label={t("mfg.floor.progress")}
              />
              {canExecute ? (
                <div className="flex flex-wrap gap-2">
                  {job.myOpenRunId ? (
                    <Button className="min-h-12 flex-1" onClick={() => setRecording({ job, runId: job.myOpenRunId })}>
                      {t("mfg.run.finish")}
                    </Button>
                  ) : (
                    <Button
                      className="min-h-12 flex-1"
                      disabled={job.availableQty === 0 || start.isPending}
                      onClick={() => start.mutate(job)}
                    >
                      {t("mfg.floor.start")}
                    </Button>
                  )}
                  <Button
                    className="min-h-12 flex-1"
                    variant="outlined"
                    disabled={job.availableQty === 0}
                    onClick={() => setRecording({ job, runId: null })}
                  >
                    {t("mfg.run.record")}
                  </Button>
                  {job.reworkQty + job.holdQty > 0 ? (
                    <Button className="min-h-12 w-full" variant="secondary" onClick={() => setSettling(job)}>
                      {t("mfg.floor.decide", { count: formatNumber(job.reworkQty + job.holdQty) })}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </Card>
          ))}
        </div>
      )}
      {settling ? <SettleModal job={settling} onClose={() => setSettling(null)} /> : null}
      {recording ? (
        <RecordRunModal job={recording.job} runId={recording.runId} onClose={() => setRecording(null)} />
      ) : null}
    </div>
  );
}
