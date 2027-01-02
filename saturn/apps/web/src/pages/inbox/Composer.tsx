import { useEffect, useState, type KeyboardEvent } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";

import { Button, ConfirmDialog, ErrorState, Input, Segmented, Select, Skeleton, useToast } from "../../components/ui";
import { ApiError } from "../../lib/api/client";
import { addConversationNote, conversationTemplates, sendMessage, type ConversationDetail } from "../../lib/api/conversations";
import { problemCode, problemMessage } from "../../lib/api/problem-message";
import { listMacros, renderMacro } from "../../lib/api/support";
import { useCan } from "../../lib/auth/use-can";
import { formatRelative } from "../../lib/format";
import { useLocale, useT } from "../../lib/i18n";
import { drafts, useDraft, type Mode } from "./drafts";
import { filled, writingOf } from "./words";

const MAX = 4096;

/** The answer box: free words while WhatsApp allows them, an approved template after that (where there are templates), and notes for the team. */
export function Composer({ chat, seen, ready, onSent, onRefresh }: { chat: ConversationDetail; seen: number; ready: boolean; onSent: () => void; onRefresh: () => void }) {
  const t = useT();
  const { locale } = useLocale();
  const { showToast } = useToast();
  const canOrders = useCan("orders:read");
  // The day to answer ends while the page is open.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const writing = writingOf(chat, now);
  const [chosen, setChosen] = useState<Mode | null>(null);
  const withTemplates = chat.usesTemplates !== false;
  // The provider can change while the page is open: a mode that is gone is not kept.
  const mode: Mode = (chosen === "template" && !withTemplates ? null : chosen) ?? (writing === "template" && withTemplates ? "template" : writing === "nothing" ? "note" : "reply");
  const draft = useDraft(chat.id);
  const { reply: text, note, sending } = draft;
  const { name: templateName, params } = draft.template;
  const setTemplate = (name: string, values: string[]) => drafts.write(chat.id, "template", { name, params: values });
  const [answered, setAnswered] = useState(false);

  const macros = useQuery({ queryKey: ["macros"], queryFn: listMacros, staleTime: 300_000, enabled: canOrders });
  const templates = useQuery({ queryKey: ["conversations", "templates"], queryFn: conversationTemplates, staleTime: 300_000, enabled: mode === "template" && chat.whatsappConnected });
  const template = templates.data?.templates.find((x) => x.name === templateName);

  const send = useMutation({
    // Sent now or not at all: never by itself an hour later, when the connection is back.
    networkMode: "always",
    mutationFn: ({ as, anyway }: { as: Mode; anyway: boolean }) => drafts.send<unknown>(chat.id, as, (d, requestId) => {
      if (as === "note") return addConversationNote(chat.id, { requestId, text: d.note });
      const sent = { requestId, seen, ...(anyway ? { anyway: true } : {}) };
      return sendMessage(chat.id, as === "template" ? { ...sent, template: d.template.name, params: d.template.params } : { ...sent, text: d.reply });
    }),
    onSuccess: () => { setAnswered(false); onSent(); },
    onError: (e) => {
      if (problemCode(e) === "answered-meanwhile") { setAnswered(true); onRefresh(); return; }
      setAnswered(false);
      const lost = e instanceof ApiError && (e.status === 0 || e.status >= 500);
      showToast(lost ? "warning" : "error", lost ? t("inbox.lost") : problemMessage(e, t("inbox.error")));
      onRefresh();
    },
  });
  const go = (anyway = false) => send.mutate({ as: mode, anyway });
  const can = ready && !sending && (mode === "note" ? note.trim() !== "" : mode === "reply" ? writing === "free" && text.trim() !== "" : writing !== "nothing" && template !== undefined && params.length === template.values && params.every((p) => p.trim() !== ""));
  const onKey = (e: KeyboardEvent) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && can) { e.preventDefault(); go(); } };

  const applyMacro = async (key: string) => {
    const macro = macros.data?.macros.find((m) => m.key === key);
    if (!macro) return;
    const add = (words: string) => { const old = drafts.get(chat.id).reply; drafts.write(chat.id, "reply", old ? `${old}\n${words}` : words); };
    try {
      add((await renderMacro(key, locale === "ar" ? "ar" : "en", chat.orders[0]?.number)).text);
    } catch {
      // Something in it can't be filled: the person completes it by hand.
      add(locale === "ar" ? macro.ar : macro.en);
      showToast("warning", t("inbox.macro.fill"));
    }
  };
  const area = "block w-full resize-none rounded-md border border-ink-300 bg-surface p-2.5 text-body2 text-ink-900 outline-none transition-shadow focus:border-primary focus:ring-4 focus:ring-primary/15 disabled:bg-ink-100";

  return (
    <div onFocusCapture={() => setChosen(mode)} className={`space-y-2 border-t border-ink-200 p-3 transition-colors ${mode === "note" ? "bg-hue-amber-subtle" : "bg-surface"}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented ariaLabel={t("inbox.mode")} value={mode} onChange={setChosen} options={(["reply", "template", "note"] as const).filter((m) => m !== "template" || withTemplates).map((m) => ({ value: m, label: t(`inbox.mode.${m}`) }))} />
        {mode === "reply" && writing === "free" && !chat.freeAlways && chat.freeUntil ? <span className="text-caption text-ink-600">{t("inbox.freeUntil", { when: formatRelative(chat.freeUntil) })}</span> : null}
        {mode === "note" ? <span className="text-caption text-ink-700">{t("inbox.noteHint")}</span> : null}
      </div>

      {mode !== "note" && writing === "nothing" ? <p role="status" className="rounded-md bg-warning-light px-3 py-2 text-body2 text-warning-dark">{t(chat.canReceive ? "inbox.noWhatsapp" : "inbox.noNumber")}</p>
        : mode === "reply" && writing === "template" ? <p role="status" className="rounded-md bg-warning-light px-3 py-2 text-body2 text-warning-dark">{t("inbox.windowClosed")}</p>
        : mode === "template" ? (
          templates.isError ? <ErrorState error={templates.error} onRetry={() => void templates.refetch()} />
            : templates.isPending ? <Skeleton className="h-10" />
            : templates.data.templates.length === 0 ? <p role="status" className="text-body2 text-ink-700">{t("inbox.template.none")}</p>
            : (
              <div className="max-h-60 space-y-2 overflow-y-auto">
                <Select label={t("inbox.template")} hideLabel value={templateName} onChange={(e) => { setTemplate(e.target.value, Array.from({ length: templates.data.templates.find((x) => x.name === e.target.value)?.values ?? 0 }, () => "")); }}
                  options={[{ value: "", label: t("inbox.template.pick") }, ...templates.data.templates.map((x) => ({ value: x.name, label: x.name }))]} />
                {template ? (
                  <>
                    {template.values > 0 ? <div className="grid gap-2 sm:grid-cols-2">{params.map((p, i) => <Input key={i} dir="auto" label={t("inbox.template.value", { n: i + 1 })} value={p} maxLength={1000} onChange={(e) => setTemplate(templateName, params.map((x, j) => (j === i ? e.target.value : x)))} />)}</div> : null}
                    <p dir="auto" className="whitespace-pre-wrap break-anywhere rounded-md bg-primary-lightest px-3 py-2 text-body2 text-ink-900">{filled(template.body, params)}</p>
                    {template.category?.toUpperCase() === "MARKETING" && chat.noOffers ? <p role="status" className="text-caption text-alert-dark">{t("inbox.noOffersHint")}</p> : null}
                  </>
                ) : null}
              </div>
            )
        ) : (
          <>
            <label htmlFor={`write-${chat.id}`} className="sr-only">{t(mode === "note" ? "inbox.mode.note" : "inbox.mode.reply")}</label>
            <textarea id={`write-${chat.id}`} dir="auto" rows={3} maxLength={MAX} className={area} placeholder={t(mode === "note" ? "inbox.write.note" : "inbox.write.reply")}
              value={mode === "note" ? note : text} disabled={sending} onKeyDown={onKey} onChange={(e) => drafts.write(chat.id, mode === "note" ? "note" : "reply", e.target.value)} />
          </>
        )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        {mode === "reply" && writing === "free" && (macros.data?.macros ?? []).length > 0 ? (
          <select aria-label={t("inbox.macro")} value="" onChange={(e) => void applyMacro(e.target.value)} className="h-8 max-w-48 rounded-md border border-ink-300 bg-surface px-2 text-caption text-ink-900">
            <option value="" disabled>{t("inbox.macro")}</option>
            {macros.data!.macros.map((m) => <option key={m.key} value={m.key}>{m.name}</option>)}
          </select>
        ) : <span />}
        <div className="flex items-center gap-3">
          {mode === "template" ? null : <span className="hidden text-caption text-ink-600 sm:inline">{t("inbox.keys")}</span>}
          <Button size="sm" loading={sending} disabled={!can} onClick={() => go()}>{t(mode === "note" ? "inbox.saveNote" : "inbox.send")}</Button>
        </div>
      </div>
      <ConfirmDialog open={answered} onClose={() => setAnswered(false)} loading={sending} title={t("inbox.answered.title")} body={t("inbox.answered.body")} confirmLabel={t("inbox.answered.send")} onConfirm={() => go(true)} />
    </div>
  );
}
