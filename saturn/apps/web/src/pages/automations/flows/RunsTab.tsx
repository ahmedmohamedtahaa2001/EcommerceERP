import { FLOW_TRIGGERS } from "@saturn/contracts";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { Button, Card, Checkbox, EmptyState, ErrorState, Input, Select, Skeleton, StatCard, Table, Tag, TD, TH, THead, TR, useToast } from "../../../components/ui";
import { flowRunStats, handleFlowRuns, listFlowRuns, listFlows, type FlowRun } from "../../../lib/api/flows";
import { problemMessage } from "../../../lib/api/problem-message";
import { useCan } from "../../../lib/auth/use-can";
import { formatDate, formatDayAndTime, formatNumber, formatRelative } from "../../../lib/format";
import { useT } from "../../../lib/i18n";
import { saveCsv } from "./csv";
import { startText } from "./words";

export const RUN_TONE = { pending: "info", running: "info", waiting: "warning", completed: "success", failed: "alert", cancelled: "neutral" } as const;
/** Reasons said in the reader's words; for others the provider's own words are shown. */
const KNOWN = ["no_channel", "no_phone", "no_answer", "cut_off", "refused", "temporary", "account", "not_shipped", "step_error", "step_gone", "order_gone", "order_cancelled", "stopped", "too_many", "too_late", "too_old", "too_long", "not_delivered", "ship_unclear", "order_moved", "settled", "opted_out", "marketing_limit", "flow", "131026", "131047", "132001"];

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

/** Nobody knows whether it happened: a person answers that on the run's own page. */
export const UNCLEAR = ["no_answer", "cut_off", "ship_unclear"];
export const needsPerson = (r: Pick<FlowRun, "status" | "handledAt" | "errorCode">): boolean => r.status === "failed" && !r.handledAt && r.errorCode !== "settled";
const DAYS = 7;
/** The server takes so many in one go. */
const AT_ONCE = 50;

/** "1 min 30 s" is more than anyone needs: seconds, then minutes. */
function Figures() {
  const t = useT();
  const all = useCan("settings:write") ? "/automations" : "/automations/runs";
  const { data: s, error, refetch } = useQuery({ queryKey: ["flow-runs", "stats"], queryFn: () => flowRunStats(DAYS), refetchInterval: 60_000 });
  const wait = s?.startSeconds;
  if (error && !s) return <ErrorState error={error} onRetry={() => void refetch()} />;
  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
      <StatCard loading={!s} label={t("fl.fig.attention")} value={formatNumber(s?.attention ?? 0)} tone={s && s.attention > 0 ? "alert" : undefined} to={`${all}?tab=log&view=attention`} hint={t("fl.fig.attention.hint")} />
      <StatCard loading={!s} label={t("fl.fig.done", { days: formatNumber(DAYS) })} value={s?.completedPercent == null ? "—" : `${formatNumber(s.completedPercent)}%`}
        hint={t("fl.fig.done.hint", { done: formatNumber(s?.completed ?? 0), failed: formatNumber(s?.failed ?? 0) })} />
      <StatCard loading={!s} label={t("fl.stat.active")} value={formatNumber(s?.active ?? 0)} to={`${all}?tab=running`} tone={s && s.overdue > 0 ? "warning" : undefined}
        hint={s && s.overdue > 0 ? t("fl.fig.overdue", { n: formatNumber(s.overdue) }) : t("fl.fig.onTime")} />
      <StatCard loading={!s} label={t("fl.fig.start")} value={wait == null ? "—" : wait < 120 ? t("fl.fig.seconds", { n: formatNumber(wait) }) : t("fl.time.minutes", { n: formatNumber(Math.round(wait / 60)) })} hint={t("fl.fig.start.hint")} />
    </div>
  );
}

/** What flows are doing now (`active`), or everything they did. */
export function RunsTab({ active = false, flowId: first, view: firstView }: { active?: boolean; flowId?: string | undefined; view?: string | undefined }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const canAct = useCan("orders:write");
  const [flowId, setFlowId] = useState(first ?? "");
  const [view, setView] = useState(firstView ?? "");
  const [number, setNumber] = useState("");
  const [q, setQ] = useState("");
  const [trigger, setTrigger] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const timer = setTimeout(() => setQ(number.trim()), 300);
    return () => clearTimeout(timer);
  }, [number]);
  const filter = { flowId: flowId || undefined, view: active ? "active" : view || undefined, q: q || undefined, trigger: trigger || undefined, from: from || undefined, to: to || undefined };
  const filtered = Boolean(flowId || q || trigger || from || to || (!active && view));
  const key = JSON.stringify(filter);
  useEffect(() => setChosen(new Set()), [key]);
  const flows = useQuery({ queryKey: ["flows"], queryFn: listFlows });
  const runs = useInfiniteQuery({
    queryKey: ["flow-runs", "list", filter],
    queryFn: ({ pageParam }) => listFlowRuns({ ...filter, before: pageParam || undefined }),
    initialPageParam: "",
    getNextPageParam: (last) => last.next,
    refetchInterval: active ? 10_000 : 30_000,
  });
  const rows = runs.data?.pages.flatMap((p) => p.runs) ?? [];
  const mayChoose = (r: FlowRun) => canAct && needsPerson(r) && !UNCLEAR.includes(r.errorCode ?? "");
  const choosable = rows.filter(mayChoose);
  // Only what is on the screen now, for the reason that was read when it was chosen.
  const mark = (r: FlowRun) => `${r.id} ${r.errorCode} ${r.finishedAt}`;
  const picked = choosable.filter((r) => chosen.has(mark(r)));
  const handle = useMutation({
    mutationFn: () => handleFlowRuns(picked.map((r) => r.id)),
    onSuccess: ({ handled, left }) => { setChosen(new Set()); showToast(left > 0 ? "info" : "success", t(left > 0 ? "fl.done.handledSome" : "fl.done.handled", { n: formatNumber(handled), left: formatNumber(left) })); },
    onError: (e) => showToast("error", problemMessage(e, t("fl.error"))),
    onSettled: () => { void qc.invalidateQueries({ queryKey: ["flow-runs"] }); void qc.invalidateQueries({ queryKey: ["flows"] }); },
  });
  const pick = (id: string, on: boolean) => setChosen((old) => { const next = new Set(old); if (on) next.add(id); else next.delete(id); return next; });
  const columns = <><TH>{t("fl.col.started")}</TH><TH>{t("fl.col.name")}</TH><TH>{t("fl.col.trigger")}</TH><TH>{t("fl.col.order")}</TH><TH>{t("fl.col.result")}</TH><TH>{t("fl.col.why")}</TH><TH /></>;
  return (
    <div className="space-y-5">
    {active ? null : <Figures />}
    <Card className="p-0">
      <div className="grid grid-cols-2 items-end gap-3 p-4 sm:flex sm:flex-wrap">
        <div className="sm:w-40"><Input label={t("fl.preview.order")} value={number} onChange={(e) => setNumber(e.target.value)} inputMode="search" /></div>
        <div className="sm:min-w-48 sm:max-w-xs sm:flex-1">
          <Select label={t("fl.col.name")} value={flowId} onChange={(e) => setFlowId(e.target.value)} options={[{ value: "", label: t("fl.allFlows") }, ...(flows.data?.flows ?? []).map((f) => ({ value: f.id, label: f.name }))]} />
        </div>
        <div className="sm:w-52">
          <Select label={t("fl.col.trigger")} value={trigger} onChange={(e) => setTrigger(e.target.value)} options={[{ value: "", label: t("fl.status.all") }, ...FLOW_TRIGGERS.map((x) => ({ value: x, label: t(`fl.trigger.${x}`) }))]} />
        </div>
        {active ? null : (
          <>
          <div className="sm:w-44">
            <Select label={t("fl.col.result")} value={view} onChange={(e) => setView(e.target.value)} options={[{ value: "", label: t("fl.status.all") }, ...(["attention", "completed", "failed", "active", "cancelled"] as const).map((s) => ({ value: s, label: t(`fl.run.${s}`) }))]} />
          </div>
          <div className="sm:w-40"><Input label={t("fl.from")} type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} /></div>
          <div className="sm:w-40"><Input label={t("fl.until")} type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} /></div>
          </>
        )}
        {filtered ? <Button variant="ghost" onClick={() => { setFlowId(""); setView(""); setNumber(""); setQ(""); setTrigger(""); setFrom(""); setTo(""); }}>{t("fl.clear")}</Button> : null}
        <Button variant="outlined" className="col-span-2 sm:ms-auto" disabled={rows.length === 0} onClick={() => saveCsv("flow-runs", [
          [t("fl.col.started"), t("fl.col.name"), t("fl.col.trigger"), t("fl.col.order"), t("fl.col.result"), t("fl.col.why"), t("fl.col.ended")],
          ...rows.map((r) => [formatDate(r.startedAt), r.flowName, r.trigger ? startText(r.trigger, r.triggerIs, t) : null, r.orderNumber, t(`fl.run.${r.status}`), r.errorCode && KNOWN.includes(r.errorCode) ? t(`fl.code.${r.errorCode}`) : r.errorDetail, r.finishedAt ? formatDate(r.finishedAt) : null]),
        ])}>{t("fl.exportShown")}</Button>
      </div>
      <p className="px-4 pb-3 text-caption text-ink-600">{t(active ? "fl.running.hint" : "fl.log.hint")}</p>
      {choosable.length > 0 ? (
        <div className="flex flex-wrap items-center gap-3 border-t border-ink-200 px-4 py-3">
          <Checkbox label={t("fl.handled.all")} checked={picked.length > 0 && picked.length === Math.min(AT_ONCE, choosable.length)} onChange={(on) => setChosen(on ? new Set(choosable.slice(0, AT_ONCE).map(mark)) : new Set())} />
          <Button size="sm" variant="outlined" disabled={picked.length === 0} loading={handle.isPending} onClick={() => handle.mutate()}>{t("fl.handled.mark", { n: formatNumber(picked.length) })}</Button>
          <span className="text-caption text-ink-600">{picked.length >= AT_ONCE ? t("fl.handled.max", { n: formatNumber(AT_ONCE) }) : t("fl.handled.hint")}</span>
        </div>
      ) : null}
      {runs.isError && !runs.data ? <ErrorState error={runs.error} onRetry={() => void runs.refetch()} /> : runs.isPending ? <Skeleton className="m-4 h-48" /> : rows.length === 0 ? (
        <EmptyState title={t(filtered ? "fl.log.noMatch" : active ? "fl.running.none" : "fl.log.none")} />
      ) : (
        <Table ariaLabel={t(active ? "fl.tab.running" : "fl.tab.log")}>
          <THead><TR>{choosable.length > 0 ? <TH /> : null}{columns}</TR></THead>
          <tbody>
            {rows.map((r) => (
              <TR key={r.id}>
                {choosable.length > 0 ? <TD>{mayChoose(r) ? <input type="checkbox" className="h-4 w-4 accent-primary" aria-label={t("fl.handled.pick", { order: r.orderNumber })} checked={chosen.has(mark(r))} disabled={!chosen.has(mark(r)) && picked.length >= AT_ONCE} onChange={(e) => pick(mark(r), e.target.checked)} /> : null}</TD> : null}
                <TD>{formatRelative(r.startedAt)}</TD>
                <TD dir="auto">{r.flowName}</TD>
                <TD className="text-caption text-ink-700">{r.trigger ? startText(r.trigger, r.triggerIs, t) : "—"}</TD>
                <TD><Link className="font-mono text-primary hover:underline" to={`/orders/${r.orderId}`}>{r.orderNumber}</Link></TD>
                <TD><RunState run={r} />{r.handledAt ? <span className="mt-1 block text-caption text-ink-600">{t("fl.handled")}</span> : null}</TD>
                <TD className="max-w-md text-caption text-ink-600"><RunReason code={r.errorCode} detail={r.errorDetail} /></TD>
                <TD><Link className="text-primary hover:underline" to={`/automations/runs/${r.id}`}>{t("fl.open")}</Link></TD>
              </TR>
            ))}
          </tbody>
        </Table>
      )}
      {runs.hasNextPage ? <div className="p-4 text-center"><Button variant="outlined" loading={runs.isFetchingNextPage} onClick={() => void runs.fetchNextPage()}>{t("fl.more")}</Button></div> : null}
    </Card>
    </div>
  );
}
