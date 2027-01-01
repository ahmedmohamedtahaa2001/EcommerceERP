import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiFetch } from "../../lib/api/client";
import { listCustomers, type CustomerRecord } from "../../lib/api/customers";
import type { OrderListItem } from "../../lib/api/orders";
import { problemCode, problemMessage } from "../../lib/api/problem-message";
import { listMembers } from "../../lib/api/users";
import { useSession } from "../../lib/auth/store";
import {
  PRIORITIES,
  TICKET_STATUSES,
  assignTicket,
  createTicket,
  listMacros,
  renderMacro,
  getCsMetrics,
  getTicket,
  listTickets,
  replyTicket,
  setTicketPriority,
  setTicketStatus,
} from "../../lib/api/support";
import { useLocale, useT } from "../../lib/i18n";
import { useCan } from "../../lib/auth/use-can";
import { formatNumber, formatRelative } from "../../lib/format";
import { WorkLockBadge, WorkLockControl } from "../../components/work-lock/WorkLockControl";
import { useWorkLocks, type WorkLocks } from "../../lib/work-locks/useWorkLocks";
import { Button, Card, Drawer, EmptyState, ErrorState, Input, Modal, PageHeader, Skeleton, StatCard, Tag, useToast } from "../../components/ui";

const PRIORITY_TONE = { critical: "alert", high: "warning", normal: "info", low: "neutral" } as const;
const mins = (m: number | null, t: (k: string, p?: Record<string, string | number>) => string) =>
  m === null ? "—" : m < 1 ? t("cs.underMinute") : m >= 120 ? t("cs.hours", { n: formatNumber(Math.round(m / 6) / 10) }) : t("cs.minutes", { n: formatNumber(Math.round(m)) });

/**
 * Customer service desk (Nexus comparison): tickets by SLA with their
 * customer and order, the conversation, replies and internal notes, and the
 * manager numbers (first response, resolution, first-contact resolution).
 */
export function SupportPage() {
  const canWrite = useCan("orders:write");
  const t = useT();
  const [filter, setFilter] = useState<"active" | "mine" | "resolved" | "all">("active");
  // The open ticket is in the address, so the Inbox can lead to it.
  const [address, setAddress] = useSearchParams();
  const openId = address.get("ticket");
  const setOpenId = (id: string | null) => setAddress(id ? { ticket: id } : {}, { replace: id === null });
  const [creating, setCreating] = useState(false);
  const [search, setSearch] = useState("");
  const locks = useWorkLocks("ticket");
  const metrics = useQuery({ queryKey: ["cs-metrics"], queryFn: getCsMetrics, refetchInterval: 60_000 });
  const list = useQuery({
    queryKey: ["tickets", filter],
    queryFn: () =>
      listTickets(filter === "mine" ? { status: "active", mine: true } : filter === "all" ? {} : { status: filter }),
  });
  const m = metrics.data;
  const tickets = useMemo(() => {
    const q = search.trim().toLowerCase();
    const all = list.data?.tickets ?? [];
    if (!q) return all;
    return all.filter((tk) =>
      [tk.subject, tk.customerName, tk.customerPhone, tk.orderNumber, tk.ownerName]
        .some((v) => v?.toLowerCase().includes(q)),
    );
  }, [list.data, search]);

  return (
    <div className="space-y-6">
      <PageHeader title={t("cs.title")} description={t("cs.description")} actions={canWrite ? <Button onClick={() => setCreating(true)}>{t("cs.new")}</Button> : undefined} />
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
      <div className="flex flex-wrap items-end gap-2">
        <div className="w-full sm:w-72">
          <Input
            label={t("cs.search")}
            hideLabel
            type="search"
            placeholder={t("cs.searchPlaceholder")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        {(["active", "mine", "resolved", "all"] as const).map((f) => (
          <Button key={f} size="sm" variant={filter === f ? "primary" : "outlined"} onClick={() => setFilter(f)}>{t(`cs.filter.${f}`)}</Button>
        ))}
      </div>
      <Card className="p-0">
        {list.isLoading ? <Skeleton className="m-4 h-40" /> : list.isError ? (
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        ) : tickets.length === 0 ? (
          <EmptyState title={search.trim() ? t("cs.noMatch") : t("cs.empty")} />
        ) : (
          <ul className="divide-y divide-ink-200">
            {tickets.map((tk) => (
              <li key={tk.id}>
                <button type="button" onClick={() => setOpenId(tk.id)} className="flex w-full flex-wrap items-center justify-between gap-2 p-3 text-start hover:bg-ink-100/60">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Tag tone={PRIORITY_TONE[tk.priority as keyof typeof PRIORITY_TONE] ?? "neutral"}>{t(`cs.priority.${tk.priority}`)}</Tag>
                      <span className="font-semibold">{tk.subject ?? t(`cs.type.${tk.type}`)}</span>
                      {!tk.answered && !["resolved", "closed"].includes(tk.status) ? <Tag tone="warning">{t("cs.unanswered")}</Tag> : null}
                      {tk.breached ? <Tag tone="alert">{t("cs.overSla")}</Tag> : null}
                      <WorkLockBadge locks={locks} id={tk.id} />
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
          <div className="overflow-x-auto">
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
          </div>
        </Card>
      ) : null}
      {openId ? <TicketPanel id={openId} locks={locks} onClose={() => setOpenId(null)} /> : null}
      {creating ? <NewTicket onClose={() => setCreating(false)} /> : null}
    </div>
  );
}

function TicketPanel({ id, locks, onClose }: { id: string; locks: WorkLocks; onClose: () => void }) {
  const t = useT();
  const { locale } = useLocale();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const { session } = useSession();
  const me = session?.user.id ?? null;
  const canChat = useCan("customers:read");
  const mayAnswer = useCan("customers:write");
  const canSeeTeam = (session?.user.permissions ?? []).includes("users:read");
  const [text, setText] = useState("");
  // Opening a ticket is working on it: claim it (unless someone else has it), let go on close.
  const { claim, release } = locks;
  useEffect(() => {
    void claim(id, { quiet: true });
    return () => release(id);
  }, [id, claim, release]);
  const blocked = locks.lockedByOther(id) !== undefined;
  const q = useQuery({ queryKey: ["ticket", id], queryFn: () => getTicket(id) });
  const team = useQuery({ queryKey: ["team-members"], queryFn: listMembers, enabled: canSeeTeam, staleTime: 300_000 });
  const macros = useQuery({ queryKey: ["macros"], queryFn: listMacros, staleTime: 300_000 });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["ticket", id] });
    void qc.invalidateQueries({ queryKey: ["tickets"] });
    void qc.invalidateQueries({ queryKey: ["cs-metrics"] });
  };
  const onError = (e: unknown) => { showToast("error", problemMessage(e, t("cs.error"))); if (problemCode(e) === "answered-meanwhile") refresh(); };
  // One key for one reply: when the server's answer got lost, pressing again does not send it twice.
  const key = useRef({ text: "", id: "" });
  const reply = useMutation({ networkMode: "always", mutationFn: (how: "send" | "record" | "note") => {
    const what = `${how} ${text}`;
    if (key.current.text !== what) key.current = { text: what, id: crypto.randomUUID() };
    return replyTicket(id, text, how === "note", key.current.id, how === "record" ? { recordOnly: true } : q.data?.chat ? { seen: q.data.chat.seen } : {});
  }, onSuccess: (saved, how) => {
    key.current = { text: "", id: "" };
    setText("");
    refresh();
    if (how !== "send" || saved.sent) return;
    showToast("warning", t(saved.state === "uncertain" || saved.state === "sending" ? "cs.sentUnclear" : saved.state === "failed" ? "cs.sendFailed" : "cs.savedNotSent"));
  }, onError });
  // Status and priority changes can be undone from their toast.
  const undoable = (label: string, undo: () => Promise<unknown>) => {
    refresh();
    showToast("success", label, {
      action: {
        label: t("toast.undo"),
        onClick: () => void undo().then(() => { showToast("success", t("toast.undone")); refresh(); }).catch(onError),
      },
    });
  };
  const status = useMutation({
    mutationFn: (s: string) => setTicketStatus(id, s),
    onSuccess: (_r, s) => {
      const before = q.data?.status;
      undoable(t("cs.statusChanged", { status: t(`cs.status.${s}`) }), () => (before ? setTicketStatus(id, before) : Promise.resolve()));
    },
    onError,
  });
  const priority = useMutation({
    mutationFn: (p: string) => setTicketPriority(id, p),
    onSuccess: (_r, p) => {
      const before = q.data?.priority;
      undoable(t("cs.priorityChanged", { priority: t(`cs.priority.${p}`) }), () => (before ? setTicketPriority(id, before) : Promise.resolve()));
    },
    onError,
  });
  const assign = useMutation({
    mutationFn: (ownerId: string) => assignTicket(id, ownerId),
    onSuccess: () => { showToast("success", t("cs.assigned")); refresh(); },
    onError,
  });
  const applyMacro = async (key: string) => {
    const macro = macros.data?.macros.find((m) => m.key === key);
    if (!macro) return;
    try {
      const r = await renderMacro(key, locale === "ar" ? "ar" : "en", q.data?.orderNumber ?? undefined);
      setText((prev) => (prev ? `${prev}\n${r.text}` : r.text));
    } catch {
      // A variable the ticket can't fill: insert the template to edit by hand.
      const template = locale === "ar" ? macro.ar : macro.en;
      setText((prev) => (prev ? `${prev}\n${template}` : template));
    }
  };
  const tk = q.data;
  // Without the right to answer customers, a reply can only be written down.
  const canSend = (tk?.canSend ?? false) && mayAnswer;
  const closed = tk ? ["resolved", "closed"].includes(tk.status) : false;
  const members = (team.data?.members ?? []).filter((m) => m.active);
  return (
    <Drawer open onClose={onClose} title={tk?.subject ?? t("cs.ticket")}>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !tk ? <Skeleton className="h-60" /> : (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <WorkLockControl locks={locks} id={id} showStart={false} />
            {blocked ? <p className="text-caption text-ink-600">{t("lock.blocked")}</p> : null}
          </div>
          <div className="text-body2 text-ink-700">
            {tk.customerId ? <Link className="text-primary underline" to={`/customers/${tk.customerId}`}>{tk.customerName ?? tk.customerPhone}</Link> : t("cs.unknown")}
            {tk.orderId ? <> · <Link className="text-primary underline" to={`/orders/${tk.orderId}`}>{tk.orderNumber}</Link></> : null}
            {tk.reopenedCount > 0 ? ` · ${t("cs.reopenedN", { n: tk.reopenedCount })}` : ""}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1 text-caption">
              {t("cs.statusLabel")}
              <select value={tk.status} disabled={blocked} onChange={(e) => status.mutate(e.target.value)} className="h-8 rounded border border-ink-300 bg-surface px-1">
                {TICKET_STATUSES.map((s) => <option key={s} value={s}>{t(`cs.status.${s}`)}</option>)}
              </select>
            </label>
            <label className="flex items-center gap-1 text-caption">
              {t("cs.priorityLabel")}
              <select value={tk.priority} disabled={closed || blocked} onChange={(e) => priority.mutate(e.target.value)} className="h-8 rounded border border-ink-300 bg-surface px-1">
                {PRIORITIES.map((p) => <option key={p} value={p}>{t(`cs.priority.${p}`)}</option>)}
              </select>
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-2 rounded-lg bg-ink-100/60 p-2 text-body2">
            <span className="text-ink-700">
              {t("cs.owner")}: <span className="font-semibold text-ink-900">{tk.ownerName ?? t("cs.unassigned")}</span>
            </span>
            {me && tk.ownerId !== me && !closed && !blocked ? (
              <Button size="sm" variant="outlined" loading={assign.isPending} onClick={() => assign.mutate(me)}>{t("cs.assignToMe")}</Button>
            ) : null}
            {canSeeTeam && members.length > 0 && !closed && !blocked ? (
              <label className="flex items-center gap-1 text-caption">
                {t("cs.assignTo")}
                <select
                  value=""
                  onChange={(e) => e.target.value && assign.mutate(e.target.value)}
                  className="h-8 rounded border border-ink-300 bg-surface px-1"
                >
                  <option value="" disabled>{t("form.choose")}</option>
                  {members.map((m) => (
                    <option key={m.userId} value={m.userId}>{m.fullName ?? m.email}</option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>
          <ol className="flex flex-col gap-2">
            {tk.messages.map((m) => (
              <li key={m.id} className={`rounded-lg p-2 text-body2 ${m.internal ? "border border-dashed border-warning bg-warning/5" : m.direction === "inbound" ? "bg-ink-100" : "ms-8 bg-primary/10"}`}>
                <div className="whitespace-pre-wrap break-anywhere">{m.body}</div>
                <div className="mt-1 text-caption text-ink-500">
                  {m.internal ? t("cs.internalNote") : m.direction === "inbound" ? t("cs.customer") : t("cs.us")} · {formatRelative(m.createdAt)}
                  {m.state ? <> · <span className={m.state === "failed" || m.state === "uncertain" ? "font-semibold text-alert-dark" : ""}>{t(m.state === "failed" ? "inbox.notArrived" : m.state === "uncertain" ? "inbox.fail.uncertain" : `inbox.state.${m.state}`)}</span></> : null}
                  {m.conversationId && canChat ? <> · <Link className="text-primary underline" to={`/inbox?view=all&c=${m.conversationId}`}>{t("inbox.openChat")}</Link></> : null}
                </div>
              </li>
            ))}
          </ol>
          {tk.chat && tk.chat.waiting.length > 0 && canChat ? (
            <section className="rounded-lg border border-hue-amber/40 bg-hue-amber-subtle p-3 text-body2 text-ink-900">
              <h3 className="text-caption font-semibold text-hue-amber">{t("cs.chatWaits")}</h3>
              <ul className="mt-1 space-y-1">{tk.chat.waiting.map((w) => <li key={w.id} dir="auto" className="whitespace-pre-wrap break-anywhere">{w.text ?? t(`inbox.kind.${w.kind}`)}</li>)}</ul>
              <Link className="text-caption text-primary underline" to={`/inbox?view=all&c=${tk.chat.id}`}>{t("inbox.openChat")}</Link>
            </section>
          ) : null}
          {(macros.data?.macros ?? []).length > 0 ? (
            <label className="flex flex-col gap-1 text-caption text-ink-700">
              {t("cs.savedReplies")}
              <select value="" onChange={(e) => void applyMacro(e.target.value)} className="h-9 rounded border border-ink-300 bg-surface px-2 text-body2">
                <option value="" disabled>{t("cs.pickSavedReply")}</option>
                {macros.data!.macros.map((m) => <option key={m.key} value={m.key}>{m.name}</option>)}
              </select>
            </label>
          ) : null}
          <label htmlFor={`reply-${id}`} className="sr-only">{t("cs.replyPlaceholder")}</label>
          <textarea id={`reply-${id}`} value={text} disabled={blocked} onChange={(e) => setText(e.target.value)} rows={3} placeholder={t("cs.replyPlaceholder")}
            className="rounded border border-ink-300 bg-surface p-2 text-body2" />
          <div className="flex flex-wrap gap-2">
            <Button disabled={blocked || !text.trim() || reply.isPending} onClick={() => reply.mutate(canSend ? "send" : "record")}>{t(canSend ? "cs.sendWhatsapp" : "cs.sendReply")}</Button>
            {canSend ? <Button variant="outlined" disabled={blocked || !text.trim() || reply.isPending} onClick={() => reply.mutate("record")}>{t("cs.recordOnly")}</Button> : null}
            <Button variant="outlined" disabled={blocked || !text.trim() || reply.isPending} onClick={() => reply.mutate("note")}>{t("cs.addNote")}</Button>
          </div>
          <p className="text-caption text-ink-700">{t(canSend ? "cs.sentHint" : "cs.notSentHint")}</p>
        </div>
      )}
    </Drawer>
  );
}

export interface TicketPrefill {
  orderId?: string;
  orderNumber?: string;
  customerId?: string;
  customerName?: string | null;
}

/** Looks up an order by its number (e.g. #1012) in this business. */
async function findOrder(orderNumber: string): Promise<OrderListItem | null> {
  const r = await apiFetch<{ orders: OrderListItem[] }>("/v1/orders", {
    searchParams: { orderNumber: orderNumber.trim().toUpperCase(), limit: 1 },
  });
  return r.orders[0] ?? null;
}

/**
 * New ticket, linked to its customer and order whenever they're known: pick
 * the customer by name or phone, and/or type the order number (its customer
 * is used when none is picked). Opened from an order page, both are filled in.
 */
export function NewTicket({ onClose, prefill }: { onClose: () => void; prefill?: TicketPrefill }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [subject, setSubject] = useState(prefill?.orderNumber ? t("cs.aboutOrder", { order: prefill.orderNumber }) : "");
  const [body, setBody] = useState("");
  const [type, setType] = useState("general");
  const [customerQuery, setCustomerQuery] = useState("");
  const [customer, setCustomer] = useState<Pick<CustomerRecord, "id" | "fullName" | "phone"> | null>(
    prefill?.customerId ? { id: prefill.customerId, fullName: prefill.customerName ?? null, phone: "" } : null,
  );
  const [orderNumber, setOrderNumber] = useState(prefill?.orderNumber ?? "");
  const matches = useQuery({
    queryKey: ["customer-search", customerQuery.trim()],
    queryFn: () => listCustomers({ q: customerQuery.trim() }),
    enabled: customer === null && customerQuery.trim().length >= 2,
    staleTime: 30_000,
  });
  const create = useMutation({
    mutationFn: async () => {
      let orderId = prefill?.orderNumber === orderNumber ? prefill?.orderId : undefined;
      let customerId = customer?.id;
      if (orderNumber.trim() && !orderId) {
        const order = await findOrder(orderNumber);
        if (!order) throw new Error("order-not-found");
        orderId = order.id;
        customerId ??= order.customerId;
      }
      return createTicket({
        subject,
        body,
        type,
        ...(customerId ? { customerId } : { unknownCustomer: true }),
        ...(orderId ? { orderId } : {}),
      });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["tickets"] });
      showToast("success", t("cs.created"));
      onClose();
    },
    onError: (e) =>
      showToast("error", e instanceof Error && e.message === "order-not-found" ? t("cs.orderNotFound", { order: orderNumber }) : problemMessage(e, t("cs.error"))),
  });
  return (
    <Modal open onClose={onClose} title={t("cs.new")}
      footer={<><Button variant="outlined" onClick={onClose}>{t("cs.cancel")}</Button><Button loading={create.isPending} disabled={!subject.trim() || !body.trim()} onClick={() => create.mutate()}>{t("cs.create")}</Button></>}>
      <div className="flex flex-col gap-3">
        <Input label={t("cs.subject")} value={subject} onChange={(e) => setSubject(e.target.value)} />
        <div className="flex flex-col gap-1 text-body2">
          <span className="font-semibold text-ink-800">{t("cs.customerLabel")}</span>
          {customer ? (
            <div className="flex items-center justify-between gap-2 rounded border border-ink-300 bg-ink-100/60 px-3 py-2">
              <span>{customer.fullName ?? customer.phone}{customer.phone && customer.fullName ? ` · ${customer.phone}` : ""}</span>
              <Button size="sm" variant="ghost" onClick={() => setCustomer(null)}>{t("cs.change")}</Button>
            </div>
          ) : (
            <>
              <Input label={t("cs.customerLabel")} hideLabel type="search" placeholder={t("cs.customerSearch")} value={customerQuery} onChange={(e) => setCustomerQuery(e.target.value)} />
              {(matches.data?.customers ?? []).length > 0 ? (
                <ul className="max-h-40 overflow-y-auto rounded border border-ink-200" aria-label={t("cs.customerLabel")}>
                  {matches.data!.customers.slice(0, 8).map((c) => (
                    <li key={c.id}>
                      <button type="button" className="w-full px-3 py-2 text-start hover:bg-ink-100" onClick={() => setCustomer(c)}>
                        {c.fullName ?? c.phone} <span className="text-caption text-ink-500" dir="ltr">{c.phone}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : customerQuery.trim().length >= 2 && matches.isSuccess ? (
                <p className="text-caption text-ink-500">{t("cs.noCustomer")}</p>
              ) : null}
            </>
          )}
        </div>
        <Input label={t("cs.orderLabel")} placeholder="#1012" value={orderNumber} onChange={(e) => setOrderNumber(e.target.value)} />
        <label className="flex flex-col gap-1 text-body2">
          {t("cs.typeLabel")}
          <select value={type} onChange={(e) => setType(e.target.value)} className="h-10 rounded border border-ink-300 bg-surface px-2">
            {["general", "wismo", "delivery_issue", "complaint", "refund_request"].map((x) => <option key={x} value={x}>{t(`cs.type.${x}`)}</option>)}
          </select>
        </label>
        <label htmlFor="new-ticket-body" className="sr-only">{t("cs.bodyPlaceholder")}</label>
        <textarea id="new-ticket-body" value={body} onChange={(e) => setBody(e.target.value)} rows={4} placeholder={t("cs.bodyPlaceholder")}
          className="rounded border border-ink-300 bg-surface p-2 text-body2" />
        <p className="text-caption text-ink-500">{customer || orderNumber.trim() ? t("cs.linkedHint") : t("cs.fromCustomerHint")}</p>
      </div>
    </Modal>
  );
}
