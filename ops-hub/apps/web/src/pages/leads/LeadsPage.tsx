import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  LEAD_TRANSITIONS,
  LOST_REASONS,
  createLead,
  getScorecards,
  listLeads,
  moveLead,
  type LeadStage,
} from "../../lib/api/leads";
import { problemMessage } from "../../lib/api/problem-message";
import { useT } from "../../lib/i18n";
import { formatNumber } from "../../lib/format";
import { Button, Card, EmptyState, Input, PageHeader, Select, Skeleton, Tabs, useToast } from "../../components/ui";

/**
 * Sales leads (MR-05 to MR-08): create an inquiry, move it through the
 * stages, and see each agent's scorecard.
 */
export function LeadsPage() {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<"leads" | "scorecards">("leads");
  const [channel, setChannel] = useState("whatsapp");
  const [product, setProduct] = useState("");
  const [target, setTarget] = useState<Record<string, LeadStage>>({});
  const [orderFor, setOrderFor] = useState<Record<string, string>>({});
  const [reasonFor, setReasonFor] = useState<Record<string, string>>({});

  const leadsQuery = useQuery({ queryKey: ["leads"], queryFn: () => listLeads({}), enabled: tab === "leads" });
  const scoreQuery = useQuery({ queryKey: ["lead-scorecards"], queryFn: getScorecards, enabled: tab === "scorecards" });

  const create = useMutation({
    mutationFn: () => createLead({ channel, ...(product ? { productInterest: product } : {}) }),
    onSuccess: () => {
      setProduct("");
      toast.showToast("success", t("leads.created"));
      void queryClient.invalidateQueries({ queryKey: ["leads"] });
    },
    onError: (e) => toast.showToast("error", problemMessage(e, t("leads.actionFailed"))),
  });

  const move = useMutation({
    mutationFn: (args: { id: string; to: LeadStage }) =>
      moveLead(args.id, {
        to: args.to,
        ...(args.to === "won" && orderFor[args.id] ? { orderId: orderFor[args.id] } : {}),
        ...(args.to === "lost" && reasonFor[args.id] ? { lostReason: reasonFor[args.id] } : {}),
      }),
    onSuccess: () => {
      toast.showToast("success", t("leads.moved"));
      void queryClient.invalidateQueries({ queryKey: ["leads"] });
    },
    onError: (e) => toast.showToast("error", problemMessage(e, t("leads.actionFailed"))),
  });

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
          <Card className="flex flex-wrap items-end gap-3 p-4">
            <Select
              label={t("leads.channel")}
              value={channel}
              onChange={(e) => setChannel(e.target.value)}
              options={["whatsapp", "instagram", "facebook", "web", "phone", "email"].map((c) => ({ value: c, label: c }))}
            />
            <Input label={t("leads.product")} value={product} onChange={(e) => setProduct(e.target.value)} />
            <Button loading={create.isPending} onClick={() => create.mutate()}>{t("leads.add")}</Button>
          </Card>
          <Card className="p-0">
            {leadsQuery.isLoading ? (
              <Skeleton className="m-4 h-32" />
            ) : (leadsQuery.data?.leads ?? []).length === 0 ? (
              <EmptyState title={t("leads.empty")} />
            ) : (
              <table className="w-full text-start text-body2">
                <thead className="text-ink-600">
                  <tr>
                    <th className="p-3 text-start">{t("leads.col.channel")}</th>
                    <th className="p-3 text-start">{t("leads.col.product")}</th>
                    <th className="p-3 text-start">{t("leads.col.stage")}</th>
                    <th className="p-3 text-start">{t("leads.col.move")}</th>
                  </tr>
                </thead>
                <tbody>
                  {(leadsQuery.data?.leads ?? []).map((lead) => {
                    const next = LEAD_TRANSITIONS[lead.stage];
                    const chosen = target[lead.id] ?? next[0];
                    return (
                      <tr key={lead.id} className="border-t border-ink-100">
                        <td className="p-3">{lead.channel}</td>
                        <td className="p-3">{lead.productInterest ?? "—"}</td>
                        <td className="p-3">{lead.stage}</td>
                        <td className="p-3">
                          {next.length === 0 ? null : (
                            <div className="flex flex-wrap items-center gap-2">
                              <Select
                                label={t("leads.col.move")}
                                hideLabel
                                value={chosen ?? ""}
                                onChange={(e) => setTarget((s) => ({ ...s, [lead.id]: e.target.value as LeadStage }))}
                                options={next.map((s) => ({ value: s, label: s }))}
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
                                  options={LOST_REASONS.map((r) => ({ value: r, label: r }))}
                                />
                              ) : null}
                              <Button size="sm" variant="outlined" loading={move.isPending} onClick={() => chosen && move.mutate({ id: lead.id, to: chosen })}>
                                {t("leads.moveAction")}
                              </Button>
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
        </>
      ) : (
        <Card className="p-0">
          {scoreQuery.isLoading ? (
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
