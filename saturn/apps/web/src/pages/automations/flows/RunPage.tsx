import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";

import { Breadcrumbs, Button, Card, ConfirmDialog, ErrorState, PageHeader, Skeleton, Tag, useToast } from "../../../components/ui";
import { getFlowRun, handleFlowRuns, retryFlowRun, settleFlowRun, stopFlowRun, type FlowRunStep } from "../../../lib/api/flows";
import { problemMessage } from "../../../lib/api/problem-message";
import { useCan } from "../../../lib/auth/use-can";
import { formatDate, formatNumber } from "../../../lib/format";
import { useT } from "../../../lib/i18n";
import { SettleDialog } from "../SettleDialog";
import { FlowCanvas, type NodeMark } from "./FlowCanvas";
import { needsPerson, RunReason, RunState, UNCLEAR } from "./RunsTab";
import { useNames } from "./useNames";
import { exitText, startText, stateText } from "./words";

const MAY_REPEAT = ["no_answer", "cut_off", "step_error", "ship_unclear", "settled"];
/** One run: the drawing with the way it took, and every step with what it did. */
export function RunPage() {
  const t = useT();
  const { runId = "" } = useParams();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const canAct = useCan("orders:write");
  const canManage = useCan("settings:write");
  const canRead = useCan("customers:read");
  const { names } = useNames();
  const [asking, setAsking] = useState<"same" | "live" | null>(null);
  const [settling, setSettling] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const query = useQuery({ queryKey: ["flow-run", runId], queryFn: () => getFlowRun(runId), refetchInterval: (q) => (q.state.data && ["completed", "cancelled"].includes(q.state.data.status) ? false : 10_000) });
  const done = (key: string) => () => { setAsking(null); showToast("success", t(key)); };
  const settle = () => { void query.refetch(); void qc.invalidateQueries({ queryKey: ["flow-runs"] }); };
  const onError = (e: unknown) => showToast("error", problemMessage(e, t("fl.error")));
  const stop = useMutation({ mutationFn: () => stopFlowRun(runId), onSuccess: done("fl.done.stop"), onError, onSettled: settle });
  const retry = useMutation({ mutationFn: (p: { version: "same" | "live"; mayRepeat: boolean }) => retryFlowRun(runId, p), onSuccess: done("fl.done.retry"), onError, onSettled: settle });
  const handled = useMutation({ mutationFn: () => handleFlowRuns([runId]), onSuccess: (r: { handled: number }) => (r.handled === 1 ? showToast("success", t("fl.done.handledOne")) : showToast("error", t("fl.changedMeanwhile"))), onError, onSettled: settle });
  const decide = useMutation({
    mutationFn: (outcome: "arrived" | "closed") => settleFlowRun(runId, outcome),
    onSuccess: () => showToast("success", t("st.done")),
    onError,
    onSettled: () => { setSettling(false); settle(); },
  });
  const run = query.data;
  const { marks, taken } = useMemo(() => {
    const map = new Map<string, NodeMark>((run?.graph.nodes ?? []).map((n) => [n.id, "off"]));
    const ways = new Set<string>();
    // In the order they happened: a later try replaces the one before.
    for (const s of run?.steps ?? []) {
      map.set(s.nodeId, s.status === "failed" ? "failed" : s.status === "done" ? "done" : "waiting");
      if (s.exit) ways.add(`${s.nodeId} ${s.exit}`);
    }
    return { marks: map, taken: ways };
  }, [run]);
  if (query.isError && !run) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (!run) return <Skeleton className="h-[70vh]" />;
  const again = (version: "same" | "live") => (MAY_REPEAT.includes(run.errorCode ?? "") ? setAsking(version) : retry.mutate({ version, mayRepeat: false }));
  const isMessage = ["message", "notify_team", "ask", "upsell"].includes(run.graph.nodes.find((n) => n.id === run.nodeId)?.kind ?? "");
  const ended = !["pending", "running", "waiting"].includes(run.status);
  const words = (s: FlowRunStep): string | null => {
    const o = s.output;
    if (["open_call", "open_ticket", "request_refund", "hand_over"].includes(s.kind)) {
      if (typeof o.reason === "string") return t(`fl.no.${o.reason}`);
      if (o.already === true) return t("fl.did.already");
    }
    if (o.left === "recipe") return t("fl.said.recipe");
    if (o.already === "asked" || o.already === "calling") return t(`fl.said.${o.already}`);
    if (typeof o.template === "string") return [t("fl.said.template", { name: o.template }), ...(Array.isArray(o.values) ? [o.values.join(" | ")] : [])].join("\n");
    if (typeof o.text === "string") return o.text;
    if (!canRead && ["message", "ask", "upsell"].includes(s.kind) && s.channel) return t("fl.said.hidden");
    if (s.kind === "tag") {
      const list = (ids: unknown) => (Array.isArray(ids) ? ids : []).map((x) => names.tags.get(String(x)) ?? "—");
      return [...list(o.add).map((x) => `+ ${x}`), ...list(o.remove).map((x) => `− ${x}`)].join("\n") || null;
    }
    if (typeof o.name === "string") return o.name;
    if (typeof o.trackingNumber === "string") return o.trackingNumber;
    if (s.kind === "set_status" && typeof o.status === "string") return stateText(o.status, t);
    return null;
  };
  return (
    <div className="space-y-4">
      <Breadcrumbs items={canManage
        ? [{ label: t("fl.title"), to: "/automations" }, { label: t("fl.tab.log"), to: "/automations?tab=log" }, { label: run.orderNumber }]
        : [{ label: t("fl.runs.title"), to: "/automations/runs" }, { label: run.orderNumber }]} />
      <PageHeader
        title={t("fl.runOf", { flow: run.flowName, order: run.orderNumber })}
        actions={canAct ? (
          <>
            {!ended ? <Button variant="danger-outlined" loading={stop.isPending} onClick={() => setStopping(true)}>{t("fl.stop")}</Button> : null}
            {needsPerson(run) && !UNCLEAR.includes(run.errorCode ?? "") ? <Button variant="outlined" loading={handled.isPending} onClick={() => handled.mutate()}>{t("fl.handled.one")}</Button> : null}
            {run.status === "failed" && UNCLEAR.includes(run.errorCode ?? "") ? <Button variant="outlined" onClick={() => setSettling(true)}>{t(isMessage ? "st.open" : "st.openStep")}</Button> : null}
            {run.status === "failed" && !run.liveNeedsMoreRights && run.liveVersion !== null && run.liveVersion !== run.version ? <Button variant="outlined" disabled={retry.isPending} onClick={() => again("live")}>{t("fl.retry.live")}</Button> : null}
            {run.status === "failed" && !run.needsMoreRights ? <Button loading={retry.isPending} onClick={() => again("same")}>{t("fl.retry")}</Button> : null}
          </>
        ) : undefined}
      />
      <div className="grid gap-4 lg:h-[calc(100dvh-13rem)] lg:min-h-[34rem] lg:grid-cols-[minmax(0,1fr)_25rem]">
        <div className="h-[28rem] lg:h-auto"><FlowCanvas graph={run.graph} names={names} selected={selected} onSelect={setSelected} marks={marks} exitsTaken={taken} /></div>
        <Card className="min-h-0 space-y-4 overflow-y-auto p-4">
          <dl className="grid grid-cols-2 gap-3 text-body2">
            <div><dt className="text-caption text-ink-600">{t("fl.col.result")}</dt><dd className="mt-1"><RunState run={run} /></dd></div>
            <div><dt className="text-caption text-ink-600">{t("fl.col.order")}</dt><dd className="mt-1"><Link className="font-mono text-primary hover:underline" to={`/orders/${run.orderId}`}>{run.orderNumber}</Link></dd></div>
            <div><dt className="text-caption text-ink-600">{t("fl.col.trigger")}</dt><dd className="mt-1">{run.trigger ? startText(run.trigger, run.triggerIs, t) : "—"}{run.startedBy ? <span className="block text-caption text-ink-600" dir="auto">{t("fl.byPerson", { name: run.startedBy })}</span> : run.trigger === "manual" ? <span className="block text-caption text-ink-600">{t("fl.byProgram")}</span> : null}</dd></div>
            <div><dt className="text-caption text-ink-600">{t("fl.col.event")}</dt><dd className="mt-1">{run.eventAt ? formatDate(run.eventAt) : "—"}{run.eventId ? <Link className="block text-caption text-primary hover:underline" to={`${canManage ? "/automations" : "/automations/runs"}?tab=events&event=${run.eventId}`}>{t("ev.open")}</Link> : null}</dd></div>
            <div><dt className="text-caption text-ink-600">{t("fl.col.started")}</dt><dd className="mt-1">{formatDate(run.startedAt)}</dd></div>
            <div><dt className="text-caption text-ink-600">{t("fl.col.ended")}</dt><dd className="mt-1">{run.finishedAt ? formatDate(run.finishedAt) : "—"}</dd></div>
            <div><dt className="text-caption text-ink-600">{t("fl.versions")}</dt><dd className="mt-1">{canManage ? <Link className="text-primary hover:underline" to={`/automations/flows/${run.flowId}`}>{t("fl.version", { n: formatNumber(run.version) })}</Link> : t("fl.version", { n: formatNumber(run.version) })}</dd></div>
          </dl>
          {run.errorCode ? <div className="rounded-md bg-warning-light p-3 text-caption text-warning-dark"><RunReason code={run.errorCode} detail={run.errorDetail} /></div> : null}
          {run.handledAt ? <p className="text-caption text-ink-700" dir="auto">{t(run.handledBy ? "fl.handled.by" : "fl.handled.at", { name: run.handledBy ?? "", time: formatDate(run.handledAt) })}</p> : null}
          <ol className="space-y-2">
            {run.steps.map((s, i) => {
              const node = run.graph.nodes.find((n) => n.id === s.nodeId);
              const text = words(s);
              return (
                <li key={s.id} className={`rounded-lg border p-3 ${selected === s.nodeId ? "border-primary bg-primary-lightest" : "border-ink-200"}`}>
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-body2 font-semibold">{formatNumber(i + 1)}. {t(`fl.step.${s.kind}`)}{s.attempt > 1 ? ` (${t("fl.try", { n: formatNumber(s.attempt) })})` : ""}</span>
                    <Tag tone={s.status === "failed" ? "alert" : s.status === "done" ? "success" : "warning"}>{t(`fl.stepState.${s.status}`)}</Tag>
                  </div>
                  {text ? <p dir="auto" className="mt-1.5 whitespace-pre-wrap break-words rounded-md bg-surface-subtle p-2 text-caption text-ink-800">{text}</p> : null}
                  {typeof s.output.problem === "string" ? <p dir="auto" className="mt-1 text-caption text-ink-600">{s.output.problem}</p> : null}
                  {s.exit && s.exit !== "next" && node ? <p className="mt-1.5 text-caption text-ink-700">{t("fl.wentBy", { exit: exitText(node, s.exit, t) })}</p> : null}
                  {s.errorCode ? <div className="mt-1.5 text-caption text-alert-dark"><RunReason code={s.errorCode} detail={s.errorDetail} /></div> : null}
                  {s.delivery ? <p className={`mt-1.5 text-caption ${s.delivery === "failed" ? "text-alert-dark" : "text-ink-600"}`}>{t(`fl.delivery.${s.delivery}`)}{s.deliveryProblem ? ` · ${s.deliveryProblem}` : ""}</p> : null}
                  <p className="mt-1.5 text-caption text-ink-500">{formatDate(s.startedAt)}{s.channel ? ` · ${s.channel}` : ""}</p>
                </li>
              );
            })}
          </ol>
        </Card>
      </div>
      <SettleDialog open={settling} aboutMessage={isMessage} mayArrive={isMessage && !run.needsMoreRights} busy={decide.isPending} onClose={() => setSettling(false)} onSettle={(o) => decide.mutate(o)} />
      <ConfirmDialog open={stopping} onClose={() => setStopping(false)} loading={stop.isPending} title={t("fl.stop.one")} body={t("fl.stop.body")} confirmLabel={t("fl.stop")} onConfirm={() => stop.mutate(undefined, { onSettled: () => setStopping(false) })} />
      <ConfirmDialog open={asking !== null} onClose={() => setAsking(null)} loading={retry.isPending} title={t("fl.repeat.title")} body={t("fl.repeat.body")} confirmLabel={t("fl.repeat")}
        onConfirm={() => { if (asking) retry.mutate({ version: asking, mayRepeat: true }); }} />
    </div>
  );
}
