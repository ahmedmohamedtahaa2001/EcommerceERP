import { PhoneLink } from "../../components/PhoneLink";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";

import { listCalls, recordCall, type BuyerRecord, type CallInput, type QueueRow } from "../../lib/api/call-queue";
import { replyConfirmation, sendConfirmation } from "../../lib/api/finance";
import { problemMessage } from "../../lib/api/problem-message";
import { CALL_RESULTS, type CallResult, type CancelReason } from "../../lib/call-queue";
import { formatDayAndTime, formatMoney, formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import type { WorkLocks } from "../../lib/work-locks/useWorkLocks";
import { CancelReasonSelect } from "../../components/cancel-reason/CancelReasonSelect";
import { WorkLockControl } from "../../components/work-lock/WorkLockControl";
import { Button, Drawer, Input, Skeleton, Tag, useToast } from "../../components/ui";
import { readDraft, sentAs, writeDraft } from "./call-draft";
import { atHour, localInput } from "./call-times";
import { DueAmount } from "./DueAmount";

/**
 * One customer: who they are, what was said before, and how this call ended.
 * Opening it tells colleagues that this person is on it.
 */
export function CallDrawer({ row, me, locks, canWrite, onClose, onSaved, onOther }: {
  row: QueueRow;
  me: string;
  locks: WorkLocks;
  canWrite: boolean;
  onClose: () => void;
  /** `next`: the person asked for the next customer too. */
  onSaved: (next: boolean, result?: CallResult) => void;
  /** Open another waiting order of this customer. */
  onOther: (taskId: string) => void;
}) {
  const t = useT();
  const { showToast } = useToast();
  // A refresh in the middle of a call brings back what was typed.
  const [draft] = useState(() => readDraft(sessionStorage, me, row.taskId, row.attempts));
  const [result, setResult] = useState<CallResult | null>(draft.result);
  const [note, setNote] = useState(draft.note);
  const [reason, setReason] = useState<CancelReason | "">(draft.reason);
  const [when, setWhen] = useState(draft.when);
  const [reply, setReply] = useState("");
  const history = useQuery({ queryKey: ["calls", row.taskId], queryFn: () => listCalls(row.taskId) });
  const moment = (iso: string) => t("orders.placedAt", formatDayAndTime(iso));
  const onError = (e: unknown) => showToast("error", problemMessage(e, t("call.error")));

  const { claim, release } = locks;
  useEffect(() => {
    if (!canWrite) return undefined;
    void claim(row.taskId, { quiet: true });
    return () => release(row.taskId);
  }, [row.taskId, canWrite, claim, release]);

  // The same answer sent again (a lost connection) keeps its id, so it is saved once.
  const last = useRef(draft.sent);
  const forget = useRef(false);
  useEffect(() => {
    if (!forget.current) writeDraft(sessionStorage, me, row.taskId, row.attempts, { result, note, reason, when, sent: last.current });
  }, [me, row.taskId, row.attempts, result, note, reason, when]);
  const done = () => { forget.current = true; writeDraft(sessionStorage, me, row.taskId, row.attempts, null); };
  const save = useMutation({
    mutationFn: (_next: boolean) => {
      const input: Omit<CallInput, "requestId"> = {
        result: result!,
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(result === "call_back" ? { callbackAt: new Date(when).toISOString() } : {}),
        ...(result === "cancelled" && reason ? { cancelReason: reason } : {}),
      };
      const key = JSON.stringify(input);
      last.current = sentAs(last.current, key, Date.now(), () => crypto.randomUUID());
      writeDraft(sessionStorage, me, row.taskId, row.attempts, { result, note, reason, when, sent: last.current });
      return recordCall(row.taskId, { ...input, requestId: last.current.id });
    },
    onSuccess: (saved, next) => {
      done();
      if (saved.cancellation && saved.cancellation.status !== "done") {
        showToast("warning", t(`cancel.saved.${saved.cancellation.status}`));
        return onSaved(next, result!);
      }
      showToast("success",
        result === "confirmed" || result === "cancelled" ? t(`call.saved.${result}`, { order: row.orderNumber })
          : saved.nextCallAt ? t("call.saved.next", { when: moment(saved.nextCallAt) }) : t("call.saved.decide"));
      onSaved(next, result!);
    },
    onError,
  });
  const send = useMutation({
    mutationFn: () => sendConfirmation(row.taskId),
    onSuccess: (r) => (r.channel === "simulated" ? showToast("warning", t("confirm.simulated")) : showToast("success", t("confirm.sent", { order: row.orderNumber }))),
    onError,
  });
  const answer = useMutation({
    mutationFn: () => replyConfirmation(row.taskId, reply),
    onSuccess: (r) => {
      if (!r.understood) return showToast("warning", t("confirm.notUnderstood"));
      done();
      showToast("success", t(`confirm.done.${r.outcome}`, { order: row.orderNumber }));
      onSaved(false);
    },
    onError,
  });

  const blocked = locks.lockedByOther(row.taskId) !== undefined;
  const busy = save.isPending || send.isPending || answer.isPending;
  const needsNote = result === "changed" || (result === "cancelled" && reason === "other");
  const ready = result !== null && !blocked && !busy
    && (!needsNote || note.trim() !== "") && (result !== "cancelled" || reason !== "")
    && (result !== "call_back" || (when !== "" && new Date(when).getTime() > Date.now()));

  // Nothing typed is lost by a stray click, and a call being saved is waited for.
  const leave = (go: () => void) => {
    if (save.isPending) return;
    if ((note.trim() !== "" || reply.trim() !== "") && !window.confirm(t("call.discard"))) return;
    writeDraft(sessionStorage, me, row.taskId, row.attempts, null);
    go();
  };

  // 1 to 8 choose how the call ended. Saving always stays a click.
  useEffect(() => {
    if (!canWrite || blocked || busy) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || (e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable]"))) return;
      const chosen = CALL_RESULTS[Number(/^(?:Digit|Numpad)([1-8])$/.exec(e.code)?.[1]) - 1];
      if (chosen && !(chosen === "confirmed" && row.orderStatus !== "validated")) setResult(chosen);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canWrite, blocked, busy, row.orderStatus]);

  return (
    <Drawer
      open
      onClose={() => leave(onClose)}
      title={t("call.title", { order: row.orderNumber })}
      footer={canWrite ? (
        <>
          <Button variant="outlined" disabled={!ready} loading={save.isPending && !save.variables} onClick={() => save.mutate(false)}>{t("call.save")}</Button>
          <Button disabled={!ready} loading={save.isPending && save.variables} onClick={() => save.mutate(true)}>{t("call.saveNext")}</Button>
        </>
      ) : undefined}
    >
      <div className="space-y-5">
        <WorkLockControl locks={locks} id={row.taskId} showStart={false} />

        <section className="space-y-1">
          <p className="text-subtitle1 font-semibold text-ink-900">{row.customerName ?? "—"}</p>
          {row.phone ? (
            <PhoneLink phone={row.phone} className="inline-block text-subtitle1" />
          ) : <p className="text-ink-600">{t("call.phoneHidden")}</p>}
          {row.otherPhones.map((p) => (
            <p key={p.phone} className="text-caption text-ink-600">
              {p.label ?? t("call.otherPhone")}: <PhoneLink phone={p.phone} />
            </p>
          ))}
          <p>{row.city ? `${row.city} · ` : null}<DueAmount row={row} /></p>
          <p className="text-caption text-ink-600">{t("call.placed")} {moment(row.createdAt)} · <Link className="text-primary hover:underline" to={`/orders/${encodeURIComponent(row.orderId)}`}>{t("call.order")}</Link></p>
          {row.shippingMinor > 0 ? <p className="text-caption text-ink-600">{t("call.delivery", { fee: formatMoney(row.shippingMinor, row.currency), total: formatMoney(row.totalMinor, row.currency) })}</p> : null}
          {row.tags.length > 0 ? <div className="flex flex-wrap gap-1">{row.tags.map((x) => <Tag key={x.name} tone={x.tone}>{x.name}</Tag>)}</div> : null}
        </section>

        {row.alsoWaiting.length > 0 ? (
          <section className="rounded border border-info p-3">
            <h3 className="font-semibold text-ink-900">{t("call.also")}</h3>
            <p className="text-caption text-ink-600">{t("call.also.hint")}</p>
            <ul className="mt-2 space-y-1">
              {row.alsoWaiting.map((o) => (
                <li key={o.taskId} className="flex flex-wrap items-center justify-between gap-2">
                  <span><span className="font-mono">{o.orderNumber}</span>{o.assignedTo && o.assignedTo !== me ? <span className="text-caption text-ink-600"> · {o.assignedName ?? "—"}</span> : null}</span>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => leave(() => onOther(o.taskId))}>{t("call.also.open")}</Button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {row.notes.length > 0 ? (
          <section>
            <h3 className="mb-1 font-semibold text-ink-900">{t("call.notes")}</h3>
            <ul className="space-y-2">
              {row.notes.map((x, n) => (
                <li key={n} className="border-s-2 border-ink-300 ps-3"><p>{x.note}</p><p className="text-caption text-ink-600">{[x.by, moment(x.at)].filter(Boolean).join(" · ")}</p></li>
              ))}
            </ul>
          </section>
        ) : null}

        <section>
          <h3 className="mb-1 font-semibold text-ink-900">{t("call.address")}</h3>
          {row.address ? <p>{row.address}</p> : null}
          {row.addressProblems.length > 0 ? (
            <div className="mt-2 rounded border border-warning p-2">
              <p className="font-semibold text-ink-900">{t("call.address.ask")}</p>
              <ul className="list-disc ps-5">{row.addressProblems.map((p) => <li key={p}>{t(`call.address.${p}`)}</li>)}</ul>
              <Link className="text-primary hover:underline" to={`/orders/${encodeURIComponent(row.orderId)}`}>{t("call.address.edit")}</Link>
            </div>
          ) : !row.address ? <p className="text-ink-600">{t("call.address.hidden")}</p> : null}
        </section>

        <BuyerSection query={history} />

        <section>
          <h3 className="mb-1 font-semibold text-ink-900">{t("call.items")}</h3>
          <ul className="space-y-1">
            {row.items.map((i, n) => (
              <li key={n} className="flex justify-between gap-3"><span>{i.name} <span className="text-caption text-ink-500">{i.sku}</span></span><span>×{formatNumber(i.quantity)}</span></li>
            ))}
          </ul>
        </section>

        <section>
          <h3 className="mb-1 font-semibold text-ink-900">{t("call.history")}</h3>
          {history.isLoading ? <Skeleton className="h-10" /> : history.isError ? (
            <button type="button" className="text-alert underline" onClick={() => void history.refetch()}>{problemMessage(history.error, t("confirm.error"))}</button>
          ) : (history.data?.calls ?? []).length === 0 ? (
            <p className="text-ink-600">{t("call.history.none")}</p>
          ) : (
            <ul className="space-y-2">
              {history.data!.calls.map((c) => (
                <li key={c.id} className="border-s-2 border-ink-300 ps-3">
                  <p className="font-semibold text-ink-900">{t(`call.result.${c.result}`)}</p>
                  {c.note ? <p>{c.note}</p> : null}
                  <p className="text-caption text-ink-600">
                    {[c.by, moment(c.createdAt), c.nextCallAt ? t("call.history.next", { when: moment(c.nextCallAt) }) : null].filter(Boolean).join(" · ")}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>

        {canWrite ? (
          <>
            <fieldset disabled={blocked} className="space-y-3">
              <legend className="mb-2 font-semibold text-ink-900">{t("call.result")}</legend>
              <div className="grid grid-cols-2 gap-2">
                {CALL_RESULTS.map((r, n) => (
                  <Button key={r} variant={result === r ? "primary" : "outlined"} aria-pressed={result === r}
                    disabled={blocked || (r === "confirmed" && row.orderStatus !== "validated")} onClick={() => setResult(r)}>
                    <kbd aria-hidden="true" className="me-1 hidden text-caption opacity-60 sm:inline">{n + 1}</kbd>{t(`call.result.${r}`)}
                  </Button>
                ))}
              </div>
              {row.orderStatus !== "validated" ? <p className="text-caption text-warning">{t("call.notValidated")}</p> : null}
              {result === "cancelled" ? <CancelReasonSelect value={reason} onChange={setReason} /> : null}
              {result === "call_back" ? (
                <div className="space-y-2">
                  <Input type="datetime-local" label={t("call.when")} value={when} min={localInput(new Date())} onChange={(e) => setWhen(e.target.value)} />
                  <div className="flex flex-wrap gap-2">
                    {([["hour", new Date(Date.now() + 3600_000)], ["evening", atHour(0, 19)], ["tomorrow", atHour(1, 11)]] as const)
                      .filter(([, at]) => at.getTime() > Date.now())
                      .map(([key, at]) => <Button key={key} size="sm" variant="ghost" onClick={() => setWhen(localInput(at))}>{t(`call.when.${key}`)}</Button>)}
                  </div>
                </div>
              ) : null}
              {result ? (
                <Input label={t(result === "changed" ? "call.note.changed" : needsNote ? "call.note.other" : "call.note")} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
              ) : null}
            </fieldset>

            <section className="space-y-2 border-t border-ink-200 pt-4">
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="outlined" disabled={blocked || busy} loading={send.isPending} onClick={() => send.mutate()}>{t("call.message")}</Button>
                {row.sends > 0 && row.lastSentAt ? <Tag tone="neutral">{t("confirm.sentTimes", { n: formatNumber(row.sends), when: moment(row.lastSentAt) })}</Tag> : null}
                {row.messageStatus === "delivered" || row.messageStatus === "read" ? <Tag tone="success">{t("confirm.messageArrived")}</Tag> : null}
                {row.messageProblem !== null ? <Tag tone="warning" title={row.messageProblem}>{t("confirm.messageProblem")}</Tag> : null}
              </div>
              <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (reply.trim()) answer.mutate(); }}>
                <Input label={t("call.reply")} hint={t("call.reply.hint")} value={reply} onChange={(e) => setReply(e.target.value)} />
                <Button type="submit" variant="secondary" disabled={blocked || busy || !reply.trim()} className="mb-6">{t("confirm.replySubmit")}</Button>
              </form>
            </section>
          </>
        ) : null}
      </div>
    </Drawer>
  );
}

/** How this customer's other orders ended. Facts to weigh, never a verdict. */
function BuyerSection({ query }: { query: { isLoading: boolean; isError: boolean; data?: { buyer: BuyerRecord | null } | undefined } }) {
  const t = useT();
  const buyer = query.data?.buyer ?? null;
  // A failed load is reported by the calls below; without customer rights there is nothing to show.
  if (query.isError || (!query.isLoading && !buyer)) return null;
  return (
    <section>
      <h3 className="mb-1 font-semibold text-ink-900">{t("call.buyer")}</h3>
      {!buyer ? <Skeleton className="h-6" /> : buyer.orders === 0 ? <p className="text-ink-600">{t("call.buyer.first")}. {t("call.buyer.hint")}</p> : (
        <>
          <ul className="flex flex-wrap gap-2">
            {(["delivered", "returned", "cancelled", "open"] as const).filter((k) => buyer[k] > 0).map((k) => (
              <li key={k}><Tag tone={k === "delivered" ? "success" : k === "returned" ? "alert" : "neutral"}>{t(`call.buyer.${k}`, { n: formatNumber(buyer[k]) })}</Tag></li>
            ))}
          </ul>
          <p className="mt-1 text-caption text-ink-600">
            {t("call.buyer.hint")}{buyer.lastOrderAt ? ` ${t("call.buyer.last", { when: t("orders.placedAt", formatDayAndTime(buyer.lastOrderAt)) })}` : ""}
          </p>
        </>
      )}
    </section>
  );
}
