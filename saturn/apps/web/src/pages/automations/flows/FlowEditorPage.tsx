import { flowProblems, type FlowGraph, type FlowNode, type FlowStepKind } from "@saturn/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useBlocker, useParams, useSearchParams } from "react-router-dom";

import { Breadcrumbs, Button, Card, ConfirmDialog, ErrorState, HUE, Input, Modal, PageHeader, Select, Skeleton, Tag, useToast } from "../../../components/ui";
import { ApiError } from "../../../lib/api/client";
import { changeFlow, publishFlow, createFlow, getFlow, previewFlow, saveFlow, stopFlowRuns, type FlowDetail, type PreviewStep } from "../../../lib/api/flows";
import { problemMessage } from "../../../lib/api/problem-message";
import { useCan } from "../../../lib/auth/use-can";
import { formatDayAndTime, formatNumber } from "../../../lib/format";
import { useLocale, useT } from "../../../lib/i18n";
import { addStep, lostWith, removeStep, sameGraph, setConfig } from "./edit-graph";
import { FlowCanvas, type NodeMark } from "./FlowCanvas";
import { FLOW_TONE } from "./FlowsTab";
import { StepIcon } from "./StepIcon";
import { StepPanel } from "./StepPanel";
import { newConfig, TEMPLATE_KEYS, templateFlow, type TemplateKey } from "./templates";
import { useNames } from "./useNames";
import { exitText, STEP_GROUPS, STEP_HUE } from "./words";

const EMPTY: FlowGraph = { nodes: [{ id: "t", kind: "trigger", config: { type: "order_status", is: "validated", oncePerOrder: true } }], edges: [] };

export function FlowEditorPage() {
  const { flowId = "" } = useParams();
  const [params] = useSearchParams();
  const isNew = flowId === "new";
  const flow = useQuery({ queryKey: ["flow", flowId], queryFn: () => getFlow(flowId), enabled: !isNew, refetchOnWindowFocus: false, staleTime: Infinity, gcTime: 0 });
  if (!isNew && flow.isError) return <ErrorState error={flow.error} onRetry={() => void flow.refetch()} />;
  if (!isNew && !flow.data) return <Skeleton className="h-[70vh]" />;
  const template = TEMPLATE_KEYS.find((k) => k === params.get("template"));
  return <Editor key={`${flowId}:${template ?? ""}`} saved={flow.data ?? null} template={template} />;
}

function Editor({ saved: first, template }: { saved: FlowDetail | null; template: TemplateKey | undefined }) {
  const t = useT();
  const { locale } = useLocale();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const canManage = useCan("settings:write");
  const [saved, setSaved] = useState(first);
  const [name, setName] = useState(first?.name ?? (template ? t(`fl.tpl.${template}.title`) : ""));
  const [history, setHistory] = useState<{ list: FlowGraph[]; at: number }>(() => ({ list: [first?.graph ?? (template ? templateFlow(template, locale) : EMPTY)], at: 0 }));
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState<{ from: string; exit: string } | null>(null);
  const [find, setFind] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [preview, setPreview] = useState<{ order: string; picks: Record<string, string>; steps: PreviewStep[]; found: string | null } | null>(null);
  /** An older version on show; nothing can be changed in it. */
  const [old, setOld] = useState<FlowDetail | null>(null);
  const [gone, setGone] = useState<{ nodeId: string; code: string }[]>([]);
  const refs = useNames();

  const mine = history.list[history.at]!;
  const graph = old?.graph ?? mine;
  const readOnly = !canManage || old !== null || saved?.status === "archived";
  const dirty = !saved || name.trim() !== saved.name || !sameGraph(mine, saved.graph);
  const change = (next: FlowGraph) => { setPreview(null); setGone([]); setHistory((h) => ({ list: [...h.list.slice(0, h.at + 1), next].slice(-60), at: Math.min(h.at + 1, 59) })); };
  const problems = useMemo(() => [...flowProblems(graph), ...gone], [graph, gone]);
  const bad = useMemo(() => new Set(problems.flatMap((p) => (p.nodeId ? [p.nodeId] : []))), [problems]);
  const whole = problems.filter((p) => !p.nodeId);
  const node = graph.nodes.find((n) => n.id === selected);

  const adopt = (flow: FlowDetail) => {
    setSaved(flow);
    void qc.invalidateQueries({ queryKey: ["flows"] });
    void qc.invalidateQueries({ queryKey: ["message-templates"] });
  };
  const fail = (e: unknown) => {
    // Which steps it is about: "step:problem,…".
    const steps = e instanceof ApiError ? e.problem.params?.steps : undefined;
    if (steps) setGone(String(steps).split(",").flatMap((x) => { const [nodeId, code] = x.split(":"); return nodeId && code?.endsWith("_gone") ? [{ nodeId, code }] : []; }));
    showToast("error", problemMessage(e, t("fl.error")));
  };
  const store = async (): Promise<FlowDetail> => {
    if (saved && !dirty) return saved;
    const flow = saved ? await saveFlow(saved.id, { name, graph: mine, from: saved.latestVersion }) : await createFlow({ name, graph: mine });
    adopt(flow);
    return flow;
  };
  const save = useMutation({ mutationFn: store, onSuccess: () => showToast("success", t("fl.saved")), onError: fail });
  const publish = useMutation({
    mutationFn: async () => { const flow = await store(); return publishFlow(flow.id, flow.latestVersion); },
    onSuccess: (flow) => { adopt(flow); showToast("success", t("fl.done.publish")); },
    onError: fail,
    onSettled: () => setPublishing(false),
  });
  const pause = useMutation({ mutationFn: () => changeFlow(saved!.id, "pause"), onSuccess: (flow) => { adopt(flow); showToast("success", t("fl.done.pause")); }, onError: fail });
  const resume = useMutation({ mutationFn: () => changeFlow(saved!.id, "resume"), onSuccess: (flow) => { adopt(flow); showToast("success", t("fl.done.resume")); }, onError: fail, onSettled: () => setResuming(false) });
  const stop = useMutation({
    mutationFn: () => stopFlowRuns(saved!.id),
    onSuccess: (r) => {
      showToast("success", t("fl.done.stopped", { n: formatNumber(r.stopped) }));
      // Only the count: what is being drawn stays as it is.
      setSaved((f) => f && { ...f, runs: { ...f.runs, active: 0 } });
    },
    onError: fail,
    onSettled: () => { setStopping(false); for (const queryKey of [["flow-runs"], ["flows"]]) void qc.invalidateQueries({ queryKey }); },
  });
  const look = useMutation({
    mutationFn: ({ order, picks }: { order: string; picks: Record<string, string> }) => previewFlow({ graph, picks, ...(order.trim() ? { orderNumber: order.trim() } : {}) }),
    onSuccess: (r, { order, picks }) => setPreview({ order, picks, steps: r.steps, found: r.orderNumber }),
    onError: fail,
  });
  const openVersion = useMutation({ mutationFn: (version: number) => getFlow(saved!.id, version), onSuccess: (flow) => { setSelected(null); setPreview(null); setOld(flow); }, onError: fail });

  // A new flow gets its own address once it is saved; the work on the screen stays.
  useEffect(() => { if (!first && saved) window.history.replaceState(window.history.state, "", `/automations/flows/${saved.id}`); }, [first, saved]);
  const busy = save.isPending || publish.isPending;
  const blocker = useBlocker(({ currentLocation, nextLocation }) => canManage && dirty && !busy && currentLocation.pathname !== nextLocation.pathname && (saved !== null || history.at > 0 || name.trim() !== "" || template !== undefined));
  useEffect(() => {
    if (!dirty || !canManage) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [dirty, canManage]);

  const marks = useMemo(() => {
    if (!preview) return undefined;
    const walked = new Set(preview.steps.map((s) => s.nodeId));
    return new Map<string, NodeMark>(graph.nodes.map((n) => [n.id, walked.has(n.id) ? "done" : "off"]));
  }, [preview, graph]);
  const taken = useMemo(() => (preview ? new Set(preview.steps.map((s) => `${s.nodeId} ${s.exit}`)) : undefined), [preview]);

  const add = (kind: FlowStepKind) => {
    if (!adding) return;
    const made = addStep(mine, adding.from, adding.exit, kind, newConfig(kind, locale));
    change(made.graph);
    setSelected(made.id);
    setAdding(null);
    setFind("");
  };
  const take = (id: string) => { change(removeStep(mine, id)); setSelected(null); setRemoving(null); };
  const ships = graph.nodes.some((n) => n.kind === "ship");
  const writes = graph.nodes.some((n) => ["message", "ask", "upsell"].includes(n.kind));

  return (
    <div className="space-y-4">
      <Breadcrumbs items={[{ label: t("fl.title"), to: "/automations" }, { label: name || t("fl.new") }]} />
      <PageHeader
        title={name || t("fl.new")}
        actions={canManage && !old ? (
          <>
            {saved?.status === "published" ? <Button variant="outlined" loading={pause.isPending} onClick={() => pause.mutate()}>{t("fl.pause")}</Button> : null}
            {saved?.status === "paused" ? <Button variant="outlined" loading={resume.isPending} onClick={() => setResuming(true)}>{t("fl.resume")}</Button> : null}
            <Button variant="outlined" loading={save.isPending} disabled={readOnly || busy || !dirty || !name.trim()} onClick={() => save.mutate()}>{t("fl.save")}</Button>
            <Button loading={publish.isPending} disabled={readOnly || busy || !name.trim() || problems.length > 0 || (saved?.status === "published" && !dirty && saved.liveVersion === saved.latestVersion)} onClick={() => setPublishing(true)}>{t("fl.publish")}</Button>
          </>
        ) : undefined}
      />
      {old ? (
        <Card variant="alert" className="flex flex-wrap items-center justify-between gap-3 p-3 text-body2">
          {t("fl.old", { n: formatNumber(old.version) })}
          <span className="flex gap-2">
            {canManage ? <Button size="sm" variant="outlined" onClick={() => { change(old.graph); setOld(null); }}>{t("fl.old.use")}</Button> : null}
            <Button size="sm" variant="ghost" onClick={() => setOld(null)}>{t("fl.old.close")}</Button>
          </span>
        </Card>
      ) : null}
      <div className="grid gap-4 lg:h-[calc(100dvh-13rem)] lg:min-h-[34rem] lg:grid-cols-[minmax(0,1fr)_23rem]">
        <div className="flex min-h-[28rem] flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {canManage ? (
              <>
                <Button size="sm" variant="ghost" disabled={readOnly || history.at === 0} onClick={() => setHistory((h) => ({ ...h, at: h.at - 1 }))}>{t("fl.undo")}</Button>
                <Button size="sm" variant="ghost" disabled={readOnly || history.at === history.list.length - 1} onClick={() => setHistory((h) => ({ ...h, at: h.at + 1 }))}>{t("fl.redo")}</Button>
                <Button size="sm" variant={preview ? "primary" : "outlined"} loading={look.isPending} onClick={() => { if (preview) setPreview(null); else { setSelected(null); look.mutate({ order: "", picks: {} }); } }}>{t(preview ? "fl.preview.close" : "fl.preview")}</Button>
              </>
            ) : null}
            <span className="ms-auto flex items-center gap-2 text-caption text-ink-600">
              {saved ? <Tag tone={FLOW_TONE[saved.status]}>{t(`fl.status.${saved.status}`)}</Tag> : null}
              {problems.length > 0 ? <span className="text-alert-dark">{t("fl.problems", { n: formatNumber(problems.length) })}</span> : dirty ? t("fl.dirty") : t("fl.clean")}
            </span>
          </div>
          <div className="min-h-0 flex-1">
            <FlowCanvas key={old?.version ?? "now"} graph={graph} names={refs.names} selected={selected} onSelect={(id) => { setPreview(null); setSelected(id); }} onAdd={readOnly || preview ? undefined : (from, exit) => setAdding({ from, exit })}
              problems={bad} marks={marks} exitsTaken={taken} />
          </div>
        </div>
        <Card className="min-h-0 overflow-y-auto p-4">
          {preview ? (
            <PreviewPanel graph={graph} preview={preview} busy={look.isPending} onChange={(order, picks) => look.mutate({ order, picks })} />
          ) : node ? (
            <div className="space-y-4">
              <div className="flex items-center gap-3">
                <span aria-hidden="true" className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${HUE[STEP_HUE[node.kind]].tint} ${HUE[STEP_HUE[node.kind]].text}`}><StepIcon kind={node.kind} /></span>
                <div className="min-w-0 flex-1"><h2 className="font-semibold text-ink-900">{t(`fl.step.${node.kind}`)}</h2><p className="text-caption text-ink-600">{t(`fl.step.${node.kind}.hint`)}</p></div>
                <Button size="sm" variant="ghost" onClick={() => setSelected(null)}>{t("action.close")}</Button>
              </div>
              <StepPanel key={node.id} graph={graph} node={node} names={refs.names} tags={refs.tags} offers={refs.offers} people={refs.people} readOnly={readOnly}
                problems={[...new Set(problems.filter((p) => p.nodeId === node.id).map((p) => p.code))]}
                onConfig={(config: FlowNode["config"]) => change(setConfig(mine, node.id, config))} onGraph={change}
                onRemove={() => { if (lostWith(mine, node.id) > 0) setRemoving(node.id); else take(node.id); }} />
            </div>
          ) : (
            <div className="space-y-4">
              <Input label={t("fl.name")} dir="auto" value={old?.name ?? name} maxLength={80} disabled={readOnly} onChange={(e) => setName(e.target.value)} error={name.trim() ? null : t("fl.name.need")} />
              <label className="flex items-start gap-2 text-body2">
                <input type="checkbox" className="mt-1" checked={graph.anyHour !== true} disabled={readOnly} onChange={(e) => { const { anyHour: _, ...rest } = mine; change(e.target.checked ? rest : { ...rest, anyHour: true }); }} />
                <span>{t("fl.hours")}<span className="block text-caption text-ink-600">{t("fl.hoursHint")}</span></span>
              </label>
              {whole.length > 0 ? <ul role="alert" className="space-y-1 rounded-md bg-alert-light p-3 text-caption text-alert-dark">{whole.map((p, i) => <li key={i}>{t(`fl.problem.${p.code}`)}</li>)}</ul> : null}
              {bad.size > 0 ? (
                <div className="space-y-1">
                  <p className="text-body2 font-semibold">{t("fl.toFix")}</p>
                  {[...bad].map((id) => { const n = graph.nodes.find((x) => x.id === id); return n ? <button key={id} type="button" onClick={() => setSelected(id)} className="block w-full rounded-md bg-alert-light px-3 py-2 text-start text-caption text-alert-dark hover:underline">{t(`fl.step.${n.kind}`)}: {t(`fl.problem.${problems.find((p) => p.nodeId === id)!.code}`)}</button> : null; })}
                </div>
              ) : null}
              <div className="rounded-lg bg-surface-subtle p-3 text-caption text-ink-700"><p className="mb-1 font-semibold">{t("fl.how")}</p><ul className="list-disc space-y-1 ps-4">{[1, 2, 3, 4].map((i) => <li key={i}>{t(`fl.how.${i}`)}</li>)}</ul></div>
              {saved ? (
                <>
                  <Select label={t("fl.versions")} value={String(old?.version ?? saved.latestVersion)} disabled={openVersion.isPending}
                    onChange={(e) => { const v = Number(e.target.value); if (v === saved.latestVersion) setOld(null); else openVersion.mutate(v); }}
                    options={saved.versions.map((v) => ({ value: String(v.version), label: `${t("fl.version", { n: formatNumber(v.version) })}${v.live ? ` · ${t("fl.version.live")}` : ""} · ${t("orders.placedAt", formatDayAndTime(v.createdAt))}` }))} />
                  {saved.runs.active > 0 && canManage ? <Button size="sm" variant="danger-outlined" onClick={() => setStopping(true)}>{t("fl.stopAll", { n: formatNumber(saved.runs.active) })}</Button> : null}
                </>
              ) : null}
            </div>
          )}
        </Card>
      </div>

      <Modal open={adding !== null} onClose={() => { setAdding(null); setFind(""); }} title={t("fl.addStep")}>
        <Input label={t("fl.addStep.find")} value={find} onChange={(e) => setFind(e.target.value)} />
        {STEP_GROUPS.map((g) => {
          const kinds = g.kinds.filter((k) => `${t(`fl.step.${k}`)} ${t(`fl.step.${k}.hint`)}`.toLowerCase().includes(find.trim().toLowerCase()));
          return kinds.length === 0 ? null : (
            <section key={g.key} className="mt-4">
              <h3 className="mb-2 text-caption font-semibold text-ink-600">{t(`fl.group.${g.key}`)}</h3>
              <div className="grid gap-2 sm:grid-cols-2">
                {kinds.map((k) => (
                  <button key={k} type="button" onClick={() => add(k)} className={`flex items-start gap-2.5 rounded-lg border border-ink-200 p-2.5 text-start transition-colors hover:bg-surface-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary`}>
                    <span aria-hidden="true" className={`grid h-8 w-8 shrink-0 place-items-center rounded-lg ${HUE[STEP_HUE[k]].tint} ${HUE[STEP_HUE[k]].text}`}><StepIcon kind={k} size={16} /></span>
                    <span><span className="block font-semibold text-ink-900">{t(`fl.step.${k}`)}</span><span className="block text-caption text-ink-600">{t(`fl.step.${k}.hint`)}</span></span>
                  </button>
                ))}
              </div>
            </section>
          );
        })}
      </Modal>
      <ConfirmDialog open={removing !== null} onClose={() => setRemoving(null)} title={t("fl.remove.title")} body={t("fl.remove.body", { n: formatNumber(removing ? lostWith(mine, removing) : 0) })} confirmLabel={t("fl.remove")} onConfirm={() => { if (removing) take(removing); }} />
      <ConfirmDialog open={publishing} onClose={() => setPublishing(false)} loading={publish.isPending} title={t("fl.publish.title")} confirmLabel={t("fl.publish")} onConfirm={() => publish.mutate()}
        body={[t("fl.publish.body"), writes ? t("fl.publish.writes") : "", ships ? t("fl.publish.ships") : ""].filter(Boolean).join(" ")} />
      <ConfirmDialog open={resuming} onClose={() => setResuming(false)} loading={resume.isPending} title={t("fl.resume.title")} body={t("fl.resume.body", { n: formatNumber(saved?.liveVersion ?? 0) })} confirmLabel={t("fl.resume")} onConfirm={() => resume.mutate()} />
      <ConfirmDialog open={stopping} onClose={() => setStopping(false)} loading={stop.isPending} title={t("fl.stop.title")} body={t("fl.stop.many", { n: formatNumber(saved?.runs.active ?? 0) })} confirmLabel={t("fl.stop")} onConfirm={() => stop.mutate()} />
      <ConfirmDialog open={blocker.state === "blocked"} onClose={() => blocker.reset?.()} title={t("fl.leave.title")} body={t("fl.leave.body")} confirmLabel={t("fl.leave")} onConfirm={() => blocker.proceed?.()} />
    </div>
  );
}

function PreviewPanel({ graph, preview, busy, onChange }: {
  graph: FlowGraph;
  preview: { order: string; picks: Record<string, string>; steps: PreviewStep[]; found: string | null };
  busy: boolean;
  onChange: (order: string, picks: Record<string, string>) => void;
}) {
  const t = useT();
  const [order, setOrder] = useState(preview.order);
  return (
    <div className="space-y-4">
      <div><h2 className="font-semibold text-ink-900">{t("fl.preview")}</h2><p className="text-caption text-ink-600">{t("fl.preview.hint")}</p></div>
      <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); onChange(order, {}); }}>
        <Input label={t("fl.preview.order")} dir="ltr" value={order} onChange={(e) => setOrder(e.target.value)} placeholder={t("fl.preview.sample")} />
        <Button type="submit" variant="outlined" loading={busy}>{t("fl.preview.try")}</Button>
      </form>
      <p className="text-caption text-ink-600">{preview.found ? t("fl.preview.with", { order: preview.found }) : t("fl.preview.withSample")}</p>
      <ol className="space-y-2">
        {preview.steps.map((s, i) => {
          const node = graph.nodes.find((n) => n.id === s.nodeId);
          if (!node) return null;
          return (
            <li key={s.nodeId} className="rounded-lg border border-ink-200 p-3">
              <p className="text-body2 font-semibold">{formatNumber(i + 1)}. {t(`fl.step.${s.kind}`)}</p>
              {s.template ? (
                <div className="mt-1 rounded-md bg-surface-subtle p-2 text-caption text-ink-800">
                  <p>{t("fl.said.template", { name: s.template.name })}</p>
                  {s.template.values.map((v, k) => <p key={k} dir="auto">{`{{${k + 1}}}`} {v}</p>)}
                  <p className="mt-1 text-ink-600">{t("fl.preview.template")}</p>
                </div>
              ) : s.text ? <p dir="auto" className="mt-1 whitespace-pre-wrap rounded-md bg-surface-subtle p-2 text-caption text-ink-800">{s.text}</p> : null}
              {s.exits.length > 1 ? s.decided ? <p className="mt-1 text-caption text-ink-600">{t("fl.preview.result", { exit: exitText(node, s.exit, t) })}</p> : (
                <div className="mt-2">
                  <Select label={t("fl.preview.what")} value={s.exit} disabled={busy} onChange={(e) => onChange(preview.order, { ...preview.picks, [s.nodeId]: e.target.value })} options={s.exits.map((x) => ({ value: x, label: exitText(node, x, t) }))} />
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
