import { FLOW_TRIGGERS, type FlowStatus } from "@saturn/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";

import { Button, Card, ConfirmDialog, EmptyState, ErrorState, HUE, HUES, Input, Modal, Select, Skeleton, StatCard, Table, Tag, TD, TH, THead, TR, useToast } from "../../../components/ui";
import { changeFlow, listFlows, type FlowRow } from "../../../lib/api/flows";
import { problemMessage } from "../../../lib/api/problem-message";
import { formatNumber, formatRelative } from "../../../lib/format";
import { useT } from "../../../lib/i18n";
import { saveCsv } from "./csv";
import { StepIcon } from "./StepIcon";
import { TEMPLATE_KEYS } from "./templates";
import { startText } from "./words";

export const FLOW_TONE = { draft: "neutral", published: "success", paused: "warning", archived: "neutral" } as const;

export function FlowsTab({ canManage }: { canManage: boolean }) {
  const t = useT();
  const go = useNavigate();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const list = useQuery({ queryKey: ["flows"], queryFn: listFlows, refetchInterval: 60_000 });
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<FlowStatus | "">("");
  const [trigger, setTrigger] = useState("");
  const [choosing, setChoosing] = useState(false);
  const [archiving, setArchiving] = useState<FlowRow | null>(null);
  const [resuming, setResuming] = useState<FlowRow | null>(null);
  const act = useMutation({
    mutationFn: ({ flow, action }: { flow: FlowRow; action: "resume" | "pause" | "archive" | "restore" | "duplicate" }) => changeFlow(flow.id, action),
    onSuccess: (flow, { action }) => {
      setArchiving(null);
      setResuming(null);
      showToast("success", t(`fl.done.${action}`));
      if (action === "duplicate") go(`/automations/flows/${flow.id}`);
    },
    onError: (e) => showToast("error", problemMessage(e, t("fl.error"))),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["flows"] }),
  });
  if (list.isError && !list.data) return <ErrorState error={list.error} onRetry={() => void list.refetch()} />;
  if (!list.data) return <Skeleton className="h-80" />;
  const all = list.data.flows;
  const count = (s: FlowStatus) => all.filter((f) => f.status === s).length;
  const shown = all.filter((f) => (status ? f.status === status : f.status !== "archived") && (!trigger || f.trigger === trigger) && f.name.toLowerCase().includes(search.trim().toLowerCase()));
  const templates = (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {TEMPLATE_KEYS.map((key, i) => {
        const hue = HUE[HUES[i % HUES.length]!];
        return (
          <button key={key} type="button" onClick={() => go(`/automations/flows/new?template=${key}`)} className="lift flex h-full items-start gap-3 rounded-lg border border-ink-200 bg-surface p-4 text-start focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
            <span aria-hidden="true" className={`grid h-9 w-9 shrink-0 place-items-center rounded-lg ${hue.tint} ${hue.text}`}><StepIcon kind="trigger" /></span>
            <span><span className="block font-semibold text-ink-900">{t(`fl.tpl.${key}.title`)}</span><span className="mt-1 block text-caption text-ink-600">{t(`fl.tpl.${key}.hint`)}</span></span>
          </button>
        );
      })}
    </div>
  );
  return (
    <div className="space-y-5">
      {!list.data.customersReachable ? (
        <Card variant="alert" className="p-4 text-body2">
          {t("fl.notConnected")} {canManage ? <Link to="/connections" className="text-primary underline">{t("fl.connect")}</Link> : null}
        </Card>
      ) : null}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label={t("fl.stat.published")} value={formatNumber(count("published"))} />
        <StatCard label={t("fl.stat.active")} value={formatNumber(all.reduce((n, f) => n + f.runs.active, 0))} to="/automations?tab=running" />
        <StatCard label={t("fl.stat.completed")} value={formatNumber(all.reduce((n, f) => n + f.runs.completed, 0))} />
        <StatCard label={t("fl.fig.attention")} value={formatNumber(all.reduce((n, f) => n + f.attention, 0))} to="/automations?tab=log&view=attention" tone={all.some((f) => f.attention > 0) ? "alert" : undefined} />
      </div>
      {all.length === 0 ? (
        <Card className="space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div><h2 className="font-semibold">{t("fl.start.title")}</h2><p className="text-body2 text-ink-600">{t("fl.start.hint")}</p></div>
            {canManage ? <Button onClick={() => go("/automations/flows/new")}>{t("fl.blank")}</Button> : null}
          </div>
          {canManage ? templates : null}
        </Card>
      ) : (
        <Card className="p-0">
          <div className="flex flex-wrap items-end gap-3 p-4">
            <div className="min-w-48 flex-1"><Input label={t("fl.search")} value={search} onChange={(e) => setSearch(e.target.value)} /></div>
            <div className="w-44">
              <Select label={t("fl.col.status")} value={status} onChange={(e) => setStatus(e.target.value as FlowStatus | "")}
                options={[{ value: "", label: t("fl.status.all") }, ...(["published", "paused", "draft", "archived"] as const).map((s) => ({ value: s, label: `${t(`fl.status.${s}`)} (${formatNumber(count(s))})` }))]} />
            </div>
            <div className="w-52">
              <Select label={t("fl.col.trigger")} value={trigger} onChange={(e) => setTrigger(e.target.value)} options={[{ value: "", label: t("fl.status.all") }, ...FLOW_TRIGGERS.filter((x) => all.some((f) => f.trigger === x)).map((x) => ({ value: x, label: t(`fl.trigger.${x}`) }))]} />
            </div>
            <Button variant="outlined" disabled={shown.length === 0} onClick={() => saveCsv("flows", [
              [t("fl.col.name"), t("fl.col.status"), t("fl.col.trigger"), t("fl.stat.active"), t("fl.stat.completed"), t("fl.stat.failed"), t("fl.col.lastRun")],
              ...shown.map((f) => [f.name, t(`fl.status.${f.status}`), f.trigger ? startText(f.trigger, f.triggerIs, t) : null, f.runs.active, f.runs.completed, f.runs.failed, f.lastRunAt]),
            ])}>{t("fl.export")}</Button>
            {canManage ? <Button onClick={() => setChoosing(true)}>{t("fl.new")}</Button> : null}
          </div>
          {shown.length === 0 ? <EmptyState title={t("fl.none")} /> : (
            <Table ariaLabel={t("fl.tab.flows")}>
              <THead><TR><TH>{t("fl.col.name")}</TH><TH>{t("fl.col.status")}</TH><TH>{t("fl.col.trigger")}</TH><TH>{t("fl.col.runs")}</TH><TH>{t("fl.col.lastRun")}</TH><TH /></TR></THead>
              <tbody>
                {shown.map((f) => (
                  <TR key={f.id}>
                    <TD><Link to={`/automations/flows/${f.id}`} className="font-semibold text-primary hover:underline" dir="auto">{f.name}</Link></TD>
                    <TD>
                      <Tag tone={FLOW_TONE[f.status]}>{t(`fl.status.${f.status}`)}</Tag>
                      {f.liveVersion !== null && f.latestVersion > f.liveVersion ? <span className="mt-1 block text-caption text-warning-dark">{t("fl.unpublished")}</span> : null}
                      {f.failing && f.status === "published" ? <span className="mt-1 block text-caption font-semibold text-alert-dark">{t("fl.failing")}</span> : null}
                    </TD>
                    <TD>{f.trigger ? startText(f.trigger, f.triggerIs, t) : "—"}</TD>
                    <TD>
                      <Link to={`/automations?tab=log&flow=${f.id}`} className="hover:underline">{t("fl.runsLine", { done: formatNumber(f.runs.completed), active: formatNumber(f.runs.active) })}</Link>
                      {f.runs.failed > 0 ? <span className="ms-2 text-alert-dark">{t("fl.runsFailed", { n: formatNumber(f.runs.failed) })}</span> : null}
                      {f.attention > 0 ? <Link to={`/automations?tab=log&flow=${f.id}&view=attention`} className="block text-caption text-alert-dark hover:underline">{t("fl.needPerson", { n: formatNumber(f.attention) })}</Link> : null}
                    </TD>
                    <TD>{f.lastRunAt ? formatRelative(f.lastRunAt) : "—"}</TD>
                    <TD>
                      {canManage ? (
                        <div className="flex justify-end gap-1">
                          {f.status === "published" ? <Button size="sm" variant="ghost" disabled={act.isPending} onClick={() => act.mutate({ flow: f, action: "pause" })}>{t("fl.pause")}</Button> : null}
                          {f.status === "paused" ? <Button size="sm" variant="ghost" disabled={act.isPending} onClick={() => setResuming(f)}>{t("fl.resume")}</Button> : null}
                          <Button size="sm" variant="ghost" disabled={act.isPending} onClick={() => act.mutate({ flow: f, action: "duplicate" })}>{t("fl.duplicate")}</Button>
                          {f.status === "archived"
                            ? <Button size="sm" variant="ghost" disabled={act.isPending} onClick={() => act.mutate({ flow: f, action: "restore" })}>{t("fl.restore")}</Button>
                            : <Button size="sm" variant="danger-text" disabled={act.isPending} onClick={() => setArchiving(f)}>{t("fl.archive")}</Button>}
                        </div>
                      ) : null}
                    </TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      )}
      <Modal open={choosing} onClose={() => setChoosing(false)} title={t("fl.new")} footer={<Button variant="outlined" onClick={() => go("/automations/flows/new")}>{t("fl.blank")}</Button>}>
        <p className="mb-3 text-ink-600">{t("fl.start.hint")}</p>
        <div className="space-y-2">
          {TEMPLATE_KEYS.map((key) => (
            <button key={key} type="button" onClick={() => go(`/automations/flows/new?template=${key}`)} className="block w-full rounded-lg border border-ink-200 p-3 text-start hover:border-primary hover:bg-primary-lightest">
              <span className="block font-semibold text-ink-900">{t(`fl.tpl.${key}.title`)}</span><span className="text-caption text-ink-600">{t(`fl.tpl.${key}.hint`)}</span>
            </button>
          ))}
        </div>
      </Modal>
      <ConfirmDialog open={resuming !== null} onClose={() => setResuming(null)} loading={act.isPending} title={t("fl.resume.title")} body={t("fl.resume.body", { n: formatNumber(resuming?.liveVersion ?? 0) })} confirmLabel={t("fl.resume")}
        onConfirm={() => { if (resuming) act.mutate({ flow: resuming, action: "resume" }); }} />
      <ConfirmDialog open={archiving !== null} onClose={() => setArchiving(null)} loading={act.isPending} title={t("fl.archive.title", { name: archiving?.name ?? "" })} body={t("fl.archive.body")} confirmLabel={t("fl.archive")}
        onConfirm={() => { if (archiving) act.mutate({ flow: archiving, action: "archive" }); }} />
    </div>
  );
}
