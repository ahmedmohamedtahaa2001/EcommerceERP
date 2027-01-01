import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Button, EmptyState, ErrorState, HUE, Input, Modal, PageHeader, SearchBar, Skeleton, Tag, useToast, type Hue } from "../../components/ui";
import { conversationCounts, INBOX_VIEWS, listConversations, openConversation, type ConversationRow, type InboxView } from "../../lib/api/conversations";
import { problemMessage } from "../../lib/api/problem-message";
import { useCan, useSeesPhones } from "../../lib/auth/use-can";
import { formatNumber, formatRelative } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { CustomerPicker } from "./CustomerPicker";
import { Thread } from "./Thread";
import { hueOf, nameOf, previewOf, waitedText } from "./words";

const VIEW_HUE: Record<InboxView, Hue> = { waiting: "amber", unassigned: "rose", mine: "blue", unread: "violet", all: "green", closed: "teal" };

/** Customers' conversations: who waits for an answer, what was said, and the answer itself. */
export function InboxPage() {
  const t = useT();
  const canWrite = useCan("customers:write");
  const [params, setParams] = useSearchParams();
  const asked = params.get("view") as InboxView | null;
  const view: InboxView = asked && INBOX_VIEWS.includes(asked) ? asked : "waiting";
  const openId = params.get("c");
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [starting, setStarting] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSearch(typed.trim()), 300);
    return () => clearTimeout(timer);
  }, [typed]);

  const counts = useQuery({ queryKey: ["conversations", "counts"], queryFn: conversationCounts, refetchInterval: 60_000 });
  const list = useInfiniteQuery({
    queryKey: ["conversations", "list", search ? "search" : view, search],
    queryFn: ({ pageParam }) => listConversations({ view, search, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: 60_000,
  });
  // A page can move while it is read, so the same person could come twice.
  const rows = [...new Map((list.data?.pages ?? []).flatMap((p) => p.conversations).map((r) => [r.id, r])).values()];
  const go = (next: { view?: InboxView; c?: string | null }) => setParams((old) => {
    const p = new URLSearchParams(old);
    if (next.view) p.set("view", next.view);
    if (next.c !== undefined) { if (next.c) p.set("c", next.c); else p.delete("c"); }
    return p;
  }, { replace: next.c === undefined });

  return (
    <div className="space-y-4">
      <div className={openId ? "hidden lg:block" : ""}>
        <PageHeader title={t("inbox.title")} description={t("inbox.description")} actions={canWrite ? <Button onClick={() => setStarting(true)}>{t("inbox.start")}</Button> : undefined} />
      </div>
      <nav aria-label={t("inbox.views")} className={`gap-2 overflow-x-auto pb-1 ${openId ? "hidden lg:flex" : "flex"}`}>
        {INBOX_VIEWS.map((v) => {
          const on = v === view && !search;
          const n = v === "closed" ? undefined : counts.data?.[v];
          const hue = HUE[VIEW_HUE[v]];
          return (
            <button key={v} type="button" data-ripple="" aria-pressed={on} onClick={() => { setTyped(""); setSearch(""); go({ view: v }); }}
              className={`flex h-10 shrink-0 items-center gap-2 rounded-pill border px-4 text-body2 font-medium transition-all duration-200 ${on ? `${hue.tint} ${hue.text} ${hue.border} shadow-sm` : "border-ink-200 bg-surface text-ink-700 hover:bg-surface-hover"}`}>
              {t(`inbox.view.${v}`)}
              {n !== undefined ? <span className={`min-w-6 rounded-pill px-1.5 text-center text-caption font-semibold tabular-nums ${on ? "bg-surface" : n > 0 ? `${hue.tint} ${hue.text}` : "bg-ink-100 text-ink-600"}`}>{formatNumber(n)}</span> : null}
            </button>
          );
        })}
      </nav>

      <div className="grid gap-4 lg:h-[calc(100dvh-17rem)] lg:min-h-[34rem] lg:grid-cols-[20rem_minmax(0,1fr)]">
        <section aria-label={t("inbox.list")} className={`min-h-0 flex-col overflow-hidden rounded-lg border border-ink-200 bg-surface shadow-xs ${openId ? "hidden lg:flex" : "flex"}`}>
          <div className="border-b border-ink-200 p-3">
            <SearchBar value={typed} onChange={setTyped} onSubmit={(v) => setSearch(v.trim())} placeholder={t("inbox.search")} />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {list.isError && rows.length === 0 ? <ErrorState error={list.error} onRetry={() => void list.refetch()} />
              : list.isPending ? <div className="space-y-3 p-3">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-16 w-full" />)}</div>
              : rows.length === 0 ? <EmptyState title={t(search ? "inbox.none.search" : `inbox.none.${view}`)} description={t(search ? "inbox.none.searchHint" : "inbox.none.hint")} />
              : (
                <ul>
                  {rows.map((r) => <Row key={r.id} row={r} open={r.id === openId} onOpen={() => go({ c: r.id })} />)}
                </ul>
              )}
            {list.hasNextPage ? <div className="p-3 text-center"><Button size="sm" variant="outlined" loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{t("inbox.more")}</Button></div> : null}
          </div>
        </section>
        {openId ? <Thread key={openId} id={openId} onBack={() => go({ c: null })} /> : (
          <section className="hidden place-items-center rounded-lg border border-dashed border-ink-300 bg-surface lg:grid">
            <EmptyState title={t("inbox.pick")} description={view === "waiting" || view === "unassigned" ? t("inbox.pickHint") : undefined} />
          </section>
        )}
      </div>
      {starting ? <StartConversation onClose={() => setStarting(false)} onOpened={(id) => { setStarting(false); go({ c: id }); }} /> : null}
    </div>
  );
}

function Row({ row, open, onOpen }: { row: ConversationRow; open: boolean; onOpen: () => void }) {
  const t = useT();
  const name = nameOf(row, t);
  const hue = HUE[hueOf(row.id)];
  const failed = row.last?.direction === "out" && row.last.status;
  return (
    <li className="border-b border-ink-100 last:border-0">
      <button type="button" onClick={onOpen} aria-current={open ? "true" : undefined}
        className={`flex w-full items-start gap-3 border-s-[3px] px-3 py-3 text-start transition-colors ${open ? `${hue.border} bg-surface-selected` : "border-transparent hover:bg-surface-hover"}`}>
        <span aria-hidden="true" className={`grid h-10 w-10 shrink-0 place-items-center rounded-full text-body2 font-bold ${hue.tint} ${hue.text}`}>{/\p{L}/u.exec(name)?.[0]?.toUpperCase() ?? "#"}</span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <bdi className={`truncate text-body2 ${row.unread > 0 ? "font-bold text-ink-900" : "font-semibold text-ink-800"}`}>{name}</bdi>
            <span className="shrink-0 text-caption text-ink-600">{formatRelative(row.lastMessageAt)}</span>
          </span>
          <span className="flex items-center justify-between gap-2">
            <bdi className={`truncate text-caption ${row.unread > 0 ? "font-medium text-ink-900" : "text-ink-600"}`}>{previewOf(row, t)}</bdi>
            {row.unread > 0 ? <span className="min-w-5 shrink-0 animate-pop rounded-pill bg-primary px-1.5 text-center text-caption font-bold text-on-accent" aria-label={t("inbox.unreadN", { n: formatNumber(row.unread) })}>{formatNumber(row.unread)}</span> : null}
          </span>
          <span className="mt-1 flex flex-wrap gap-1 empty:hidden">
            {row.waitingSince ? <Tag tone="warning">{waitedText(row.waitingSince, Date.now(), t)}</Tag> : null}
            {failed === "failed" ? <Tag tone="alert">{t("inbox.notArrived")}</Tag> : failed === "uncertain" ? <Tag tone="alert">{t("inbox.unclear")}</Tag> : null}
            {row.assignedName ? <Tag tone="info"><bdi>{row.assignedName}</bdi></Tag> : null}
            {row.status === "closed" ? <Tag>{t("inbox.closed")}</Tag> : null}
          </span>
        </span>
      </button>
    </li>
  );
}

/** Writing first: to a customer we know, or to a number. */
function StartConversation({ onClose, onOpened }: { onClose: () => void; onOpened: (id: string) => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [phone, setPhone] = useState("");
  const seesPhones = useSeesPhones();
  const busy = useRef(false);
  const start = useMutation({
    networkMode: "always",
    mutationFn: openConversation,
    onSuccess: (r) => { void qc.invalidateQueries({ queryKey: ["conversations"] }); onOpened(r.id); },
    onError: (e) => showToast("error", problemMessage(e, t("inbox.error"))),
    onSettled: () => { busy.current = false; },
  });
  const go = (by: Parameters<typeof openConversation>[0]) => { if (!busy.current) { busy.current = true; start.mutate(by); } };
  return (
    <Modal open onClose={onClose} title={t("inbox.start")}>
      <div className="space-y-5">
        <CustomerPicker label={t("inbox.start.customer")} onPick={(c) => go({ customerId: c.id })} />
        {seesPhones ? <form className="flex items-end gap-2 border-t border-ink-200 pt-4" onSubmit={(e) => { e.preventDefault(); if (phone.trim()) go({ phone: phone.trim() }); }}>
          <Input label={t("inbox.start.phone")} type="tel" dir="ltr" placeholder="01012345678" value={phone} onChange={(e) => setPhone(e.target.value)} />
          <Button type="submit" loading={start.isPending} disabled={!phone.trim()}>{t("inbox.start.open")}</Button>
        </form> : null}
        <p className="text-caption text-ink-600">{t("inbox.start.hint")}</p>
      </div>
    </Modal>
  );
}
