import { DOMAIN_EVENT_TYPES } from "@saturn/contracts";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";

import { Button, Card, EmptyState, ErrorState, Input, Modal, Select, Skeleton, Table, Tag, TD, TH, THead, TR } from "../../../components/ui";
import { getEvent, listEvents, type EventRow } from "../../../lib/api/flows";
import { formatDate, formatNumber, formatRelative } from "../../../lib/format";
import { useT } from "../../../lib/i18n";
import { RUN_TONE } from "./RunsTab";
import { eventValue } from "./words";

const STATE_TONE = { open: "success", quiet: "neutral", waiting: "info", refused: "alert" } as const;
/** Nothing stands against it: it is on its way. */
const PENDING = ["soon", "not_read"];
const STATES = ["open", "quiet", "waiting", "refused"] as const;

function useEventText() {
  const t = useT();
  return (e: Pick<EventRow, "type" | "payload">) => [t(`ev.type.${e.type}`), eventValue(e.type, e.payload, t)].filter(Boolean).join(" · ");
}

/** What happened in the business, and for each event which flows it started and why others did not. */
export function EventsTab() {
  const t = useT();
  const text = useEventText();
  const [params, setParams] = useSearchParams();
  const [number, setNumber] = useState("");
  const [q, setQ] = useState("");
  const [type, setType] = useState("");
  const [state, setState] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQ(number.trim()), 300);
    return () => clearTimeout(timer);
  }, [number]);
  const open = params.get("event");
  const show = (id: string | null) => setParams((old) => { const next = new URLSearchParams(old); if (id) next.set("event", id); else next.delete("event"); return next; });
  const filter = { q: q || undefined, type: type || undefined, state: state || undefined };
  const query = useInfiniteQuery({
    queryKey: ["events", filter],
    queryFn: ({ pageParam }) => listEvents({ ...filter, before: pageParam || undefined }),
    initialPageParam: "",
    getNextPageParam: (last) => last.next,
    refetchInterval: 30_000,
  });
  const rows = query.data?.pages.flatMap((p) => p.events) ?? [];
  const filtered = Boolean(q || type || state);
  return (
    <Card className="p-0">
      <div className="grid grid-cols-2 items-end gap-3 p-4 sm:flex sm:flex-wrap">
        <div className="sm:w-40"><Input label={t("fl.preview.order")} value={number} onChange={(e) => setNumber(e.target.value)} inputMode="search" /></div>
        <div className="sm:w-64"><Select label={t("ev.type")} value={type} onChange={(e) => setType(e.target.value)} options={[{ value: "", label: t("ev.allTypes") }, ...DOMAIN_EVENT_TYPES.map((x) => ({ value: x, label: t(`ev.type.${x}`) }))]} /></div>
        <div className="sm:w-48"><Select label={t("ev.state")} value={state} onChange={(e) => setState(e.target.value)} options={[{ value: "", label: t("fl.status.all") }, ...STATES.map((x) => ({ value: x, label: t(`ev.state.${x}`) }))]} /></div>
        {filtered ? <Button variant="ghost" onClick={() => { setNumber(""); setQ(""); setType(""); setState(""); }}>{t("fl.clear")}</Button> : null}
      </div>
      <p className="px-4 pb-3 text-caption text-ink-600">{t("ev.hint")}</p>
      {query.isError && !query.data ? <ErrorState error={query.error} onRetry={() => void query.refetch()} /> : query.isPending ? <Skeleton className="m-4 h-48" /> : rows.length === 0 ? (
        <EmptyState title={t(filtered ? "fl.log.noMatch" : "ev.none")} />
      ) : (
        <Table ariaLabel={t("fl.tab.events")}>
          <THead><TR><TH>{t("ev.when")}</TH><TH>{t("ev.type")}</TH><TH>{t("fl.col.order")}</TH><TH>{t("ev.who")}</TH><TH>{t("ev.state")}</TH><TH>{t("ev.runs")}</TH><TH /></TR></THead>
          <tbody>
            {rows.map((e) => (
              <TR key={e.id}>
                <TD>{formatRelative(e.occurredAt)}</TD>
                <TD dir="auto">{text(e)}{e.causedByRun ? <span className="block text-caption text-ink-600">{t("ev.byRun")}</span> : null}</TD>
                <TD>{e.orderId && e.orderNumber ? <Link className="font-mono text-primary hover:underline" to={`/orders/${e.orderId}`}>{e.orderNumber}</Link> : "—"}</TD>
                <TD className="text-caption text-ink-700">{e.producer ? t(`ev.domain.${e.producer}`) : "—"}</TD>
                <TD><Tag tone={STATE_TONE[e.state]}>{t(`ev.state.${e.state}`)}</Tag></TD>
                <TD>{formatNumber(e.runs)}</TD>
                <TD><button type="button" className="text-primary hover:underline" onClick={() => show(e.id)}>{t("ev.why")}</button></TD>
              </TR>
            ))}
          </tbody>
        </Table>
      )}
      {query.hasNextPage ? <div className="p-4 text-center"><Button variant="outlined" loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>{t("fl.more")}</Button></div> : null}
      {open ? <EventDialog id={open} onClose={() => show(null)} /> : null}
    </Card>
  );
}

function EventDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const t = useT();
  const text = useEventText();
  const { data: e, error, refetch } = useQuery({ queryKey: ["events", "one", id], queryFn: () => getEvent(id) });
  // One line of time: what happened, and the runs it led to.
  const story = e ? [
    ...e.story.events.map((x) => ({ key: x.id, at: x.occurredAt, event: x, run: null })),
    ...e.story.runs.map((r) => ({ key: r.id, at: r.startedAt, event: null, run: r })),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)) : [];
  return (
    <Modal open onClose={onClose} title={e ? text(e) : t("fl.tab.events")}>
      {error && !e ? <ErrorState error={error} onRetry={() => void refetch()} /> : !e ? <Skeleton className="h-48" /> : (
        <div className="space-y-5">
          <p className="text-body2 text-ink-700">{formatDate(e.occurredAt)}{e.producer ? ` · ${t(`ev.domain.${e.producer}`)}` : ""}{e.orderId && e.orderNumber ? <> · <Link className="font-mono text-primary hover:underline" to={`/orders/${e.orderId}`}>{e.orderNumber}</Link></> : null}</p>
          {e.quiet ? <p className="rounded-md bg-info-light p-2.5 text-caption text-info-dark">{t("ev.state.quiet")}: {t(`ev.quiet.${e.quiet}`)}</p> : null}
          {e.refused ? <p className="rounded-md bg-alert-light p-2.5 text-caption text-alert-dark">{t("ev.refused")} <code dir="ltr">{e.refused}</code></p> : null}
          <section>
            <h3 className="text-body2 font-semibold text-ink-900">{t("ev.flows")}</h3>
            {e.flows.length === 0 ? <p className="mt-1 text-caption text-ink-600">{t("ev.flows.none")}</p> : (
              <ul className="mt-1 divide-y divide-ink-200">
                {e.flows.map((f) => (
                  <li key={f.flowId} className="flex items-start justify-between gap-3 py-2.5">
                    <span className="min-w-0">
                      {f.run ? <Link className="font-medium text-primary hover:underline" dir="auto" to={`/automations/runs/${f.run.id}`}>{f.flowName}</Link> : <span className="font-medium" dir="auto">{f.flowName}</span>}
                      {f.why ? <span className="block text-caption text-ink-600">{t(`ev.why.${f.why}`)}</span> : null}
                    </span>
                    {f.run ? <Tag tone={RUN_TONE[f.run.status]}>{t(`fl.run.${f.run.status}`)}</Tag> : <Tag tone={PENDING.includes(f.why ?? "") ? "info" : "neutral"}>{t(PENDING.includes(f.why ?? "") ? "ev.notYet" : "ev.notStarted")}</Tag>}
                  </li>
                ))}
              </ul>
            )}
          </section>
          {story.length > 1 ? (
            <section>
              <h3 className="text-body2 font-semibold text-ink-900">{t("ev.story")}</h3>
              <p className="text-caption text-ink-600">{t("ev.story.hint")}</p>
              <ol className="mt-2 space-y-2 border-s-2 border-ink-200 ps-3">
                {story.map(({ key, at, event, run }) => (
                  <li key={key} className="text-body2">
                    {run ? <Link className="text-primary hover:underline" dir="auto" to={`/automations/runs/${run.id}`}>{run.flowName}</Link> : <span className={event.id === e.id ? "font-semibold" : ""} dir="auto">{text(event)}</span>}
                    <span className="block text-caption text-ink-600">{formatDate(at)}{run ? ` · ${t(`fl.run.${run.status}`)}` : event.causedByRun ? ` · ${t("ev.byRun")}` : ""}</span>
                  </li>
                ))}
              </ol>
            </section>
          ) : null}
        </div>
      )}
    </Modal>
  );
}
