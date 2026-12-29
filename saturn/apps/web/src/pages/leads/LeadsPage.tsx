import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  LEAD_TRANSITIONS,
  LOST_REASONS,
  createLead,
  getScorecards,
  listLeads,
  moveLead,
  updateLeadDetails,
  type Lead,
  type LeadStage,
} from "../../lib/api/leads";
import { problemMessage } from "../../lib/api/problem-message";
import { useT } from "../../lib/i18n";
import { useCan } from "../../lib/auth/use-can";
import { formatDate, formatNumber, formatRelative } from "../../lib/format";
import { Button, Card, EmptyState, Input, Modal, PageHeader, Select, Skeleton, Tabs, Tag, useToast, ErrorState } from "../../components/ui";

const SOURCES = ["facebook_ad", "instagram_ad", "tiktok_ad", "google", "website", "referral", "returning", "other"];
const toLocalInput = (iso: string | null) => (iso ? iso.slice(0, 16) : "");

/**
 * Sales leads (MR-05 to MR-08, Botopia comparison): record what came from
 * the chat — source, the request, quantity, the next step and its date —
 * move it through the stages, and see each agent's scorecard. Returning
 * customers are flagged and go back to their previous rep; unanswered
 * leads are reassigned automatically.
 */
const CHANNELS = new Set(["whatsapp", "instagram", "facebook", "web", "phone", "email"]);

export function LeadsPage() {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<"leads" | "scorecards">("leads");
  const [channel, setChannel] = useState("whatsapp");
  const [product, setProduct] = useState("");
  const [source, setSource] = useState("");
  const [summary, setSummary] = useState("");
  const [quantity, setQuantity] = useState("");
  const [nextStep, setNextStep] = useState("");
  const [nextStepAt, setNextStepAt] = useState("");
  const [target, setTarget] = useState<Record<string, LeadStage>>({});
  const [orderFor, setOrderFor] = useState<Record<string, string>>({});
  const [reasonFor, setReasonFor] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<Lead | null>(null);
  const canWrite = useCan("orders:write");

  const leadsQuery = useQuery({ queryKey: ["leads"], queryFn: () => listLeads({}), enabled: tab === "leads" });
  const scoreQuery = useQuery({ queryKey: ["lead-scorecards"], queryFn: getScorecards, enabled: tab === "scorecards" });
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["leads"] });

  const create = useMutation({
    mutationFn: () =>
      createLead({
        channel,
        ...(product ? { productInterest: product } : {}),
        ...(source ? { source } : {}),
        ...(summary ? { summary } : {}),
        ...(quantity ? { quantity: Number(quantity) } : {}),
        ...(nextStep ? { nextStep } : {}),
        ...(nextStepAt ? { nextStepAt: new Date(nextStepAt).toISOString() } : {}),
      }),
    onSuccess: () => {
      setProduct("");
      setSummary("");
      setQuantity("");
      setNextStep("");
      setNextStepAt("");
      toast.showToast("success", t("leads.created"));
      refresh();
    },
    onError: (e) => toast.showToast("error", problemMessage(e, t("leads.actionFailed"))),
  });

  const move = useMutation({
    mutationFn: (args: { id: string; to: LeadStage }) =>
      moveLead(args.id, {
        to: args.to,
        ...(args.to === "won" && orderFor[args.id] ? { orderId: orderFor[args.id] } : {}),
        ...(args.to === "lost" ? { lostReason: reasonFor[args.id] ?? LOST_REASONS[0] } : {}),
      }),
    onSuccess: () => {
      toast.showToast("success", t("leads.moved"));
      refresh();
    },
    onError: (e) => toast.showToast("error", problemMessage(e, t("leads.actionFailed"))),
  });

  const overdue = (lead: Lead) => lead.nextStepAt !== null && new Date(lead.nextStepAt).getTime() < Date.now();

  return (
    <div className="space-y-6">
      <PageHeader title={t("leads.title")} description={t("leads.description")} />
      <Tabs
        value={tab}
        onChange={(id) => setTab(id as "leads" | "scorecards")}
        items={[
          { id: "leads", label: t("leads.tabLeads") },
          { id: "scorecards", label: t("leads.tabScorecards") },
        ]}
      />

      {tab === "leads" ? (
        <>
          {canWrite ? <Card className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
            <Select
              label={t("leads.channel")}
              value={channel}
              onChange={(e) => setChannel(e.target.value)}
              options={["whatsapp", "instagram", "facebook", "web", "phone", "email"].map((c) => ({ value: c, label: t(`leads.ch.${c}`) }))}
            />
            <Select
              label={t("leads.source")}
              value={source}
              onChange={(e) => setSource(e.target.value)}
              options={[{ value: "", label: "—" }, ...SOURCES.map((s) => ({ value: s, label: t(`leads.src.${s}`) }))]}
            />
            <Input label={t("leads.product")} value={product} onChange={(e) => setProduct(e.target.value)} />
            <Input label={t("leads.quantity")} type="number" min={1} value={quantity} onChange={(e) => setQuantity(e.target.value)} />
            <div className="sm:col-span-2">
              <Input label={t("leads.summary")} placeholder={t("leads.summaryHint")} value={summary} onChange={(e) => setSummary(e.target.value)} />
            </div>
            <Input label={t("leads.nextStep")} value={nextStep} onChange={(e) => setNextStep(e.target.value)} />
            <Input label={t("leads.nextStepAt")} type="datetime-local" value={nextStepAt} onChange={(e) => setNextStepAt(e.target.value)} />
            <div className="sm:col-span-2 lg:col-span-4">
              <Button loading={create.isPending} onClick={() => create.mutate()}>{t("leads.add")}</Button>
            </div>
          </Card> : null}
          <Card className="overflow-x-auto p-0">
            {leadsQuery.isError && leadsQuery.data === undefined ? (
<ErrorState error={leadsQuery.error} onRetry={() => void leadsQuery.refetch()} />
) : leadsQuery.isLoading ? (
              <Skeleton className="m-4 h-32" />
            ) : (leadsQuery.data?.leads ?? []).length === 0 ? (
              <EmptyState title={t("leads.empty")} />
            ) : (
              <table className="w-full text-start text-body2">
                <thead className="text-ink-600">
                  <tr>
                    <th className="p-3 text-start">{t("leads.col.request")}</th>
                    <th className="p-3 text-start">{t("leads.col.stage")}</th>
                    <th className="p-3 text-start">{t("leads.col.next")}</th>
                    <th className="p-3 text-start">{t("leads.col.move")}</th>
                  </tr>
                </thead>
                <tbody>
                  {(leadsQuery.data?.leads ?? []).map((lead) => {
                    const next = LEAD_TRANSITIONS[lead.stage];
                    const chosen = target[lead.id] ?? next[0];
                    return (
                      <tr key={lead.id} className="border-t border-ink-100 align-top">
                        <td className="p-3">
                          <div className="flex flex-wrap items-center gap-1">
                            <span className="font-semibold">{lead.productInterest ?? lead.summary ?? "—"}</span>
                            {lead.quantity ? <span className="text-ink-500">× {formatNumber(lead.quantity)}</span> : null}
                            {lead.returningCustomer ? <Tag tone="success">{t("leads.returning")}</Tag> : null}
                            {lead.stage === "assigned" && !lead.firstResponseAt ? <Tag tone="warning">{t("leads.unanswered")}</Tag> : null}
                            {lead.reassignCount > 0 ? <Tag tone="alert">{t("leads.reassigned", { n: lead.reassignCount })}</Tag> : null}
                          </div>
                          <div className="text-caption text-ink-500">
                            {CHANNELS.has(lead.channel) ? t(`leads.ch.${lead.channel}`) : lead.channel}
                            {lead.source ? ` · ${t(`leads.src.${lead.source}`)}` : ""} · {formatRelative(lead.createdAt)}
                          </div>
                          {lead.summary && lead.productInterest ? <div className="text-caption text-ink-600">{lead.summary}</div> : null}
                        </td>
                        <td className="p-3">{t(`leads.stage.${lead.stage}`)}</td>
                        <td className="p-3">
                          {lead.nextStep ? <div>{lead.nextStep}</div> : <span className="text-ink-500">—</span>}
                          {lead.nextStepAt ? (
                            <div className={`text-caption ${overdue(lead) ? "font-semibold text-alert" : "text-ink-500"}`}>
                              {formatDate(lead.nextStepAt)}
                            </div>
                          ) : null}
                          {canWrite ? (
                            <button type="button" className="text-caption text-primary underline" onClick={() => setEditing(lead)}>
                              {t("leads.edit")}
                            </button>
                          ) : null}
                        </td>
                        <td className="p-3">
                          {next.length === 0 || !canWrite ? null : (
                            <div className="flex flex-wrap items-center gap-2">
                              <Select
                                label={t("leads.col.move")}
                                hideLabel
                                value={chosen ?? ""}
                                onChange={(e) => setTarget((s) => ({ ...s, [lead.id]: e.target.value as LeadStage }))}
                                options={next.map((s) => ({ value: s, label: t(`leads.stage.${s}`) }))}
                              />
                              {chosen === "won" ? (
                                <Input label={t("leads.orderId")} hideLabel placeholder={t("leads.orderId")} value={orderFor[lead.id] ?? ""} onChange={(e) => setOrderFor((s) => ({ ...s, [lead.id]: e.target.value }))} />
                              ) : null}
                              {chosen === "lost" ? (
                                <Select
                                  label={t("leads.lostReason")}
                                  hideLabel
                                  value={reasonFor[lead.id] ?? LOST_REASONS[0]}
                                  onChange={(e) => setReasonFor((s) => ({ ...s, [lead.id]: e.target.value }))}
                                  options={LOST_REASONS.map((r) => ({ value: r, label: t(`leads.lost.${r}`) }))}
                                />
                              ) : null}
                              <Button size="sm" variant="outlined" loading={move.isPending} onClick={() => chosen && move.mutate({ id: lead.id, to: chosen })}>
                                {t("leads.moveAction")}
                              </Button>
                              {["qualified", "follow_up", "in_contact"].includes(lead.stage) && lead.customerId ? (
                                <Link className="text-caption text-primary underline" to={`/quotes?new=1&leadId=${lead.id}&customerId=${lead.customerId}`}>
                                  {t("leads.makeQuote")}
                                </Link>
                              ) : null}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </Card>
          {editing ? <EditLead lead={editing} onClose={() => setEditing(null)} onSaved={refresh} /> : null}
        </>
      ) : (
        <Card className="p-0">
          {scoreQuery.isError && scoreQuery.data === undefined ? (
<ErrorState error={scoreQuery.error} onRetry={() => void scoreQuery.refetch()} />
) : scoreQuery.isLoading ? (
            <Skeleton className="m-4 h-32" />
          ) : (scoreQuery.data?.scorecards ?? []).length === 0 ? (
            <EmptyState title={t("leads.noScores")} />
          ) : (
            <table className="w-full text-start text-body2">
              <thead className="text-ink-600">
                <tr>
                  <th className="p-3 text-start">{t("leads.col.agent")}</th>
                  <th className="p-3 text-start">{t("leads.col.assigned")}</th>
                  <th className="p-3 text-start">{t("leads.col.won")}</th>
                  <th className="p-3 text-start">{t("leads.col.lost")}</th>
                  <th className="p-3 text-start">{t("leads.col.open")}</th>
                  <th className="p-3 text-start">{t("leads.col.conversion")}</th>
                </tr>
              </thead>
              <tbody>
                {(scoreQuery.data?.scorecards ?? []).map((s) => (
                  <tr key={s.assigneeId} className="border-t border-ink-100">
                    <td className="p-3 font-mono">{s.assigneeId.slice(0, 8)}</td>
                    <td className="p-3">{formatNumber(s.assigned)}</td>
                    <td className="p-3">{formatNumber(s.won)}</td>
                    <td className="p-3">{formatNumber(s.lost)}</td>
                    <td className="p-3">{formatNumber(s.open)}</td>
                    <td className="p-3">{formatNumber(Math.round(s.conversionRate * 100))}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}
    </div>
  );
}

function EditLead({ lead, onClose, onSaved }: { lead: Lead; onClose: () => void; onSaved: () => void }) {
  const t = useT();
  const toast = useToast();
  const [summary, setSummary] = useState(lead.summary ?? "");
  const [nextStep, setNextStep] = useState(lead.nextStep ?? "");
  const [nextStepAt, setNextStepAt] = useState(toLocalInput(lead.nextStepAt));
  const [quantity, setQuantity] = useState(lead.quantity ? String(lead.quantity) : "");
  const save = useMutation({
    mutationFn: () =>
      updateLeadDetails(lead.id, {
        summary: summary || null,
        nextStep: nextStep || null,
        nextStepAt: nextStepAt ? new Date(nextStepAt).toISOString() : null,
        quantity: quantity ? Number(quantity) : null,
      }),
    onSuccess: () => {
      onSaved();
      onClose();
      toast.showToast("success", t("leads.saved"));
    },
    onError: (e) => toast.showToast("error", problemMessage(e, t("leads.actionFailed"))),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={t("leads.edit")}
      footer={
        <>
          <Button variant="outlined" onClick={onClose}>{t("leads.cancel")}</Button>
          <Button loading={save.isPending} onClick={() => save.mutate()}>{t("leads.save")}</Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Input label={t("leads.summary")} value={summary} onChange={(e) => setSummary(e.target.value)} />
        <Input label={t("leads.quantity")} type="number" min={1} value={quantity} onChange={(e) => setQuantity(e.target.value)} />
        <Input label={t("leads.nextStep")} value={nextStep} onChange={(e) => setNextStep(e.target.value)} />
        <Input label={t("leads.nextStepAt")} type="datetime-local" value={nextStepAt} onChange={(e) => setNextStepAt(e.target.value)} />
      </div>
    </Modal>
  );
}
