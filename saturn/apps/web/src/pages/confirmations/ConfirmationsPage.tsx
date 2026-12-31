import { PhoneLink } from "../../components/PhoneLink";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  assignCustomer, getCallQueue, getCallTask, listCallers, QUEUE_FILTERS, takeNextCustomer, type QueueFilter, type QueueRow,
} from "../../lib/api/call-queue";
import { bulkSendConfirmations, getConfirmationsReport } from "../../lib/api/finance";
import { listGovernorates } from "../../lib/api/meta";
import { problemMessage } from "../../lib/api/problem-message";
import { useSession } from "../../lib/auth/store";
import { formatDayAndTime, formatNumber, formatRelative } from "../../lib/format";
import { CALL_RESULTS } from "../../lib/call-queue";
import { useLocale, useT } from "../../lib/i18n";
import { useWorkLocks } from "../../lib/work-locks/useWorkLocks";
import { WorkLockBadge } from "../../components/work-lock/WorkLockControl";
import {
  Button, Card, CardHeader, EmptyState, ErrorState, Modal, PageHeader, Pagination, SearchBar, Select, Skeleton, StatCard, Table, Tabs, Tag, TD, TH,
  THead, TR, useToast,
} from "../../components/ui";
import { AnsweredList } from "./AnsweredList";
import { CallDrawer } from "./CallDrawer";
import { DueAmount } from "./DueAmount";
import { MoveManyDialog } from "./MoveManyDialog";
import { RulesDialog } from "./RulesDialog";
import { TeamView } from "./TeamView";

const PAGE_SIZE = 25;
type View = QueueFilter | "resolved" | "team";
const OUTCOMES = ["confirmed", "cancelled", "closed_elsewhere"] as const;

/**
 * The call queue: every validated cash-on-delivery order waits here until the
 * customer says yes or no. "Next customer" hands out one at a time, so two
 * people never call the same one; each call is recorded with how it ended and
 * when to call again. Design: docs/product/saturn-v2/CALL_QUEUE.md
 */
export function ConfirmationsPage() {
  const t = useT();
  const { session } = useSession();
  const me = session?.user.id ?? null;
  const can = (p: string) => session?.user.permissions?.includes(p) ?? false;
  const canWrite = can("orders:write");
  const canReport = can("reports:read");
  // The same rule as the server: who runs the team or decides on cancellations.
  const canMove = canWrite && (can("users:write") || can("orders:approve_cancel"));
  const canRules = can("settings:write");
  const [params, setParams] = useSearchParams();
  const asked = params.get("list");
  const view: View = asked === "resolved" || asked === "team" || (QUEUE_FILTERS as readonly string[]).includes(asked ?? "") ? (asked as View) : "due";
  // List, search, filters and page live in the address: a refresh, the back button and a shared link keep them.
  const q = params.get("q") ?? "";
  const page = Math.max(1, Math.trunc(Number(params.get("page"))) || 1);
  const filters = { owner: params.get("owner") ?? "", result: params.get("result") ?? "", governorate: params.get("governorate") ?? "" };
  const outcome = params.get("outcome") ?? "";
  const [typed, setTyped] = useState(q);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [current, setCurrent] = useState<QueueRow | null>(null);
  const [moving, setMoving] = useState<QueueRow | null>(null);
  const qc = useQueryClient();
  const { showToast } = useToast();
  const locks = useWorkLocks("cod_task");
  /** Orders of the customer on the phone that were handled in this call. */
  const answered = useRef(new Set<string>());
  const open = view !== "resolved" && view !== "team";
  const [movingMany, setMovingMany] = useState<{ from: string | null; fromName?: string | null; taskIds?: string[] } | null>(null);
  const [rules, setRules] = useState(false);
  const { locale } = useLocale();
  // A link or a button that changes the search also changes the box.
  useEffect(() => setTyped(q), [q]);
  const patch = useCallback((change: Record<string, string>) => {
    setSelected(new Set());
    setParams((old) => {
      const now = new URLSearchParams(old);
      if (!("page" in change)) now.delete("page");
      for (const [key, value] of Object.entries(change)) {
        if (value === "" || (key === "page" && value === "1") || (key === "list" && value === "due")) now.delete(key);
        else now.set(key, value);
      }
      return now;
    }, { replace: true });
  }, [setParams]);
  const go = (v: View) => patch({ list: v });

  const queue = useQuery({
    queryKey: ["confirmations", "queue", open ? view : "due", q, page, filters],
    queryFn: () => getCallQueue({ filter: open ? view : "due", q, page, pageSize: PAGE_SIZE, ...filters }),
    enabled: open,
    placeholderData: keepPreviousData,
    // Planned calls come due by themselves.
    refetchInterval: 60_000,
  });
  const callers = useQuery({ queryKey: ["confirmations", "callers"], queryFn: listCallers, enabled: view !== "team" });
  const govs = useQuery({ queryKey: ["governorates"], queryFn: listGovernorates, staleTime: Infinity });
  const report = useQuery({ queryKey: ["confirmations-report"], queryFn: () => getConfirmationsReport({}), enabled: canReport });
  const refresh = () => {
    for (const key of ["confirmations", "confirmations-report", "attention", "calls"]) void qc.invalidateQueries({ queryKey: [key] });
  };
  const onError = (e: unknown) => {
    refresh();
    showToast("error", problemMessage(e, t("confirm.error")));
  };

  const next = useMutation({
    mutationFn: takeNextCustomer,
    onSuccess: ({ task }) => {
      refresh();
      answered.current.clear();
      setCurrent(task);
      if (!task) showToast("info", t("call.none"));
    },
    onError,
  });
  const assign = useMutation({
    mutationFn: (v: { row: QueueRow; to: string | null }) => assignCustomer(v.row.taskId, v.to, v.row.assignedTo),
    onSuccess: (_r, { row, to }) => {
      refresh();
      setMoving(null);
      showToast("success", t(to === null ? "call.gaveBack" : to === me ? "call.took" : "call.moved", { order: row.orderNumber }));
    },
    onError,
  });
  // Another waiting order of the customer on the phone. False when it was answered meanwhile.
  const openTask = async (taskId: string): Promise<boolean> => {
    try {
      const found = await getCallTask(taskId);
      if (found) setCurrent(found);
      return found !== null;
    } catch (e) {
      onError(e);
      return true;
    }
  };
  const bulk = useMutation({
    mutationFn: () => bulkSendConfirmations(chosen),
    onSuccess: (r) => {
      setSelected(new Set());
      refresh();
      showToast("success", t("confirm.bulkSent", { n: r.results.filter((x) => x.sent).length }));
      const skipped = r.results.filter((x) => !x.sent).length;
      if (skipped > 0) showToast("warning", t("confirm.bulkSkipped", { n: skipped }));
    },
    onError,
  });

  const rows = queue.data?.rows ?? [];
  // Rows leave the list as they are answered: never stay on a page that is gone.
  const lastPage = Math.max(1, Math.ceil((queue.data?.total ?? 0) / PAGE_SIZE));
  useEffect(() => {
    if (queue.data && !queue.isPlaceholderData && page > lastPage) patch({ page: String(lastPage) });
  }, [queue.data, queue.isPlaceholderData, page, lastPage, patch]);
  // Only what is on the screen: a chosen row may have left the list.
  const chosen = rows.filter((x) => selected.has(x.taskId)).map((x) => x.taskId);
  const counts = queue.data?.counts;
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.taskId));
  const r = report.data;
  const narrowed = q !== "" || Object.values(filters).some((x) => x !== "");
  const moment = (iso: string) => t("orders.placedAt", formatDayAndTime(iso));

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("confirm.title")}
        description={t("confirm.description")}
        actions={canWrite ? (
          <div className="flex flex-wrap gap-2">
            {canRules ? <Button variant="ghost" onClick={() => setRules(true)}>{t("call.rules")}</Button> : null}
            {canMove && open && chosen.length > 0 ? (
              <Button variant="outlined" onClick={() => setMovingMany({ from: null, taskIds: chosen })}>{t("call.many.selected", { n: formatNumber(chosen.length) })}</Button>
            ) : null}
            {open && chosen.length > 0 ? (
              <Button variant="outlined" loading={bulk.isPending} onClick={() => bulk.mutate()}>{t("confirm.sendSelected", { n: formatNumber(chosen.length) })}</Button>
            ) : null}
            <Button loading={next.isPending} onClick={() => next.mutate()}>{t("call.next")}</Button>
          </div>
        ) : null}
      />

      {canReport ? (
        <section aria-label={t("confirm.report")} className="kpi-strip grid grid-cols-2 lg:grid-cols-4">
          <StatCard loading={report.isLoading} label={t("confirm.kpi.open")} value={r ? formatNumber(r.totals.open) : "—"} />
          <StatCard
            loading={report.isLoading}
            label={t("confirm.kpi.rate")}
            value={r && r.totals.confirmed + r.totals.cancelled > 0
              ? `${formatNumber(Math.round((r.totals.confirmed / (r.totals.confirmed + r.totals.cancelled)) * 1000) / 10)}%` : "—"}
            hint={r ? t("confirm.kpi.rateHint", { c: formatNumber(r.totals.confirmed), x: formatNumber(r.totals.cancelled) }) : undefined}
          />
          <StatCard
            loading={report.isLoading}
            label={t("confirm.kpi.speed")}
            value={r?.medianMinutesToConfirm == null ? "—"
              : r.medianMinutesToConfirm < 1 ? t("confirm.underMinute") : t("confirm.minutes", { n: formatNumber(r.medianMinutesToConfirm) })}
          />
          <StatCard
            loading={report.isLoading}
            label={t("confirm.kpi.delivered")}
            value={r?.confirmedDeliveredRate == null ? "—" : `${formatNumber(r.confirmedDeliveredRate)}%`}
            hint={t("confirm.kpi.deliveredHint")}
          />
        </section>
      ) : null}

      <div className="space-y-3">
        <div className="overflow-x-auto">
          <Tabs
            label={t("call.filters")}
            value={view}
            onChange={(v) => go(v as View)}
            items={[
              ...QUEUE_FILTERS.map((f) => ({ id: f, label: counts ? `${t(`call.filter.${f}`)} (${formatNumber(counts[f])})` : t(`call.filter.${f}`) })),
              { id: "resolved", label: t("call.filter.resolved") },
              { id: "team", label: t("call.filter.team") },
            ]}
          />
        </div>
        {view !== "team" ? (
          <>
            <SearchBar
              value={typed}
              onChange={(v) => { setTyped(v); if (v === "") patch({ q: "" }); }}
              onSubmit={(v) => patch({ q: v.trim() })}
              placeholder={t(open ? "call.search" : "call.searchAnswered")}
            />
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <Select label={t(open ? "call.col.owner" : "confirm.col.by")} value={filters.owner} onChange={(e) => patch({ owner: e.target.value })}
                options={[{ value: "", label: t("call.any") }, ...(open ? [{ value: "none", label: t("call.nobody") }] : []),
                  ...(callers.data?.callers ?? []).map((c) => ({ value: c.userId, label: c.userId === me ? t("call.you") : (c.name ?? "—") })),
                  // Someone who left still has a name here.
                  ...(callers.data && filters.owner !== "" && filters.owner !== "none" && !callers.data.callers.some((c) => c.userId === filters.owner)
                    ? [{ value: filters.owner, label: queue.data?.rows.find((x) => x.assignedTo === filters.owner)?.assignedName ?? t("call.leftTeam") }] : [])]} />
              {open ? (
                <>
                  <Select label={t("call.col.last")} value={filters.result} onChange={(e) => patch({ result: e.target.value })}
                    options={[{ value: "", label: t("call.any") }, { value: "never", label: t("call.never") },
                      ...CALL_RESULTS.filter((x) => x !== "confirmed" && x !== "cancelled").map((x) => ({ value: x, label: t(`call.result.${x}`) }))]} />
                  {can("customers:read") ? <Select label={t("orders.filter.governorate")} value={filters.governorate} onChange={(e) => patch({ governorate: e.target.value })}
                    options={[{ value: "", label: t("call.any") }, ...(govs.data?.governorates ?? [])
                      .map((g) => ({ value: g.code, label: locale === "ar" ? g.nameAr : g.nameEn })).sort((a, b) => a.label.localeCompare(b.label, locale))]} /> : null}
                </>
              ) : (
                <Select label={t("confirm.col.outcome")} value={outcome} onChange={(e) => patch({ outcome: e.target.value })}
                  options={[{ value: "", label: t("call.any") }, ...OUTCOMES.map((x) => ({ value: x, label: t(x === "closed_elsewhere" ? "call.outcome.closed_elsewhere" : `confirm.outcome.${x}`) }))]} />
              )}
            </div>
          </>
        ) : null}
      </div>

      {view === "team" ? (
        <TeamView
          canMove={canMove}
          onShow={(owner, late) => patch({ list: late ? "late" : "all", owner, q: "", result: "", governorate: "" })}
          onMove={(from, fromName) => setMovingMany({ from, fromName: fromName ?? null })}
        />
      ) : open ? (
        <Card className="p-0">
          {queue.isError && queue.data === undefined ? (
            <ErrorState error={queue.error} onRetry={() => void queue.refetch()} />
          ) : queue.isLoading ? (
            <Skeleton className="m-4 h-40" />
          ) : rows.length === 0 ? (
            <EmptyState
              title={t(narrowed ? "call.emptySearch" : view === "due" ? "call.none" : "call.empty")}
              description={narrowed ? undefined : view === "due" ? t("call.none.hint") : view === "all" ? t("confirm.empty.openHint") : undefined}
            />
          ) : (
            <Table ariaLabel={t("confirm.title")}>
              <THead>
                <TR>
                  {canWrite ? (
                    <TH className="w-10">
                      <input type="checkbox" aria-label={t("confirm.selectAll")} checked={allSelected}
                        onChange={() => setSelected(allSelected ? new Set() : new Set(rows.map((x) => x.taskId)))} />
                    </TH>
                  ) : null}
                  <TH>{t("confirm.col.order")}</TH>
                  <TH>{t("confirm.col.customer")}</TH>
                  <TH>{t("confirm.col.amount")}</TH>
                  <TH>{t("call.col.last")}</TH>
                  <TH>{t("call.col.next")}</TH>
                  <TH>{t("call.col.owner")}</TH>
                  <TH>{t("confirm.col.actions")}</TH>
                </TR>
              </THead>
              <tbody>
                {rows.map((row) => {
                  const mine = row.assignedTo !== null && row.assignedTo === me;
                  const busy = assign.isPending && assign.variables?.row.taskId === row.taskId;
                  return (
                    <TR key={row.taskId}>
                      {canWrite ? (
                        <TD>
                          <input type="checkbox" aria-label={t("confirm.select", { order: row.orderNumber })} checked={selected.has(row.taskId)}
                            onChange={() => setSelected((s) => {
                              const n = new Set(s);
                              if (!n.delete(row.taskId)) n.add(row.taskId);
                              return n;
                            })} />
                        </TD>
                      ) : null}
                      <TD>
                        <Link className="font-mono text-primary hover:underline" to={`/orders/${encodeURIComponent(row.orderId)}`}>{row.orderNumber}</Link>
                        <div className="whitespace-nowrap text-caption text-ink-600">{formatRelative(row.createdAt)}</div>
                      </TD>
                      <TD>
                        <div>{row.customerName ?? "—"}</div>
                        {row.phone ? <PhoneLink phone={row.phone} className="text-caption" /> : null}
                        <div className="mt-1 flex flex-wrap gap-1">
                          {row.alsoWaiting.length > 0 ? <Tag tone="info">{t("call.alsoTag", { n: formatNumber(row.alsoWaiting.length) })}</Tag> : null}
                          {row.tags.map((x) => <Tag key={x.name} tone={x.tone}>{x.name}</Tag>)}
                        </div>
                      </TD>
                      <TD><DueAmount row={row} /></TD>
                      <TD>
                        {row.lastResult ? t(`call.result.${row.lastResult}`) : <span className="text-ink-600">{t("call.never")}</span>}
                        {row.unanswered > 1 ? <div className="text-caption text-ink-600">{t("call.tries", { n: formatNumber(row.unanswered) })}</div> : null}
                      </TD>
                      <TD className="whitespace-nowrap">
                        {row.nextCallAt ? moment(row.nextCallAt)
                          : row.lastResult ? <Tag tone="warning">{t("call.decide")}</Tag> : t("call.anyTime")}
                      </TD>
                      <TD>
                        <div className="flex flex-col items-start gap-1">
                          <span className={row.assignedTo ? "" : "text-ink-600"}>{mine ? t("call.you") : row.assignedTo ? (row.assignedName ?? "—") : t("call.nobody")}</span>
                          <WorkLockBadge locks={locks} id={row.taskId} />
                        </div>
                      </TD>
                      <TD>
                        <div className="flex flex-wrap items-center gap-2">
                          <Button size="sm" variant={canWrite ? "primary" : "outlined"} onClick={() => { answered.current.clear(); setCurrent(row); }}>{t(canWrite ? "call.open" : "call.view")}</Button>
                          {canWrite && me && !row.assignedTo ? (
                            <Button size="sm" variant="outlined" loading={busy} onClick={() => assign.mutate({ row, to: me })}>{t("call.take")}</Button>
                          ) : null}
                          {canWrite && mine ? (
                            <Button size="sm" variant="ghost" loading={busy} onClick={() => assign.mutate({ row, to: null })}>{t("call.giveBack")}</Button>
                          ) : null}
                          {canMove ? <Button size="sm" variant="ghost" disabled={busy} onClick={() => setMoving(row)}>{t("call.move")}</Button> : null}
                        </div>
                      </TD>
                    </TR>
                  );
                })}
              </tbody>
            </Table>
          )}
        </Card>
      ) : (
        <AnsweredList q={q} page={page} by={filters.owner === "none" ? "" : filters.owner} onPage={(p) => patch({ page: String(p) })} outcome={outcome} />
      )}
      {open && queue.data ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-caption text-ink-600">{t("call.total", { n: formatNumber(queue.data.total) })}</span>
          <Pagination page={page} totalPages={lastPage} onPageChange={(p) => patch({ page: String(p) })} />
        </div>
      ) : null}

      {r && r.cancelReasons.length + r.byAgent.length > 0 ? (
        <div className={`grid gap-4 ${r.cancelReasons.length > 0 && r.byAgent.length > 0 ? "lg:grid-cols-2" : ""}`}>
          {r.cancelReasons.length > 0 ? <Card className="p-5">
            <CardHeader title={t("call.report.reasons")} />
            <ul className="divide-y divide-ink-200">
              {r.cancelReasons.map((x) => (
                <li key={x.reason} className="flex justify-between gap-3 py-2"><span>{t(`call.reason.${x.reason}`)}</span><span className="font-semibold">{formatNumber(x.orders)}</span></li>
              ))}
            </ul>
          </Card> : null}
          {r.byAgent.length > 0 ? <Card className="p-5">
            <CardHeader title={t("call.report.people")} />
            <ul className="divide-y divide-ink-200">
              {r.byAgent.map((x) => (
                <li key={x.userId} className="flex flex-wrap justify-between gap-3 py-2">
                  <span>{x.name ?? "—"}</span>
                  <span className="text-ink-600">{t("call.report.person", { calls: formatNumber(x.calls), c: formatNumber(x.confirmed), x: formatNumber(x.cancelled) })}</span>
                </li>
              ))}
            </ul>
          </Card> : null}
        </div>
      ) : null}

      {current ? (
        <CallDrawer
          key={current.taskId}
          row={current}
          locks={locks}
          me={me ?? ""}
          canWrite={canWrite}
          onOther={(taskId) => void openTask(taskId).then((found) => { if (!found) { setCurrent(null); refresh(); showToast("info", t("call.also.answered")); } })}
          onClose={() => { setCurrent(null); refresh(); }}
          onSaved={(more, result) => {
            refresh();
            // A slow save must not close the customer opened meanwhile.
            setCurrent((c) => (c?.taskId === current.taskId ? null : c));
            if (!more) return;
            // Reached, so still on the phone: their other orders come before the next customer, each once.
            answered.current.add(current.taskId);
            const other = result === "confirmed" || result === "cancelled" || result === "changed"
              ? current.alsoWaiting.find((o) => (o.assignedTo === null || o.assignedTo === me) && !answered.current.has(o.taskId)) : undefined;
            if (other) void openTask(other.taskId).then((found) => { if (!found) next.mutate(); });
            else next.mutate();
          }}
        />
      ) : null}
      {movingMany ? (
        <MoveManyDialog {...movingMany} onClose={() => setMovingMany(null)} onMoved={() => { setMovingMany(null); setSelected(new Set()); refresh(); }} />
      ) : null}
      {rules ? <RulesDialog onClose={() => setRules(false)} /> : null}
      {moving ? <MoveDialog row={moving} busy={assign.isPending} onClose={() => setMoving(null)} onMove={(to) => assign.mutate({ row: moving, to })} /> : null}
    </div>
  );
}

function MoveDialog({ row, busy, onClose, onMove }: { row: QueueRow; busy: boolean; onClose: () => void; onMove: (to: string | null) => void }) {
  const t = useT();
  const [to, setTo] = useState("");
  const callers = useQuery({ queryKey: ["confirmations", "callers"], queryFn: listCallers });
  return (
    <Modal
      open
      onClose={onClose}
      title={t("call.move.title", { order: row.orderNumber })}
      footer={
        <>
          {row.assignedTo ? <Button variant="ghost" disabled={busy} onClick={() => onMove(null)}>{t("call.giveBack")}</Button> : null}
          <Button disabled={to === ""} loading={busy} onClick={() => onMove(to)}>{t("call.move")}</Button>
        </>
      }
    >
      {callers.isError ? <ErrorState error={callers.error} onRetry={() => void callers.refetch()} /> : callers.isLoading ? <Skeleton className="h-10" /> : (
        <Select
          label={t("call.move.to")}
          value={to}
          onChange={(e) => setTo(e.target.value)}
          options={[
            { value: "", label: "—" },
            ...(callers.data?.callers ?? []).filter((c) => c.userId !== row.assignedTo)
              .map((c) => ({ value: c.userId, label: t("call.move.open", { name: c.name ?? "—", n: formatNumber(c.open) }) })),
          ]}
        />
      )}
    </Modal>
  );
}
