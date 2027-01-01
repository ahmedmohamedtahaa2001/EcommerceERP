import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { TICKET_TYPES } from "@saturn/contracts";

import { PhoneLink } from "../../components/PhoneLink";
import { Button, HUE, Input, Modal, Select, StatusPill, Tag, useToast } from "../../components/ui";
import { linkConversation, ticketFromConversation, type ConversationDetail } from "../../lib/api/conversations";
import { problemMessage } from "../../lib/api/problem-message";
import { useCan } from "../../lib/auth/use-can";
import { formatMoney, formatNumber, formatRelative } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { CustomerPicker } from "./CustomerPicker";
import { nameOf } from "./words";

/** Who writes, what they ordered, and what is open for them. */
export function CustomerCard({ chat }: { chat: ConversationDetail }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const canWrite = useCan("customers:write");
  const canOrders = useCan("orders:read");
  const canTicket = useCan("orders:write");
  const [picking, setPicking] = useState(false);
  const [ticket, setTicket] = useState(false);
  const link = useMutation({
    mutationFn: (to: string | null) => linkConversation(chat.id, to),
    onSuccess: () => { setPicking(false); showToast("success", t("inbox.linked")); void qc.invalidateQueries({ queryKey: ["conversations"] }); },
    onError: (e) => showToast("error", problemMessage(e, t("inbox.error"))),
  });
  const tiles = [["green", "inbox.orders", chat.totals.orders], ["blue", "inbox.delivered", chat.totals.delivered]] as const;
  return (
    <div className="space-y-5">
      <div className="space-y-1.5">
        <h3 className="text-subtitle1 font-semibold text-ink-900"><bdi>{nameOf(chat, t)}</bdi></h3>
        {chat.contactPhone ? <PhoneLink phone={chat.contactPhone} /> : <p className="text-body2 text-ink-600">{t("inbox.noNumberShort")}</p>}
        {chat.contactName && chat.customerName && chat.contactName !== chat.customerName ? <p className="text-caption text-ink-600">{t("inbox.onWhatsapp", { name: chat.contactName })}</p> : null}
        {chat.noOffers ? <Tag tone="warning">{t("inbox.noOffers")}</Tag> : null}
      </div>

      {chat.customerId && !canOrders ? null : chat.customerId ? (
        <>
          <dl className="grid grid-cols-2 gap-2">
            {tiles.map(([hue, key, n]) => (
              <div key={key} className={`rounded-lg p-3 ${HUE[hue].tint}`}>
                <dt className={`text-caption ${HUE[hue].text}`}>{t(key)}</dt><dd className="text-subtitle1 font-bold tabular-nums text-ink-900">{formatNumber(n)}</dd>
              </div>
            ))}
          </dl>
          {chat.orders.length > 0 ? (
            <section>
              <h4 className="mb-1.5 text-body2 font-semibold text-ink-800">{t("inbox.lastOrders")}</h4>
              <ul className="divide-y divide-ink-100 rounded-lg border border-ink-200">
                {chat.orders.map((o) => {
                  const line = <><span className="flex items-center justify-between gap-2"><bdi dir="ltr" className="font-mono font-semibold text-ink-900">{o.number}</bdi><StatusPill kind={{ type: "order", status: o.status }} /></span>
                    <span className="flex justify-between gap-2 text-caption text-ink-600"><span>{formatMoney(o.totalMinor, o.currency)}</span><span>{formatRelative(o.createdAt)}</span></span></>;
                  return <li key={o.id}>{canOrders ? <Link to={`/orders/${o.id}`} className="block space-y-1 px-3 py-2 text-body2 transition-colors hover:bg-surface-hover">{line}</Link> : <div className="space-y-1 px-3 py-2 text-body2">{line}</div>}</li>;
                })}
              </ul>
            </section>
          ) : null}
        </>
      ) : <p className="rounded-lg bg-hue-amber-subtle p-3 text-body2 text-ink-800">{t("inbox.unknown")}</p>}

      {chat.tickets.length > 0 ? (
        <section>
          <h4 className="mb-1.5 text-body2 font-semibold text-ink-800">{t("inbox.openTickets")}</h4>
          <ul className="space-y-1.5">
            {chat.tickets.map((k) => {
              const line = <><bdi className="block truncate font-medium text-ink-900">{k.subject ?? t(`fl.ticket.${k.type}`)}</bdi><span className="text-caption text-ink-600">{formatRelative(k.createdAt)}</span></>;
              return <li key={k.id}>{canOrders ? <Link to={`/support?ticket=${k.id}`} className="block rounded-lg border border-hue-rose/30 px-3 py-2 text-body2 transition-colors hover:bg-hue-rose-subtle">{line}</Link> : <div className="rounded-lg border border-ink-200 px-3 py-2 text-body2">{line}</div>}</li>;
            })}
          </ul>
        </section>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {chat.customerId ? <Link to={`/customers/${chat.customerId}`} className="inline-flex h-8 items-center rounded-pill border border-ink-400 px-3.5 text-[13px] font-medium text-ink-900 transition-colors hover:border-ink-900">{t("inbox.profile")}</Link> : null}
        {canWrite && canTicket ? <Button size="sm" variant="outlined" onClick={() => setTicket(true)}>{t("inbox.ticket")}</Button> : null}
        {canWrite ? <Button size="sm" variant="ghost" onClick={() => setPicking(true)}>{t(chat.customerId ? "inbox.otherCustomer" : "inbox.linkCustomer")}</Button> : null}
      </div>

      {picking ? (
        <Modal open onClose={() => setPicking(false)} title={t("inbox.linkCustomer")}>
          <div className="space-y-4">
            <p className="text-body2 text-ink-700">{t("inbox.linkHint")}</p>
            <CustomerPicker label={t("inbox.customer")} onPick={(c) => { if (!link.isPending) link.mutate(c.id); }} />
            {chat.customerId ? <Button size="sm" variant="danger-outlined" loading={link.isPending} onClick={() => link.mutate(null)}>{t("inbox.unlink")}</Button> : null}
          </div>
        </Modal>
      ) : null}
      {ticket ? <TicketDialog chat={chat} onClose={() => setTicket(false)} /> : null}
    </div>
  );
}

function TicketDialog({ chat, onClose }: { chat: ConversationDetail; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [requestId] = useState(() => crypto.randomUUID());
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [type, setType] = useState<string>("general");
  const make = useMutation({
    mutationFn: () => ticketFromConversation(chat.id, { requestId, type, subject: subject.trim(), ...(body.trim() ? { body: body.trim() } : {}) }),
    onSuccess: () => { showToast("success", t("inbox.ticket.made")); void qc.invalidateQueries({ queryKey: ["conversations"] }); void qc.invalidateQueries({ queryKey: ["tickets"] }); onClose(); },
    onError: (e) => showToast("error", problemMessage(e, t("inbox.error"))),
  });
  return (
    <Modal open onClose={onClose} title={t("inbox.ticket")} footer={<><Button variant="outlined" onClick={onClose}>{t("inbox.cancel")}</Button><Button loading={make.isPending} disabled={!subject.trim()} onClick={() => make.mutate()}>{t("inbox.ticket.make")}</Button></>}>
      <div className="space-y-3">
        <Input label={t("fl.ticket.title")} dir="auto" value={subject} maxLength={200} onChange={(e) => setSubject(e.target.value)} />
        <Select label={t("fl.ticket.type")} value={type} onChange={(e) => setType(e.target.value)} options={TICKET_TYPES.map((x) => ({ value: x, label: t(`fl.ticket.${x}`) }))} />
        <label className="block space-y-1 text-body2"><span className="font-semibold text-ink-800">{t("fl.ticket.text")}</span>
          <textarea dir="auto" rows={4} maxLength={4000} value={body} onChange={(e) => setBody(e.target.value)} className="block w-full rounded-md border border-ink-300 bg-surface p-2.5 text-ink-900" />
        </label>
      </div>
    </Modal>
  );
}
