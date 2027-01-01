import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Button, ConfirmDialog, Drawer, ErrorState, HUE, IconButton, Skeleton, Tag, useToast } from "../../components/ui";
import { ApiError } from "../../lib/api/client";
import {
  assignConversation, conversationPeople, getConversation, listMessages, markConversationRead, retryMessage, setConversationStatus, settleConversation, type ConversationMessage,
} from "../../lib/api/conversations";
import { problemCode, problemMessage } from "../../lib/api/problem-message";
import { useSession } from "../../lib/auth/store";
import { useCan, useSeesPhones } from "../../lib/auth/use-can";
import { formatDate } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Bubble } from "./Bubble";
import { Composer } from "./Composer";
import { CustomerCard } from "./CustomerCard";
import { byDay, hueOf, nameOf, waitedText } from "./words";

/** One conversation: its messages, the answer box, and who the customer is. */
export function Thread({ id, onBack }: { id: string; onBack: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const { session } = useSession();
  const me = session?.user.id ?? null;
  const canWrite = useCan("customers:write");
  const seesPhones = useSeesPhones();
  const [card, setCard] = useState(false);
  const [asking, setAsking] = useState<{ message: ConversationMessage; why: "uncertain" | "answered"; requestId: string } | null>(null);

  const chat = useQuery({ queryKey: ["conversations", "one", id], queryFn: () => getConversation(id) });
  const pages = useInfiniteQuery({
    queryKey: ["conversations", "messages", id],
    queryFn: ({ pageParam }) => listMessages(id, pageParam),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => (last.more ? last.messages[0]?.seq : undefined),
  });
  const people = useQuery({ queryKey: ["conversations", "people"], queryFn: conversationPeople, enabled: canWrite, staleTime: 300_000 });
  // The first page is the newest; older ones come above it.
  const messages = [...new Map([...(pages.data?.pages ?? [])].reverse().flatMap((p) => p.messages).map((m) => [m.id, m])).values()];
  const newest = messages[messages.length - 1]?.seq ?? 0;
  const oldest = messages[0]?.seq ?? 0;
  const c = chat.data;

  const refresh = useCallback(() => void qc.invalidateQueries({ queryKey: ["conversations"] }), [qc]);
  const onError = (e: unknown) => { showToast("error", problemMessage(e, t("inbox.error"))); refresh(); };

  // Seen is what is on a screen somebody looks at, not what was loaded behind another tab.
  const [looking, setLooking] = useState(() => document.visibilityState === "visible");
  useEffect(() => {
    const look = () => setLooking(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, []);
  // Only what reached the end of the screen while somebody looked: a message below it was not seen.
  const [seen, setSeen] = useState(0);
  const marked = useRef(0);
  const unread = c?.unread ?? 0;
  useEffect(() => {
    if (!canWrite || !looking || unread === 0 || seen <= marked.current) return;
    marked.current = seen;
    markConversationRead(id, seen).then(refresh, () => { marked.current = 0; });
  }, [id, canWrite, looking, unread, seen, refresh]);

  // The end stays in sight while the person is there; older messages keep the place when they come.
  const box = useRef<HTMLDivElement>(null);
  const before = useRef({ height: 0, oldest: 0, newest: 0, atEnd: true });
  const [below, setBelow] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const was = before.current;
    if (was.newest === 0 || (newest > was.newest && was.atEnd)) el.scrollTop = el.scrollHeight;
    else if (oldest < was.oldest) el.scrollTop += el.scrollHeight - was.height;
    else if (newest > was.newest) setBelow(true);
    before.current = { ...was, height: el.scrollHeight, oldest, newest };
  }, [oldest, newest]);
  useEffect(() => { if (looking && before.current.atEnd) setSeen((old) => Math.max(old, newest)); }, [looking, newest, below]);
  // The answer box and pictures change the height; whoever reads the end stays there.
  const shown = messages.length > 0;
  useEffect(() => {
    const el = box.current;
    if (!el || !shown || typeof ResizeObserver === "undefined") return;
    const keep = new ResizeObserver(() => { if (before.current.atEnd) el.scrollTop = el.scrollHeight; before.current.height = el.scrollHeight; });
    keep.observe(el);
    if (el.firstElementChild) keep.observe(el.firstElementChild);
    return () => keep.disconnect();
  }, [shown]);
  const toEnd = () => { const el = box.current; if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" }); setBelow(false); };

  const assign = useMutation({ mutationFn: (to: string | null) => assignConversation(id, to, c?.assignedTo ?? null), onSuccess: (r) => { showToast("success", t(r.assignedTo ? "inbox.assigned" : "inbox.released")); refresh(); }, onError });
  const settle = useMutation({ mutationFn: () => settleConversation(id, seen), onSuccess: () => { showToast("success", t("inbox.settled")); refresh(); }, onError });
  const status = useMutation({
    mutationFn: (to: "open" | "closed") => setConversationStatus(id, to, seen),
    onSuccess: (r, to) => {
      // Something came in between: it was not closed, and that must be said.
      if (r.status !== to) showToast("warning", t("inbox.stayedOpen"));
      else showToast("success", t(to === "closed" ? "inbox.nowClosed" : "inbox.nowOpen"));
      refresh();
    }, onError,
  });
  const retry = useMutation({
    networkMode: "always",
    mutationFn: (a: { message: ConversationMessage; requestId: string; notArrived?: boolean; anyway?: boolean }) =>
      retryMessage(id, a.message.id, { requestId: a.requestId, seen, ...(a.notArrived ? { notArrived: true } : {}), ...(a.anyway ? { anyway: true } : {}) }),
    onSuccess: () => { setAsking(null); refresh(); },
    onError: (e, a) => {
      const code = problemCode(e);
      if (code === "may-have-arrived") setAsking({ message: a.message, why: "uncertain", requestId: a.requestId });
      else if (code === "answered-meanwhile") { setAsking({ message: a.message, why: "answered", requestId: a.requestId }); refresh(); }
      else { setAsking(null); onError(e); }
    },
  });
  const again = (message: ConversationMessage) => {
    const requestId = crypto.randomUUID();
    if (message.state === "uncertain") setAsking({ message, why: "uncertain", requestId });
    else retry.mutate({ message, requestId });
  };

  if (chat.isError && !c) {
    return (
      <section className="rounded-lg border border-ink-200 bg-surface p-4">
        <Button variant="text" size="sm" onClick={onBack}>{t("inbox.back")}</Button>
        <ErrorState error={chat.error} {...(chat.error instanceof ApiError && chat.error.status === 404 ? {} : { onRetry: () => void chat.refetch() })} />
      </section>
    );
  }
  const hue = HUE[hueOf(id)];
  const busy = assign.isPending || settle.isPending || status.isPending;
  return (
    <div className="grid h-[calc(100dvh-9rem)] min-h-[28rem] min-w-0 gap-4 lg:h-auto lg:min-h-0 xl:grid-cols-[minmax(0,1fr)_19rem]">
      <section aria-label={t("inbox.thread")} className="flex min-h-0 min-w-0 animate-fade-in flex-col overflow-hidden rounded-lg border border-ink-200 bg-surface shadow-xs">
        <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-ink-200 px-3 py-2.5">
          <IconButton aria-label={t("inbox.back")} onClick={onBack} className="lg:hidden">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="rtl:rotate-180"><path d="m15 18-6-6 6-6" /></svg>
          </IconButton>
          {c ? (
            <>
              <span aria-hidden="true" className={`grid h-10 w-10 shrink-0 place-items-center rounded-full font-bold ${hue.tint} ${hue.text}`}>{/\p{L}/u.exec(nameOf(c, t))?.[0]?.toUpperCase() ?? "#"}</span>
              <div className="min-w-44 flex-1">
                <h2 className="truncate text-body1 font-semibold text-ink-900"><bdi>{nameOf(c, t)}</bdi></h2>
                <p className="flex flex-wrap items-center gap-1.5 text-caption text-ink-600">
                  {c.contactPhone ? <bdi dir="ltr" className="font-mono">{c.contactPhone}</bdi> : null}
                  {c.waitingSince ? <Tag tone="warning">{waitedText(c.waitingSince, Date.now(), t)}</Tag> : null}
                  {c.status === "closed" ? <Tag>{t("inbox.closed")}</Tag> : null}
                </p>
              </div>
            </>
          ) : <Skeleton className="h-10 flex-1" />}
          <div className="flex flex-wrap items-center gap-2">
            {c && canWrite ? (
              <>
                <label className="sr-only" htmlFor={`who-${id}`}>{t("inbox.who")}</label>
                <select id={`who-${id}`} value={c.assignedTo ?? ""} disabled={busy} onChange={(e) => assign.mutate(e.target.value || null)} className="h-8 max-w-36 rounded-md border border-ink-300 bg-surface px-2 text-caption text-ink-900">
                  <option value="">{t("inbox.nobody")}</option>
                  {c.assignedTo && !(people.data?.people ?? []).some((p) => p.userId === c.assignedTo) ? <option value={c.assignedTo}>{c.assignedName ?? "—"}</option> : null}
                  {(people.data?.people ?? []).map((p) => <option key={p.userId} value={p.userId}>{p.userId === me ? t("inbox.me") : p.name ?? "—"}</option>)}
                </select>
                {c.waitingSince ? <Button size="sm" variant="outlined" disabled={busy || pages.isPending} title={t("inbox.settleHint")} onClick={() => settle.mutate()}>{t("inbox.settle")}</Button> : null}
                <Button size="sm" variant={c.status === "open" ? "outlined" : "primary"} disabled={busy || pages.isPending} onClick={() => status.mutate(c.status === "open" ? "closed" : "open")}>{t(c.status === "open" ? "inbox.close" : "inbox.reopen")}</Button>
              </>
            ) : null}
            <Button size="sm" variant="ghost" className="xl:hidden" onClick={() => setCard(true)}>{t("inbox.customer")}</Button>
          </div>
        </header>

        <div className="relative min-h-0 flex-1">
          <div ref={box} role="log" aria-label={t("inbox.messages")} tabIndex={0} onScroll={(e) => {
            const el = e.currentTarget;
            before.current.atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
            if (before.current.atEnd) { setBelow(false); if (looking) setSeen((old) => Math.max(old, newest)); }
          }} className="h-full overflow-y-auto bg-surface-subtle px-3 py-4 sm:px-4">
            {pages.isError && messages.length === 0 ? <ErrorState error={pages.error} onRetry={() => void pages.refetch()} />
              : pages.isPending ? <div className="space-y-4">{["w-2/3", "ms-auto w-1/2", "w-3/5", "ms-auto w-2/5"].map((w) => <Skeleton key={w} className={`h-14 ${w}`} />)}</div>
              : messages.length === 0 ? <p className="py-16 text-center text-body2 text-ink-600">{t("inbox.empty.thread")}</p>
              : (
                <div>
                  {pages.hasNextPage ? <div className="mb-3 text-center"><Button size="sm" variant="outlined" loading={pages.isFetchingNextPage} onClick={() => void pages.fetchNextPage()}>{t("inbox.older")}</Button></div> : null}
                  {byDay(messages).map((d) => (
                    <section key={d.day} aria-label={formatDate(d.messages[0]!.at, undefined, { dateStyle: "full" })}>
                      <p aria-hidden="true" className="my-3 text-center"><span className="rounded-pill bg-ink-100 px-3 py-1 text-caption text-ink-700">{formatDate(d.messages[0]!.at, undefined, { weekday: "long", day: "numeric", month: "long" })}</span></p>
                      <ol className="space-y-2">
                        {d.messages.map((m) => <Bubble key={m.id} chat={id} files={seesPhones} message={m} retrying={retry.isPending} onRetry={canWrite ? () => again(m) : undefined} />)}
                      </ol>
                    </section>
                  ))}
                </div>
              )}
          </div>
          {below ? <Button size="sm" className="absolute bottom-3 start-1/2 -translate-x-1/2 animate-pop shadow-md rtl:translate-x-1/2" onClick={toEnd}>{t("inbox.newBelow")}</Button> : null}
        </div>

        {!c ? null : canWrite ? <Composer key={id} chat={c} seen={seen} ready={!pages.isPending} onSent={() => { before.current.atEnd = true; refresh(); }} onRefresh={refresh} /> : <p className="border-t border-ink-200 p-3 text-caption text-ink-600">{t("inbox.readOnly")}</p>}
      </section>

      <aside aria-label={t("inbox.customer")} className="hidden min-h-0 overflow-y-auto rounded-lg border border-ink-200 bg-surface p-4 shadow-xs xl:block">
        {c ? <CustomerCard chat={c} /> : <Skeleton className="h-60" />}
      </aside>
      <Drawer open={card && c !== undefined} onClose={() => setCard(false)} title={t("inbox.customer")}>{c ? <CustomerCard chat={c} /> : null}</Drawer>

      <ConfirmDialog open={asking !== null} onClose={() => setAsking(null)} loading={retry.isPending}
        title={t(asking?.why === "answered" ? "inbox.answered.title" : "inbox.uncertain.title")} body={t(asking?.why === "answered" ? "inbox.answered.body" : "inbox.uncertain.body")}
        confirmLabel={t(asking?.why === "answered" ? "inbox.answered.send" : "inbox.uncertain.send")}
        onConfirm={() => { if (asking) retry.mutate({ message: asking.message, requestId: asking.requestId, notArrived: asking.message.state === "uncertain", anyway: asking.why === "answered" }); }} />
    </div>
  );
}
