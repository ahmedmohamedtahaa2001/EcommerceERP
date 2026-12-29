import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery } from "@tanstack/react-query";

import { listCalls, recordCall, type CallInput, type QueueRow } from "../../lib/api/call-queue";
import { replyConfirmation, sendConfirmation } from "../../lib/api/finance";
import { problemMessage } from "../../lib/api/problem-message";
import { CALL_RESULTS, type CallResult, type CancelReason } from "../../lib/call-queue";
import { formatDayAndTime, formatMoney, formatNumber, formatPhone } from "../../lib/format";
import { useT } from "../../lib/i18n";
import type { WorkLocks } from "../../lib/work-locks/useWorkLocks";
import { CancelReasonSelect } from "../../components/cancel-reason/CancelReasonSelect";
import { WorkLockControl } from "../../components/work-lock/WorkLockControl";
import { Button, Drawer, Input, Skeleton, Tag, useToast } from "../../components/ui";
import { atHour, localInput } from "./call-times";

/**
 * One customer: who they are, what was said before, and how this call ended.
 * Opening it tells colleagues that this person is on it.
 */
export function CallDrawer({ row, locks, canWrite, onClose, onSaved }: {
  row: QueueRow;
  locks: WorkLocks;
  canWrite: boolean;
  onClose: () => void;
  /** `next`: the person asked for the next customer too. */
  onSaved: (next: boolean) => void;
}) {
  const t = useT();
  const { showToast } = useToast();
  const [result, setResult] = useState<CallResult | null>(null);
  const [note, setNote] = useState("");
  const [reason, setReason] = useState<CancelReason | "">("");
  const [when, setWhen] = useState("");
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
  const last = useRef<{ key: string; id: string } | null>(null);
  const save = useMutation({
    mutationFn: (_next: boolean) => {
      const input: Omit<CallInput, "requestId"> = {
        result: result!,
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(result === "call_back" ? { callbackAt: new Date(when).toISOString() } : {}),
        ...(result === "cancelled" && reason ? { cancelReason: reason } : {}),
      };
      const key = JSON.stringify(input);
      if (last.current?.key !== key) last.current = { key, id: crypto.randomUUID() };
      return recordCall(row.taskId, { ...input, requestId: last.current.id });
    },
    onSuccess: (saved, next) => {
      showToast("success",
        result === "confirmed" || result === "cancelled" ? t(`call.saved.${result}`, { order: row.orderNumber })
          : saved.nextCallAt ? t("call.saved.next", { when: moment(saved.nextCallAt) }) : t("call.saved.decide"));
      onSaved(next);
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
  const close = () => {
    if (save.isPending) return;
    if ((note.trim() !== "" || reply.trim() !== "") && !window.confirm(t("call.discard"))) return;
    onClose();
  };

  return (
    <Drawer
      open
      onClose={close}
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
            <a className="inline-block font-mono text-subtitle1 text-primary hover:underline" dir="ltr" href={`tel:${row.phone}`}>{formatPhone(row.phone)}</a>
          ) : <p className="text-ink-600">{t("call.phoneHidden")}</p>}
          <p>{[row.city, formatMoney(row.amountMinor, row.currency)].filter(Boolean).join(" · ")}</p>
          <p className="text-caption text-ink-600">{t("call.placed")} {moment(row.createdAt)} · <Link className="text-primary hover:underline" to={`/orders/${encodeURIComponent(row.orderId)}`}>{t("call.order")}</Link></p>
        </section>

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
                {CALL_RESULTS.map((r) => (
                  <Button key={r} variant={result === r ? "primary" : "outlined"} aria-pressed={result === r}
                    disabled={blocked || (r === "confirmed" && row.orderStatus !== "validated")} onClick={() => setResult(r)}>
                    {t(`call.result.${r}`)}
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
