import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { problemMessage } from "../../lib/api/problem-message";
import {
  PRIORITIES,
  TICKET_STATUSES,
  createTicket,
  getCsMetrics,
  getTicket,
  listTickets,
  replyTicket,
  setTicketPriority,
  setTicketStatus,
} from "../../lib/api/support";
import { useT } from "../../lib/i18n";
import { formatNumber, formatRelative } from "../../lib/format";
import { Button, Card, Drawer, EmptyState, Input, Modal, PageHeader, Skeleton, StatCard, Tag, useToast } from "../../components/ui";

const PRIORITY_TONE = { critical: "alert", high: "warning", normal: "info", low: "neutral" } as const;
const mins = (m: number | null, t: (k: string, p?: Record<string, string | number>) => string) =>
  m === null ? "—" : m < 1 ? t("cs.underMinute") : m >= 120 ? t("cs.hours", { n: formatNumber(Math.round(m / 6) / 10) }) : t("cs.minutes", { n: formatNumber(Math.round(m)) });

/**
 * Customer service desk (Nexus comparison): tickets by SLA with their
 * customer and order, the conversation, replies and internal notes, and the
 * manager numbers (first response, resolution, first-contact resolution).
 */
export function SupportPage() {
  const t = useT();
  const [filter, setFilter] = useState<"active" | "mine" | "resolved" | "all">("active");
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const metrics = useQuery({ queryKey: ["cs-metrics"], queryFn: getCsMetrics, refetchInterval: 60_000 });
  const list = useQuery({
    queryKey: ["tickets", filter],
    queryFn: () =>
      listTickets(filter === "mine" ? { status: "active", mine: true } : filter === "all" ? {} : { status: filter }),
  });
  const m = metrics.data;

  return (
    <div className="space-y-6">
      <PageHeader title={t("cs.title")} description={t("cs.description")} actions={<Button onClick={() => setCreating(true)}>{t("cs.new")}</Button>} />
      <section className="grid gap-3 sm:grid-cols-3 lg:grid-cols-6" aria-label={t("cs.metrics")}>
        <StatCard loading={metrics.isLoading} label={t("cs.backlog")} value={m ? formatNumber(m.backlog) : "—"} />
        <StatCard loading={metrics.isLoading} label={t("cs.breached")} value={m ? formatNumber(m.slaBreached) : "—"}
          hint={m ? t("cs.atRisk", { n: formatNumber(m.slaAtRisk) }) : undefined} />
        <StatCard loading={metrics.isLoading} label={t("cs.oldestWaiting")} value={m ? mins(m.oldestWaitingMinutes, t) : "—"} />
        <StatCard loading={metrics.isLoading} label={t("cs.frt")} value={m ? mins(m.firstResponseMinutes.p50, t) : "—"}
          hint={m ? `P90 ${mins(m.firstResponseMinutes.p90, t)}` : undefined} />
        <StatCard loading={metrics.isLoading} label={t("cs.resolution")} value={m && m.resolutionHours.p50 !== null ? t("cs.hours", { n: formatNumber(m.resolutionHours.p50) }) : "—"}
          hint={m && m.resolutionHours.p90 !== null ? `P90 ${t("cs.hours", { n: formatNumber(m.resolutionHours.p90) })}` : undefined} />
        <StatCard loading={metrics.isLoading} label={t("cs.fcr")} value={m?.firstContactResolutionRate == null ? "—" : `${formatNumber(m.firstContactResolutionRate)}%`} />
      </section>
      <div className="flex flex-wrap gap-2">
        {(["active", "mine", "resolved", "all"] as const).map((f) => (
          <Button key={f} size="sm" variant={filter === f ? "primary" : "outlined"} onClick={() => setFilter(f)}>{t(`cs.filter.${f}`)}</Button>
        ))}
      </div>
      <Card className="p-0">
        {list.isLoading ? <Skeleton className="m-4 h-40" /> : (list.data?.tickets ?? []).length === 0 ? <EmptyState title={t("cs.empty")} /> : (
          <ul className="divide-y divide-ink-200">
            {list.data!.tickets.map((tk) => (
              <li key={tk.id}>
                <button type="button" onClick={() => setOpenId(tk.id)} className="flex w-full flex-wrap items-center justify-between gap-2 p-3 text-start hover:bg-ink-100/60">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Tag tone={PRIORITY_TONE[tk.priority as keyof typeof PRIORITY_TONE] ?? "neutral"}>{t(`cs.priority.${tk.priority}`)}</Tag>
                      <span className="font-semibold">{tk.subject ?? t(`cs.type.${tk.type}`)}</span>
                      {!tk.answered && !["resolved", "closed"].includes(tk.status) ? <Tag tone="warning">{t("cs.unanswered")}</Tag> : null}
                      {tk.breached ? <Tag tone="alert">{t("cs.overSla")}</Tag> : null}
                    </div>
                    <div className="text-caption text-ink-500">
                      {tk.customerName ?? tk.customerPhone ?? t("cs.unknown")}
                      {tk.orderNumber ? ` · ${tk.orderNumber}` : ""} · {formatRelative(tk.createdAt)}
                      {tk.ownerName ? ` · ${tk.ownerName}` : ""}
                    </div>
                  </div>
                  <span className="text-caption text-ink-600">{t(`cs.status.${tk.status}`)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {m && m.agents.length > 0 ? (
        <Card className="p-4">
          <h2 className="mb-2 font-semibold">{t("cs.agents")}</h2>
          <table className="w-full text-body2">
            <thead className="text-ink-600"><tr>
              <th className="p-2 text-start">{t("cs.col.agent")}</th><th className="p-2 text-start">{t("cs.col.handled")}</th>
              <th className="p-2 text-start">{t("cs.col.resolved")}</th><th className="p-2 text-start">{t("cs.frt")}</th>
              <th className="p-2 text-start">{t("cs.col.reopened")}</th></tr></thead>
            <tbody>
              {m.agents.map((a) => (
                <tr key={a.name} className="border-t border-ink-100">
                  <td className="p-2">{a.name}</td><td className="p-2">{formatNumber(a.handled)}</td><td className="p-2">{formatNumber(a.resolved)}</td>
                  <td className="p-2">{mins(a.firstResponseP50Minutes, t)}</td><td className="p-2">{formatNumber(a.reopened)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      ) : null}
      {openId ? <TicketPanel id={openId} onClose={() => setOpenId(null)} /> : null}
      {creating ? <NewTicket onClose={() => setCreating(false)} /> : null}
    </div>
  );
}

function TicketPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [text, setText] = useState("");
  const q = useQuery({ queryKey: ["ticket", id], queryFn: () => getTicket(id) });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["ticket", id] });
    void qc.invalidateQueries({ queryKey: ["tickets"] });
    void qc.invalidateQueries({ queryKey: ["cs-metrics"] });
  };
  const onError = (e: unknown) => showToast("error", problemMessage(e, t("cs.error")));
  const reply = useMutation({ mutationFn: (internal: boolean) => replyTicket(id, text, internal), onSuccess: () => { setText(""); refresh(); }, onError });
  const status = useMutation({ mutationFn: (s: string) => setTicketStatus(id, s), onSuccess: refresh, onError });
  const priority = useMutation({ mutationFn: (p: string) => setTicketPriority(id, p), onSuccess: refresh, onError });
  const tk = q.data;
  return (
    <Drawer open onClose={onClose} title={tk?.subject ?? t("cs.ticket")}>
      {!tk ? <Skeleton className="h-60" /> : (
        <div className="flex flex-col gap-4">
          <div className="text-body2 text-ink-700">
            {tk.customerId ? <Link className="text-info underline" to={`/customers/${tk.customerId}`}>{tk.customerName ?? tk.customerPhone}</Link> : t("cs.unknown")}
            {tk.orderId ? <> · <Link className="text-info underline" to={`/orders/${tk.orderId}`}>{tk.orderNumber}</Link></> : null}
            {tk.reopenedCount > 0 ? ` · ${t("cs.reopenedN", { n: tk.reopenedCount })}` : ""}
          </div>
          <div className="flex flex-wrap gap-2">
            <label className="flex items-center gap-1 text-caption">
              {t("cs.statusLabel")}
              <select value={tk.status} onChange={(e) => status.mutate(e.target.value)} className="h-8 rounded border border-ink-300 bg-surface px-1">
                {TICKET_STATUSES.map((s) => <option key={s} value={s}>{t(`cs.status.${s}`)}</option>)}
              </select>
            </label>
            <label className="flex items-center gap-1 text-caption">
              {t("cs.priorityLabel")}
              <select value={tk.priority} disabled={["resolved", "closed"].includes(tk.status)} onChange={(e) => priority.mutate(e.target.value)} className="h-8 rounded border border-ink-300 bg-surface px-1">
                {PRIORITIES.map((p) => <option key={p} value={p}>{t(`cs.priority.${p}`)}</option>)}
              </select>
            </label>
          </div>
          <ol className="flex flex-col gap-2">
            {tk.messages.map((m) => (
              <li key={m.id} className={`rounded-lg p-2 text-body2 ${m.internal ? "border border-dashed border-warning bg-warning/5" : m.direction === "inbound" ? "bg-ink-100" : "ms-8 bg-primary/10"}`}>
                <div className="whitespace-pre-wrap">{m.body}</div>
                <div className="mt-1 text-caption text-ink-500">
                  {m.internal ? t("cs.internalNote") : m.direction === "inbound" ? t("cs.customer") : t("cs.us")} · {formatRelative(m.createdAt)}
                </div>
              </li>
            ))}
          </ol>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} placeholder={t("cs.replyPlaceholder")}
            className="rounded border border-ink-300 bg-surface p-2 text-body2" />
          <div className="flex flex-wrap gap-2">
            <Button disabled={!text.trim() || reply.isPending} onClick={() => reply.mutate(false)}>{t("cs.sendReply")}</Button>
            <Button variant="outlined" disabled={!text.trim() || reply.isPending} onClick={() => reply.mutate(true)}>{t("cs.addNote")}</Button>
          </div>
        </div>
      )}
    </Drawer>
  );
}

function NewTicket({ onClose }: { onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [type, setType] = useState("general");
  const create = useMutation({
    mutationFn: () => createTicket({ subject, body, type, unknownCustomer: true }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["tickets"] }); showToast("success", t("cs.created")); onClose(); },
    onError: (e) => showToast("error", problemMessage(e, t("cs.error"))),
  });
  return (
    <Modal open onClose={onClose} title={t("cs.new")}
      footer={<><Button variant="outlined" onClick={onClose}>{t("cs.cancel")}</Button><Button loading={create.isPending} disabled={!subject || !body} onClick={() => create.mutate()}>{t("cs.create")}</Button></>}>
      <div className="flex flex-col gap-3">
        <Input label={t("cs.subject")} value={subject} onChange={(e) => setSubject(e.target.value)} />
        <label className="flex flex-col gap-1 text-body2">
          {t("cs.typeLabel")}
          <select value={type} onChange={(e) => setType(e.target.value)} className="h-10 rounded border border-ink-300 bg-surface px-2">
            {["general", "wismo", "delivery_issue", "complaint", "refund_request"].map((x) => <option key={x} value={x}>{t(`cs.type.${x}`)}</option>)}
          </select>
        </label>
        <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={4} placeholder={t("cs.bodyPlaceholder")}
          className="rounded border border-ink-300 bg-surface p-2 text-body2" />
        <p className="text-caption text-ink-500">{t("cs.fromCustomerHint")}</p>
      </div>
    </Modal>
  );
}
