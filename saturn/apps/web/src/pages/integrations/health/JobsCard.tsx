import { useQuery } from "@tanstack/react-query";

import { Card, CardHeader, ErrorState, Skeleton, Table, Tag, TD, TH, THead, TR } from "../../../components/ui";
import { getJobs, type JobState } from "../../../lib/api/integration-health";
import { formatNumber, formatRelative } from "../../../lib/format";
import { useT } from "../../../lib/i18n";

const TONE: Record<JobState, "success" | "info" | "warning" | "alert" | "neutral"> = { waiting: "success", running: "info", late: "warning", stuck: "alert", failing: "alert", off: "neutral" };
const BAD: JobState[] = ["stuck", "failing", "late"];

/** The work SATURN does by the clock, and whether it is being done. */
export function JobsCard() {
  const t = useT();
  const jobs = useQuery({ queryKey: ["integration-health", "jobs"], queryFn: getJobs, refetchInterval: 30_000 });
  const rows = [...(jobs.data?.jobs ?? [])].sort((a, b) => Number(BAD.includes(b.state)) - Number(BAD.includes(a.state)));
  return (
    <Card className="pt-5">
      <CardHeader className="px-5 pb-3" title={t("jb.title")} hint={t("jb.hint")} />
      {jobs.isError && !jobs.data ? <ErrorState error={jobs.error} onRetry={() => void jobs.refetch()} /> : !jobs.data ? <Skeleton className="m-5 h-48" /> : (
        <Table ariaLabel={t("jb.title")}>
          <THead><TR><TH>{t("jb.col.job")}</TH><TH>{t("jb.col.state")}</TH><TH>{t("jb.col.last")}</TH><TH>{t("jb.col.next")}</TH><TH>{t("jb.col.runs")}</TH></TR></THead>
          <tbody>
            {rows.map((j) => {
              const problem = j.runs.find((r) => r.status !== "running")?.problem;
              return (
                <TR key={j.key}>
                  <TD>{t(`jb.job.${j.key}`)}<span className="block text-caption text-ink-600">{j.everySeconds >= 3600 ? t("jb.everyHours", { n: formatNumber(Math.round(j.everySeconds / 3600)) }) : t("jb.every", { n: formatNumber(Math.round(j.everySeconds / 60)) })}</span></TD>
                  <TD>
                    <Tag tone={TONE[j.state]}>{t(`jb.state.${j.state}`)}</Tag>
                    {j.failures > 0 ? <span className="mt-1 block text-caption text-alert-dark">{t("jb.failures", { n: formatNumber(j.failures) })}{j.lastError ? ` · ${t(`jb.error.${j.lastError}`)}` : ""}</span> : null}
                    {problem ? <span className="mt-1 block text-caption text-warning-dark">{t("jb.yours")}</span> : null}
                  </TD>
                  <TD>{j.lastSuccessAt ? formatRelative(j.lastSuccessAt) : "—"}</TD>
                  <TD>{j.state === "off" ? "—" : formatRelative(j.nextDueAt)}</TD>
                  <TD>
                    <span className="flex items-center gap-1" role="img" aria-label={t("jb.runsLabel", { ok: formatNumber(j.runs.filter((r) => r.status === "completed").length), all: formatNumber(j.runs.length) })}>
                      {[...j.runs].reverse().map((r) => <span key={r.id} title={`${t(`jb.run.${r.status}`)} · ${formatRelative(r.startedAt)}`} className={`h-4 w-1.5 rounded-sm ${r.status === "completed" ? "bg-success" : r.status === "failed" ? "bg-alert" : "bg-info"}`} />)}
                    </span>
                  </TD>
                </TR>
              );
            })}
          </tbody>
        </Table>
      )}
    </Card>
  );
}
