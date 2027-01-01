import { useEffect, useRef, useState } from "react";

import { Button, useToast } from "../../components/ui";
import { messageFile, type ConversationMessage } from "../../lib/api/conversations";
import { problemMessage } from "../../lib/api/problem-message";
import { formatDate } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { failureText, kindText } from "./words";

const TICKS: Partial<Record<NonNullable<ConversationMessage["state"]>, string>> = { sending: "…", accepted: "✓", sent: "✓", delivered: "✓✓", read: "✓✓" };

/** One message, note or automatic message, with what became of it. */
export function Bubble({ chat, message: m, files, onRetry, retrying }: { chat: string; /** May open what customers send. */ files: boolean; message: ConversationMessage; onRetry?: (() => void) | undefined; retrying: boolean }) {
  const t = useT();
  const time = formatDate(m.at, undefined, { hour: "numeric", minute: "2-digit" });
  const stateWords = m.state ? t(m.state === "accepted" && m.channel === "sms" ? "inbox.state.acceptedSms" : `inbox.state.${m.state}`) : "";
  const bad = m.state === "failed" || m.state === "uncertain";
  const words = m.text?.trim();

  if (m.direction === "note") {
    return (
      <li className="mx-auto max-w-xl rounded-lg border border-dashed border-hue-amber bg-hue-amber-subtle px-3 py-2 text-body2 text-ink-900">
        <p className="text-caption font-semibold text-hue-amber">{m.kind === "handover" ? t("inbox.kind.handover") : t("inbox.noteBy", { name: m.authorName ?? "—" })} · {time}</p>
        {words ? <p dir="auto" className="whitespace-pre-wrap break-anywhere">{words}</p> : null}
      </li>
    );
  }
  const ours = m.direction === "out";
  const tone = bad ? "border border-alert/50 bg-alert-light/40" : !ours ? "border border-ink-200 bg-surface" : m.sender === "automation" ? "border border-hue-violet/40 bg-hue-violet-subtle" : "bg-primary-lightest";
  return (
    <li className={`flex ${ours ? "justify-end" : "justify-start"}`}>
      <div className={`max-w-[85%] animate-fade-up rounded-2xl px-3 py-2 text-body2 text-ink-900 shadow-xs sm:max-w-[75%] ${ours ? "rounded-ee-sm" : "rounded-es-sm"} ${tone}`}>
        {ours && (m.sender === "automation" || !m.mine) ? <p className="text-caption font-semibold text-ink-700">{m.sender === "automation" ? t("inbox.auto") : <bdi>{m.authorName ?? t("inbox.us")}</bdi>}{m.channel === "sms" ? " · SMS" : ""}</p> : null}
        {m.answersTo ? <p dir="auto" className="mb-1 line-clamp-2 border-s-2 border-hue-teal ps-2 text-caption text-ink-700">{m.answersTo.text?.trim() || kindText(m.answersTo.kind, t)}</p> : null}
        {!m.hasFile ? null : files ? <MessageFile chat={chat} message={m} /> : <p className="text-ink-600">{kindText(m.kind, t)} · {t("inbox.file.hidden")}</p>}
        {words ? <p dir="auto" className="whitespace-pre-wrap break-anywhere">{words}</p> : m.hasFile ? null : <p className="italic text-ink-600">{m.kind === "text" || m.kind === "template" ? t("inbox.emptied") : kindText(m.kind, t)}</p>}
        <p className="mt-0.5 flex flex-wrap items-center justify-end gap-x-1.5 text-caption text-ink-600">
          {!ours && m.handled && ["flow", "confirmation", "opt_out"].includes(m.handled) ? <span>{t(`inbox.handled.${m.handled}`)} ·</span> : null}
          <time dateTime={m.at}>{time}</time>
          {m.state && TICKS[m.state] ? <span title={stateWords} className={m.state === "read" ? "font-bold text-hue-blue" : ""}><span aria-hidden="true" dir="ltr">{TICKS[m.state]}</span><span className="sr-only">{stateWords}</span></span> : null}
        </p>
        {bad ? (
          <div className="mt-1 border-t border-alert/30 pt-1.5 text-caption text-alert-dark">
            <p title={m.errorDetail ?? undefined}>{failureText(m, t)}</p>
            {m.retried ? <p className="text-ink-700">{t("inbox.retried")}</p> : onRetry && m.sender === "person" ? <Button size="sm" variant="danger-text" disabled={retrying} onClick={onRetry} className="-ms-2">{t("inbox.retry")}</Button> : null}
          </div>
        ) : null}
      </div>
    </li>
  );
}

/** A customer's file, fetched only when asked for. Anything that is not a picture, sound or film is saved, never opened here. */
function MessageFile({ chat, message }: { chat: string; message: ConversationMessage }) {
  const t = useT();
  const { showToast } = useToast();
  const [shown, setShown] = useState<{ url: string; type: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  useEffect(() => () => { if (shown) URL.revokeObjectURL(shown.url); }, [shown]);
  const name = message.fileName ?? kindText(message.kind, t);
  const open = async () => {
    setBusy(true);
    try {
      const { blob, disposition } = await messageFile(chat, message.id);
      if (!here.current) return;
      const url = URL.createObjectURL(blob);
      const type = blob.type.split("/")[0] ?? "";
      // The server says what may be shown; the rest is only ever saved.
      if (disposition?.startsWith("inline") && ["image", "audio", "video"].includes(type)) return setShown({ url, type });
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (e) {
      showToast("error", problemMessage(e, t("inbox.file.failed")));
    } finally {
      setBusy(false);
    }
  };
  if (shown?.type === "image") return <img src={shown.url} alt={name} className="mb-1 max-h-80 animate-fade-in rounded-lg" />;
  if (shown?.type === "audio") return <audio src={shown.url} controls aria-label={name} className="mb-1 max-w-full" />;
  if (shown?.type === "video") return <video src={shown.url} controls aria-label={name} className="mb-1 max-h-80 max-w-full rounded-lg" />;
  return (
    <button type="button" disabled={busy} onClick={() => void open()} className="mb-1 flex w-full items-center gap-2 rounded-lg border border-hue-teal/40 bg-hue-teal-subtle px-3 py-2 text-start text-hue-teal transition-shadow hover:shadow-sm disabled:opacity-60">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0"><path d="M21 12 12.5 20.5a5 5 0 0 1-7-7L14 5a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L15 8" /></svg>
      <span className="min-w-0"><bdi className="block truncate font-medium">{name}</bdi><span className="block text-caption">{t(busy ? "inbox.file.loading" : "inbox.file.open")}</span></span>
    </button>
  );
}
