import { useApprovedPolicy, useCan } from "../../lib/auth/use-can";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  SLA_STAGES,
  downloadBreaches,
  downloadTransitions,
  getBottlenecks,
  getLive,
  getSla,
  getTeam,
  getTimings,
  getTransitions,
  saveSla,
  type SlaConfig,
  type SlaStage,
} from "../../lib/api/fulfillment";
import { filenameFromDisposition } from "../../lib/api/download";
import { problemMessage } from "../../lib/api/problem-message";
import { useSession } from "../../lib/auth/store";
import { useLocale, useT } from "../../lib/i18n";
import { formatNumber, formatRelative, isoDay } from "../../lib/format";
import { Button, Card, EmptyState, ErrorState, PageHeader, Skeleton, Table, Tabs, Tag, TD, TH, THead, TR, useToast } from "../../components/ui";

type Tab = "bottlenecks" | "live" | "timings" | "team" | "transitions" | "sla";
// Local calendar day: a UTC date is yesterday's after midnight in Cairo.
const day = isoDay;
const hrs = (h: number | null, t: (k: string, p?: Record<string, string | number>) => string) =>
  h === null ? "—" : h >= 48 ? t("ff.days", { n: formatNumber(Math.round(h / 24)) }) : t("ff.hours", { n: formatNumber(h) });

function save({ blob, disposition }: { blob: Blob; disposition: string | null }, fallback: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filenameFromDisposition(disposition, fallback);
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Fulfillment analytics (Nexus comparison): where orders are stuck and why,
 * how long each step takes, SLA breaches with reasons, the live floor, who
 * changed what, and picker / packer productivity from real scans.
 */
export function FulfillmentPage() {
  const t = useT();
  const [tab, setTab] = useState<Tab>("bottlenecks");
  const [stage, setStage] = useState<SlaStage | null>(null);
  const [days, setDays] = useState(7);
  const range = useMemo(() => ({ from: day(new Date(Date.now() - (days - 1) * 86_400_000)), to: day(new Date()) }), [days]);

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("ff.title")}
        description={t("ff.description")}
        actions={
          ["timings", "team", "transitions"].includes(tab) ? (
            <select aria-label={t("ff.period")} value={days} onChange={(e) => setDays(Number(e.target.value))}
              className="h-10 rounded border border-ink-300 bg-surface px-3">
              <option value={7}>{t("ff.last7")}</option>
              <option value={30}>{t("ff.last30")}</option>
              <option value={90}>{t("ff.last90")}</option>
            </select>
          ) : null
        }
      />
      <Tabs
        value={tab}
        onChange={(v) => setTab(v as Tab)}
        items={(["bottlenecks", "live", "timings", "team", "transitions", "sla"] as Tab[]).map((id) => ({ id, label: t(`ff.tab.${id}`) }))}
      />
      {tab === "bottlenecks" ? (
        <Bottlenecks onOpen={(s) => { setStage(s); setTab("live"); }} />
      ) : tab === "live" ? (
        <Live stage={stage} onClear={() => setStage(null)} />
      ) : tab === "timings" ? (
        <Timings range={range} />
      ) : tab === "team" ? (
        <Team range={range} />
      ) : tab === "transitions" ? (
        <Transitions range={range} />
      ) : (
        <SlaSettings />
      )}
    </div>
  );
}

function Bottlenecks({ onOpen }: { onOpen: (s: SlaStage) => void }) {
  const t = useT();
  const { locale } = useLocale();
  const { showToast } = useToast();
  const q = useQuery({ queryKey: ["ff-bottlenecks"], queryFn: getBottlenecks, refetchInterval: 60_000 });
  const mayExport = [useCan("orders:export"), !useApprovedPolicy()].includes(true);
  const csv = useMutation({ mutationFn: () => downloadBreaches(locale), onSuccess: (f) => save(f, "sla-breaches.csv"),
    onError: (e) => showToast("error", problemMessage(e, t("ff.error"))) });
  if (q.isError && !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.isLoading || !q.data) return <Skeleton className="h-60" />;
  const breached = q.data.cards.reduce((s, c) => s + c.breached, 0);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-body2 text-ink-700">{t("ff.breachedTotal", { n: formatNumber(breached) })}</p>
        {mayExport ? <Button size="sm" variant="outlined" disabled={csv.isPending} onClick={() => csv.mutate()}>{t("ff.breachesCsv")}</Button> : null}
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {q.data.cards.map((c) => (
          <button key={c.stage} type="button" onClick={() => onOpen(c.stage)}
            className={`rounded-lg border p-4 text-start transition-colors hover:bg-ink-100/60 ${c.breached > 0 ? "border-alert bg-alert/5" : "border-ink-200 bg-surface"}`}>
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-body2 font-semibold text-ink-800">{locale === "ar" ? c.waitingFor.ar : c.waitingFor.en}</span>
              <span className="text-heading5 font-semibold">{formatNumber(c.count)}</span>
            </div>
            {c.breached > 0 ? <p className="mt-1 text-caption font-semibold text-alert">{t("ff.overSla", { n: formatNumber(c.breached) })}</p> : null}
            <p className="mt-1 text-caption text-ink-600">
              {c.oldestOrderNumber ? t("ff.oldest", { order: c.oldestOrderNumber, age: hrs(c.oldestHours, t) }) : t("ff.none")}
              {c.avgHours !== null ? ` · ${t("ff.avg", { age: hrs(c.avgHours, t) })}` : ""}
            </p>
            <p className="mt-2 text-caption text-info">→ {locale === "ar" ? c.action.ar : c.action.en}</p>
          </button>
        ))}
        <Link to="/exceptions" className={`rounded-lg border p-4 hover:bg-ink-100/60 ${q.data.issues.count > 0 ? "border-warning" : "border-ink-200"}`}>
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-body2 font-semibold text-ink-800">{t("ff.issues")}</span>
            <span className="text-heading5 font-semibold">{formatNumber(q.data.issues.count)}</span>
          </div>
          <p className="mt-1 text-caption text-ink-600">
            {q.data.issues.oldestHours !== null ? t("ff.oldestIssue", { age: hrs(q.data.issues.oldestHours, t) }) : t("ff.none")}
          </p>
          <p className="mt-2 text-caption text-info">→ {t("ff.issuesAction")}</p>
        </Link>
      </div>
    </div>
  );
}

function Live({ stage, onClear }: { stage: SlaStage | null; onClear: () => void }) {
  const t = useT();
  const q = useQuery({ queryKey: ["ff-live"], queryFn: getLive, refetchInterval: 60_000 });
  const rows = (q.data?.orders ?? []).filter((o) => !stage || o.stage === stage);
  if (q.isError && !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.isLoading) return <Skeleton className="h-60" />;
  return (
    <Card className="p-0">
      {stage ? (
        <div className="flex items-center gap-2 p-3 text-body2">
          <Tag tone="info">{t(`ff.stage.${stage}`)}</Tag>
          <button type="button" className="text-primary underline" onClick={onClear}>{t("ff.showAll")}</button>
        </div>
      ) : null}
      {rows.length === 0 ? <EmptyState title={t("ff.liveEmpty")} /> : (
        <Table ariaLabel={t("ff.tab.live")}>
          <THead>
            <TR>
              <TH>{t("ff.col.order")}</TH><TH>{t("ff.col.stage")}</TH><TH>{t("ff.col.stepAge")}</TH>
              <TH>{t("ff.col.totalAge")}</TH><TH>{t("ff.col.items")}</TH><TH>{t("ff.col.channel")}</TH><TH>{t("ff.col.risk")}</TH>
            </TR>
          </THead>
          <tbody>
            {rows.map((o) => (
              <TR key={o.orderId}>
                <TD><Link className="font-mono text-primary hover:underline" to={`/orders/${o.orderId}`}>{o.orderNumber}</Link></TD>
                <TD>{t(`ff.stage.${o.stage}`)}</TD>
                <TD className={o.breached ? "font-semibold text-alert" : ""}>
                  {hrs(o.stepAgeHours, t)}{o.breached ? ` (${t("ff.limit", { h: formatNumber(o.limitHours ?? 0) })})` : ""}
                </TD>
                <TD>{hrs(o.totalAgeHours, t)}</TD>
                <TD>{formatNumber(o.items)}</TD>
                <TD>{o.channel}</TD>
                <TD>{o.risk ? <Tag tone={o.risk === "high" ? "alert" : o.risk === "medium" ? "warning" : "success"}>{t(`ff.risk.${o.risk}`)}</Tag> : "—"}</TD>
              </TR>
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

function Timings({ range }: { range: { from: string; to: string } }) {
  const t = useT();
  const q = useQuery({ queryKey: ["ff-timings", range], queryFn: () => getTimings(range) });
  if (q.isLoading || !q.data) return <Skeleton className="h-60" />;
  return (
    <Card className="p-4">
      <p className="mb-3 text-body2 text-ink-600">{t("ff.timingsHint")} {t("ff.reopened", { n: formatNumber(q.data.reopenedOrders) })}</p>
      <Table ariaLabel={t("ff.tab.timings")}>
        <THead><TR><TH>{t("ff.col.step")}</TH><TH>{t("ff.col.orders")}</TH><TH>{t("ff.col.avg")}</TH><TH>P50</TH><TH>P90</TH></TR></THead>
        <tbody>
          {q.data.stages.map((s) => (
            <TR key={s.key}>
              <TD className={s.key === "placed_to_delivered" ? "font-semibold" : ""}>{t(`ff.step.${s.key}`)}</TD>
              <TD>{formatNumber(s.orders)}</TD>
              <TD>{hrs(s.avgHours, t)}</TD>
              <TD>{hrs(s.p50Hours, t)}</TD>
              <TD className={s.p90Hours !== null && s.p50Hours !== null && s.p90Hours > s.p50Hours * 3 ? "text-warning-dark" : ""}>{hrs(s.p90Hours, t)}</TD>
            </TR>
          ))}
        </tbody>
      </Table>
    </Card>
  );
}

function Team({ range }: { range: { from: string; to: string } }) {
  const t = useT();
  const { locale } = useLocale();
  const q = useQuery({ queryKey: ["ff-team", range], queryFn: () => getTeam(range) });
  if (q.isLoading || !q.data) return <Skeleton className="h-60" />;
  return (
    <div className="space-y-4">
      <Card className="p-4">
        <h2 className="mb-1 font-semibold">{t("ff.pickers")}</h2>
        <p className="mb-3 text-caption text-ink-500" dir="auto">{locale === "ar" ? q.data.formula.ar : q.data.formula.en}</p>
        {q.data.pickers.length === 0 ? <EmptyState title={t("ff.noTeam")} /> : (
          <Table ariaLabel={t("ff.pickers")}>
            <THead><TR><TH>{t("ff.col.name")}</TH><TH>{t("ff.col.orders")}</TH><TH>{t("ff.col.units")}</TH><TH>{t("ff.col.scans")}</TH>
              <TH>{t("ff.col.errors")}</TH><TH>{t("ff.col.missing")}</TH><TH>{t("ff.col.score")}</TH></TR></THead>
            <tbody>
              {q.data.pickers.map((p) => (
                <TR key={p.workerId}>
                  <TD>{p.name}</TD><TD>{formatNumber(p.orders)}</TD><TD>{formatNumber(p.units)}</TD><TD>{formatNumber(p.scans)}</TD>
                  <TD className={p.packErrors ? "text-alert" : ""}>{formatNumber(p.packErrors)}</TD>
                  <TD className={p.missingUnits ? "text-alert" : ""}>{formatNumber(p.missingUnits)}</TD>
                  <TD className="font-semibold">{formatNumber(p.score)}</TD>
                </TR>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <Card className="p-4">
        <h2 className="mb-1 font-semibold">{t("ff.packers")}</h2>
        <p className="mb-3 text-caption text-ink-500">{t("ff.packersHint")}</p>
        {q.data.packers.length === 0 ? <EmptyState title={t("ff.noTeam")} /> : (
          <Table ariaLabel={t("ff.packers")}>
            <THead><TR><TH>{t("ff.col.name")}</TH><TH>{t("ff.col.packed")}</TH><TH>{t("ff.col.packTime")}</TH></TR></THead>
            <tbody>
              {q.data.packers.map((p) => (
                <TR key={p.workerId}>
                  <TD>{p.name}</TD><TD>{formatNumber(p.packed)}</TD>
                  <TD>{p.medianPackMinutes === null ? "—" : t("ff.minutes", { n: formatNumber(p.medianPackMinutes) })}</TD>
                </TR>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}

function Transitions({ range }: { range: { from: string; to: string } }) {
  const t = useT();
  const { showToast } = useToast();
  const q = useQuery({ queryKey: ["ff-transitions", range], queryFn: () => getTransitions(range) });
  const mayExport = [useCan("orders:export"), !useApprovedPolicy()].includes(true);
  const csv = useMutation({ mutationFn: () => downloadTransitions(range), onSuccess: (f) => save(f, "order-transitions.csv"),
    onError: (e) => showToast("error", problemMessage(e, t("ff.error"))) });
  if (q.isLoading || !q.data) return <Skeleton className="h-60" />;
  return (
    <Card className="p-0">
      <div className="flex justify-end p-3">
        {mayExport ? <Button size="sm" variant="outlined" disabled={csv.isPending} onClick={() => csv.mutate()}>CSV</Button> : null}
      </div>
      {q.data.transitions.length === 0 ? <EmptyState title={t("ff.noTransitions")} /> : (
        <Table ariaLabel={t("ff.tab.transitions")}>
          <THead><TR><TH>{t("ff.col.order")}</TH><TH>{t("ff.col.change")}</TH><TH>{t("ff.col.by")}</TH>
            <TH>{t("ff.col.when")}</TH><TH>{t("ff.col.dwell")}</TH></TR></THead>
          <tbody>
            {q.data.transitions.slice(0, 500).map((x) => (
              <TR key={x.id}>
                <TD className="font-mono">{x.orderNumber}</TD>
                <TD dir="ltr" className="text-start">{x.from ?? "—"} → {x.to}</TD>
                <TD>{x.by}{x.role ? <span className="text-caption text-ink-500"> · {x.role}</span> : null}</TD>
                <TD>{formatRelative(x.at)}</TD>
                <TD>{x.dwellSeconds === null ? "—" : hrs(Math.round((x.dwellSeconds / 3600) * 10) / 10, t)}</TD>
              </TR>
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

function SlaSettings() {
  const t = useT();
  const { showToast } = useToast();
  const qc = useQueryClient();
  const { session } = useSession();
  const canEdit = session?.user.permissions?.includes("settings:write") ?? false;
  const q = useQuery({ queryKey: ["ff-sla"], queryFn: getSla });
  const [draft, setDraft] = useState<SlaConfig | null>(null);
  const sla = draft ?? q.data ?? null;
  const [channel, setChannel] = useState("");
  const saveM = useMutation({
    mutationFn: () => saveSla(sla!),
    onSuccess: () => {
      setDraft(null);
      void qc.invalidateQueries({ queryKey: ["ff-sla"] });
      void qc.invalidateQueries({ queryKey: ["ff-bottlenecks"] });
      showToast("success", t("ff.slaSaved"));
    },
    onError: (e) => showToast("error", problemMessage(e, t("ff.error"))),
  });
  if (!sla) return <Skeleton className="h-60" />;
  const set = (ch: string | null, s: SlaStage, v: string) => {
    const n = Number(v);
    const next: SlaConfig = JSON.parse(JSON.stringify(sla));
    if (ch === null) next.hours[s] = n;
    else if (v === "") delete next.channels[ch]![s];
    else next.channels[ch]![s] = n;
    setDraft(next);
  };
  return (
    <Card className="space-y-4 p-4">
      <p className="text-body2 text-ink-600">{t("ff.slaHint")}</p>
      <Table ariaLabel={t("ff.tab.sla")}>
        <THead>
          <TR>
            <TH>{t("ff.col.stage")}</TH><TH>{t("ff.default")}</TH>
            {Object.keys(sla.channels).map((ch) => <TH key={ch}>{ch}</TH>)}
          </TR>
        </THead>
        <tbody>
          {SLA_STAGES.map((s) => (
            <TR key={s}>
              <TD>{t(`ff.stage.${s}`)}</TD>
              <TD>
                <input type="number" min={0.25} step={0.25} disabled={!canEdit} aria-label={`${t(`ff.stage.${s}`)} ${t("ff.default")}`}
                  value={sla.hours[s]} onChange={(e) => set(null, s, e.target.value)}
                  className="h-9 w-24 rounded border border-ink-300 bg-surface px-2" />
              </TD>
              {Object.keys(sla.channels).map((ch) => (
                <TD key={ch}>
                  <input type="number" min={0.25} step={0.25} disabled={!canEdit} aria-label={`${t(`ff.stage.${s}`)} ${ch}`}
                    placeholder={String(sla.hours[s])} value={sla.channels[ch]![s] ?? ""} onChange={(e) => set(ch, s, e.target.value)}
                    className="h-9 w-24 rounded border border-ink-300 bg-surface px-2" />
                </TD>
              ))}
            </TR>
          ))}
        </tbody>
      </Table>
      {canEdit ? (
        <div className="flex flex-wrap items-end gap-2">
          <input aria-label={t("ff.addChannel")} placeholder={t("ff.addChannel")} value={channel}
            onChange={(e) => setChannel(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ""))}
            className="h-9 w-40 rounded border border-ink-300 bg-surface px-2" />
          <Button size="sm" variant="outlined" disabled={!channel || channel in sla.channels}
            onClick={() => { setDraft({ ...sla, channels: { ...sla.channels, [channel]: {} } }); setChannel(""); }}>
            {t("ff.addChannelBtn")}
          </Button>
          <Button loading={saveM.isPending} disabled={!draft} onClick={() => saveM.mutate()}>{t("ff.save")}</Button>
        </div>
      ) : null}
    </Card>
  );
}
