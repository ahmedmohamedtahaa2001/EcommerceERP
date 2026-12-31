import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";

import { Button, Card, EmptyState, ErrorState, Select, Skeleton, Table, Tag, TD, TH, THead, TR } from "../../../components/ui";
import { listFlowRuns, listFlows, type FlowRun } from "../../../lib/api/flows";
import { formatDayAndTime, formatRelative } from "../../../lib/format";
import { useT } from "../../../lib/i18n";
import { saveCsv } from "./csv";

export const RUN_TONE = { pending: "info", running: "info", waiting: "warning", completed: "success", failed: "alert", cancelled: "neutral" } as const;
/** Reasons said in the reader's words; for others the provider's own words are shown. */
const KNOWN = ["no_channel", "no_phone", "no_answer", "cut_off", "refused", "temporary", "account", "not_shipped", "step_error", "step_gone", "order_gone", "order_cancelled", "stopped", "too_many", "too_late", "too_long", "not_delivered", "ship_unclear", "order_moved", "settled", "opted_out", "marketing_limit", "flow", "131026", "131047", "132001"];

export function RunReason({ code, detail }: { code: string | null; detail: string | null }) {
  const t = useT();
  if (!code) return null;
  return (
    <>
      {KNOWN.includes(code) ? <span className="block text-ink-800">{t(`fl.code.${code}`)}</span> : null}
      {detail ? <span className="block break-words" dir="auto">{detail}</span> : null}
    </>
  );
}

export function RunState({ run }: { run: Pick<FlowRun, "status" | "waitingFor" | "resumeAt"> }) {
  const t = useT();
  return (
    <>
      <Tag tone={RUN_TONE[run.status]}>{t(`fl.run.${run.status}`)}</Tag>
      {run.status === "waiting" && run.waitingFor ? (
        <span className="mt-1 block text-caption text-ink-600">{t(`fl.wait.${run.waitingFor}`)}{run.resumeAt ? ` · ${t("orders.placedAt", formatDayAndTime(run.resumeAt))}` : ""}</span>
      ) : null}
    </>
  );
}

/** What flows are doing now (`active`), or everything they did. */
export function RunsTab({ active = false, flowId: first }: { active?: boolean; flowId?: string | undefined }) {
  const t = useT();
  const [flowId, setFlowId] = useState(first ?? "");
  const [view, setView] = useState("");
  const flows = useQuery({ queryKey: ["flows"], queryFn: listFlows });
  const runs = useInfiniteQuery({
    queryKey: ["flow-runs", flowId, active ? "active" : view],
    queryFn: ({ pageParam }) => listFlowRuns({ flowId: flowId || undefined, view: active ? "active" : view || undefined, before: pageParam || undefined }),
    initialPageParam: "",
    getNextPageParam: (last) => last.next,
    refetchInterval: active ? 10_000 : 30_000,
  });
  const rows = runs.data?.pages.flatMap((p) => p.runs) ?? [];
  return (
    <Card className="p-0">
      <div className="flex flex-wrap items-end gap-3 p-4">
        <div className="min-w-48 flex-1 sm:max-w-xs">
          <Select label={t("fl.col.name")} value={flowId} onChange={(e) => setFlowId(e.target.value)} options={[{ value: "", label: t("fl.allFlows") }, ...(flows.data?.flows ?? []).map((f) => ({ value: f.id, label: f.name }))]} />
        </div>
        {active ? null : (
          <div className="w-44">
            <Select label={t("fl.col.result")} value={view} onChange={(e) => setView(e.target.value)} options={[{ value: "", label: t("fl.status.all") }, ...(["completed", "failed", "active", "cancelled"] as const).map((s) => ({ value: s, label: t(`fl.run.${s}`) }))]} />
          </div>
        )}
        <Button variant="outlined" className="ms-auto" disabled={rows.length === 0} onClick={() => saveCsv("flow-runs", [
          [t("fl.col.started"), t("fl.col.name"), t("fl.col.order"), t("fl.col.result"), t("fl.col.why"), t("fl.col.ended")],
          ...rows.map((r) => [r.startedAt, r.flowName, r.orderNumber, t(`fl.run.${r.status}`), r.errorCode && KNOWN.includes(r.errorCode) ? t(`fl.code.${r.errorCode}`) : r.errorDetail, r.finishedAt]),
        ])}>{t("fl.exportShown")}</Button>
      </div>
      <p className="px-4 pb-3 text-caption text-ink-600">{t(active ? "fl.running.hint" : "fl.log.hint")}</p>
      {runs.isError && !runs.data ? <ErrorState error={runs.error} onRetry={() => void runs.refetch()} /> : runs.isPending ? <Skeleton className="m-4 h-48" /> : rows.length === 0 ? (
        <EmptyState title={t(active ? "fl.running.none" : "fl.log.none")} />
      ) : (
        <Table ariaLabel={t(active ? "fl.tab.running" : "fl.tab.log")}>
          <THead><TR><TH>{t("fl.col.started")}</TH><TH>{t("fl.col.name")}</TH><TH>{t("fl.col.order")}</TH><TH>{t("fl.col.result")}</TH><TH>{t("fl.col.why")}</TH><TH /></TR></THead>
          <tbody>
            {rows.map((r) => (
              <TR key={r.id}>
                <TD>{formatRelative(r.startedAt)}</TD>
                <TD dir="auto">{r.flowName}</TD>
                <TD><Link className="font-mono text-primary hover:underline" to={`/orders/${r.orderId}`}>{r.orderNumber}</Link></TD>
                <TD><RunState run={r} /></TD>
                <TD className="max-w-md text-caption text-ink-600"><RunReason code={r.errorCode} detail={r.errorDetail} /></TD>
                <TD><Link className="text-primary hover:underline" to={`/automations/runs/${r.id}`}>{t("fl.open")}</Link></TD>
              </TR>
            ))}
          </tbody>
        </Table>
      )}
      {runs.hasNextPage ? <div className="p-4 text-center"><Button variant="outlined" loading={runs.isFetchingNextPage} onClick={() => void runs.fetchNextPage()}>{t("fl.more")}</Button></div> : null}
    </Card>
  );
}
