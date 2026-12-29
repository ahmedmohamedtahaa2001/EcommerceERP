import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  assignCustomer, getCallQueue, listCallers, QUEUE_FILTERS, takeNextCustomer, type QueueFilter, type QueueRow,
} from "../../lib/api/call-queue";
import { bulkSendConfirmations, getConfirmationsReport, listConfirmations } from "../../lib/api/finance";
import { problemMessage } from "../../lib/api/problem-message";
import { useSession } from "../../lib/auth/store";
import { formatDayAndTime, formatMoney, formatNumber, formatPhone, formatRelative } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { useWorkLocks } from "../../lib/work-locks/useWorkLocks";
import { WorkLockBadge } from "../../components/work-lock/WorkLockControl";
import {
  Button, Card, CardHeader, EmptyState, ErrorState, Modal, PageHeader, Pagination, SearchBar, Select, Skeleton, StatCard, Table, Tabs, Tag, TD, TH,
  THead, TR, useToast,
} from "../../components/ui";
import { CallDrawer } from "./CallDrawer";

const PAGE_SIZE = 25;
type View = QueueFilter | "resolved";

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
  const canMove = canWrite && can("users:write");
  const [params, setParams] = useSearchParams();
  const asked = params.get("list");
  const view: View = asked === "resolved" || (QUEUE_FILTERS as readonly string[]).includes(asked ?? "") ? (asked as View) : "due";
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [current, setCurrent] = useState<QueueRow | null>(null);
  const [moving, setMoving] = useState<QueueRow | null>(null);
  const qc = useQueryClient();
  const { showToast } = useToast();
  const locks = useWorkLocks("cod_task");
  const open = view !== "resolved";
  const go = (v: View) => {
    setSelected(new Set());
    setPage(1);
    setParams(v === "due" ? {} : { list: v }, { replace: true });
  };

  const queue = useQuery({
    queryKey: ["confirmations", "queue", open ? view : "due", q, page],
    queryFn: () => getCallQueue({ filter: open ? view : "due", q, page, pageSize: PAGE_SIZE }),
    placeholderData: keepPreviousData,
    // Planned calls come due by themselves.
    refetchInterval: 60_000,
  });
  const answered = useQuery({ queryKey: ["confirmations", "resolved"], queryFn: () => listConfirmations("resolved"), enabled: !open });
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
    if (queue.data && !queue.isPlaceholderData && page > lastPage) setPage(lastPage);
  }, [queue.data, queue.isPlaceholderData, page, lastPage]);
  // Only what is on the screen: a chosen row may have left the list.
  const chosen = rows.filter((x) => selected.has(x.taskId)).map((x) => x.taskId);
  const counts = queue.data?.counts;
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.taskId));
  const r = report.data;
  const moment = (iso: string) => t("orders.placedAt", formatDayAndTime(iso));

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("confirm.title")}
        description={t("confirm.description")}
        actions={canWrite ? (
          <div className="flex flex-wrap gap-2">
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
            ]}
          />
        </div>
        {open ? (
          <SearchBar
            value={typed}
            onChange={(v) => { setTyped(v); if (v === "") { setQ(""); setPage(1); } }}
            onSubmit={(v) => { setQ(v.trim()); setPage(1); }}
            placeholder={t("call.search")}
          />
        ) : null}
      </div>

      {open ? (
        <Card className="p-0">
          {queue.isError && queue.data === undefined ? (
            <ErrorState error={queue.error} onRetry={() => void queue.refetch()} />
          ) : queue.isLoading ? (
            <Skeleton className="m-4 h-40" />
          ) : rows.length === 0 ? (
            <EmptyState
              title={t(q ? "call.emptySearch" : view === "due" ? "call.none" : "call.empty")}
              description={q ? undefined : view === "due" ? t("call.none.hint") : view === "all" ? t("confirm.empty.openHint") : undefined}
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
                        {row.phone ? <a className="font-mono text-caption text-primary" dir="ltr" href={`tel:${row.phone}`}>{formatPhone(row.phone)}</a> : null}
                      </TD>
                      <TD>{formatMoney(row.amountMinor, row.currency)}</TD>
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
                          <Button size="sm" variant={canWrite ? "primary" : "outlined"} onClick={() => setCurrent(row)}>{t(canWrite ? "call.open" : "call.view")}</Button>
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
        <Card className="p-0">
          {answered.isError && answered.data === undefined ? (
            <ErrorState error={answered.error} onRetry={() => void answered.refetch()} />
          ) : answered.isLoading ? (
            <Skeleton className="m-4 h-40" />
          ) : (answered.data?.confirmations ?? []).length === 0 ? (
            <EmptyState title={t("confirm.empty.resolved")} />
          ) : (
            <Table ariaLabel={t("call.filter.resolved")}>
              <THead>
                <TR>
                  <TH>{t("confirm.col.order")}</TH>
                  <TH>{t("confirm.col.customer")}</TH>
                  <TH>{t("confirm.col.amount")}</TH>
                  <TH>{t("confirm.col.outcome")}</TH>
                  <TH>{t("confirm.col.by")}</TH>
                </TR>
              </THead>
              <tbody>
                {answered.data!.confirmations.map((row) => (
                  <TR key={row.taskId}>
                    <TD><Link className="font-mono text-primary hover:underline" to={`/orders/${encodeURIComponent(row.orderId)}`}>{row.orderNumber}</Link></TD>
                    <TD>{row.customerName ?? "—"}</TD>
                    <TD>{formatMoney(row.amountMinor, row.currency)}</TD>
                    <TD className={row.outcome === "confirmed" ? "text-success" : row.outcome === "cancelled" ? "text-alert" : ""}>
                      {row.outcome === "closed_elsewhere" ? t("call.outcome.closed_elsewhere") : t(`confirm.outcome.${row.outcome ?? "no_answer"}`)}
                    </TD>
                    <TD className="text-caption text-ink-600">
                      {row.outcome === "closed_elsewhere" ? "—" : row.source === "customer_reply" ? t("confirm.byCustomer") : (row.confirmedByName ?? t("confirm.byTeam"))}
                    </TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      )}
      {open && queue.data ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-caption text-ink-600">{t("call.total", { n: formatNumber(queue.data.total) })}</span>
          <Pagination page={page} totalPages={lastPage} onPageChange={(p) => { setSelected(new Set()); setPage(p); }} />
        </div>
      ) : null}

      {r && r.cancelReasons.length + r.byAgent.length > 0 ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card className="p-5">
            <CardHeader title={t("call.report.reasons")} />
            <ul className="divide-y divide-ink-200">
              {r.cancelReasons.map((x) => (
                <li key={x.reason} className="flex justify-between gap-3 py-2"><span>{t(`call.reason.${x.reason}`)}</span><span className="font-semibold">{formatNumber(x.orders)}</span></li>
              ))}
            </ul>
          </Card>
          <Card className="p-5">
            <CardHeader title={t("call.report.people")} />
            <ul className="divide-y divide-ink-200">
              {r.byAgent.map((x) => (
                <li key={x.userId} className="flex flex-wrap justify-between gap-3 py-2">
                  <span>{x.name ?? "—"}</span>
                  <span className="text-ink-600">{t("call.report.person", { calls: formatNumber(x.calls), c: formatNumber(x.confirmed), x: formatNumber(x.cancelled) })}</span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      ) : null}

      {current ? (
        <CallDrawer
          key={current.taskId}
          row={current}
          locks={locks}
          canWrite={canWrite}
          onClose={() => { setCurrent(null); refresh(); }}
          onSaved={(more) => {
            refresh();
            // A slow save must not close the customer opened meanwhile.
            setCurrent((c) => (c?.taskId === current.taskId ? null : c));
            if (more) next.mutate();
          }}
        />
      ) : null}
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
