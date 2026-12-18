import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  bulkSendConfirmations,
  getConfirmationsReport,
  listConfirmations,
  replyConfirmation,
  resolveConfirmation,
  sendConfirmation,
  type ConfirmationOutcome,
  type ConfirmationRow,
} from "../../lib/api/finance";
import { problemMessage } from "../../lib/api/problem-message";
import { useSession } from "../../lib/auth/store";
import { useT } from "../../lib/i18n";
import { formatMoney, formatNumber, formatPhone, formatRelative } from "../../lib/format";
import { WorkLockControl } from "../../components/work-lock/WorkLockControl";
import { useWorkLocks, type WorkLocks } from "../../lib/work-locks/useWorkLocks";
import { Button, Card, EmptyState, PageHeader, Skeleton, StatCard, Table, Tabs, TD, TH, THead, TR, useToast, ErrorState } from "../../components/ui";

/**
 * COD confirmations (Bosla comparison): every validated cash-on-delivery
 * order waits here until the customer says yes or no. Send the WhatsApp
 * request (one or many), type in what they answered, or record the answer
 * after a call. Confirmed orders go on to packing; cancelled ones release
 * their stock.
 */
export function ConfirmationsPage() {
  const t = useT();
  const { session } = useSession();
  const canWrite = session?.user.permissions?.includes("orders:write") ?? false;
  const canReport = session?.user.permissions?.includes("reports:read") ?? false;
  const [view, setView] = useState<"open" | "resolved">("open");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const qc = useQueryClient();
  const { showToast } = useToast();
  const locks = useWorkLocks("cod_task");

  const list = useQuery({ queryKey: ["confirmations", view], queryFn: () => listConfirmations(view) });
  const report = useQuery({
    queryKey: ["confirmations-report"],
    queryFn: () => getConfirmationsReport({}),
    enabled: canReport,
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["confirmations"] });
    void qc.invalidateQueries({ queryKey: ["confirmations-report"] });
    void qc.invalidateQueries({ queryKey: ["attention"] });
  };

  const bulk = useMutation({
    mutationFn: () => bulkSendConfirmations([...selected]),
    onSuccess: (r) => {
      setSelected(new Set());
      refresh();
      showToast("success", t("confirm.bulkSent", { n: r.results.filter((x) => x.sent).length }));
      const skipped = r.results.filter((x) => !x.sent).length;
      if (skipped > 0) showToast("warning", t("confirm.bulkSkipped", { n: skipped }));
    },
    onError: (e) => showToast("error", problemMessage(e, t("confirm.error"))),
  });

  const rows = list.data?.confirmations ?? [];
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.taskId));
  const r = report.data;

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("confirm.title")}
        description={t("confirm.description")}
        actions={
          canWrite && view === "open" ? (
            <Button disabled={selected.size === 0 || bulk.isPending} onClick={() => bulk.mutate()}>
              {t("confirm.sendSelected", { n: formatNumber(selected.size) })}
            </Button>
          ) : null
        }
      />

      {canReport ? (
        <section aria-label={t("confirm.report")} className="kpi-strip grid grid-cols-2 lg:grid-cols-4">
          <StatCard loading={report.isLoading} label={t("confirm.kpi.open")} value={r ? formatNumber(r.totals.open) : "—"} />
          <StatCard
            loading={report.isLoading}
            label={t("confirm.kpi.rate")}
            value={
              r && r.totals.confirmed + r.totals.cancelled > 0
                ? `${formatNumber(Math.round((r.totals.confirmed / (r.totals.confirmed + r.totals.cancelled)) * 1000) / 10)}%`
                : "—"
            }
            hint={r ? t("confirm.kpi.rateHint", { c: formatNumber(r.totals.confirmed), x: formatNumber(r.totals.cancelled) }) : undefined}
          />
          <StatCard
            loading={report.isLoading}
            label={t("confirm.kpi.speed")}
            value={
              r?.medianMinutesToConfirm == null
                ? "—"
                : r.medianMinutesToConfirm < 1
                  ? t("confirm.underMinute")
                  : t("confirm.minutes", { n: formatNumber(r.medianMinutesToConfirm) })
            }
          />
          <StatCard
            loading={report.isLoading}
            label={t("confirm.kpi.delivered")}
            value={r?.confirmedDeliveredRate == null ? "—" : `${formatNumber(r.confirmedDeliveredRate)}%`}
            hint={t("confirm.kpi.deliveredHint")}
          />
        </section>
      ) : null}

      <Tabs
        value={view}
        onChange={(v) => {
          setSelected(new Set());
          setView(v as "open" | "resolved");
        }}
        items={[
          { id: "open", label: t("confirm.tab.open") },
          { id: "resolved", label: t("confirm.tab.resolved") },
        ]}
      />

      <Card className="p-0">
        {list.isError && list.data === undefined ? (
<ErrorState error={list.error} onRetry={() => void list.refetch()} />
) : list.isLoading ? (
          <Skeleton className="m-4 h-40" />
        ) : rows.length === 0 ? (
          <EmptyState
            title={view === "open" ? t("confirm.empty.open") : t("confirm.empty.resolved")}
            description={view === "open" ? t("confirm.empty.openHint") : undefined}
          />
        ) : (
          <Table ariaLabel={t("confirm.title")}>
            <THead>
              <TR>
                {canWrite && view === "open" ? (
                  <TH className="w-10">
                    <input
                      type="checkbox"
                      aria-label={t("confirm.selectAll")}
                      checked={allSelected}
                      onChange={() =>
                        setSelected(allSelected ? new Set() : new Set(rows.map((x) => x.taskId)))
                      }
                    />
                  </TH>
                ) : null}
                <TH>{t("confirm.col.order")}</TH>
                <TH>{t("confirm.col.customer")}</TH>
                <TH>{t("confirm.col.amount")}</TH>
                <TH>{view === "open" ? t("confirm.col.waiting") : t("confirm.col.outcome")}</TH>
                <TH>{view === "open" ? t("confirm.col.sent") : t("confirm.col.by")}</TH>
                {canWrite && view === "open" ? <TH>{t("confirm.col.actions")}</TH> : null}
              </TR>
            </THead>
            <tbody>
              {rows.map((row) => (
                <ConfirmationRowView
                  key={row.taskId}
                  row={row}
                  locks={locks}
                  view={view}
                  canWrite={canWrite}
                  selected={selected.has(row.taskId)}
                  onToggle={() =>
                    setSelected((s) => {
                      const next = new Set(s);
                      if (next.has(row.taskId)) next.delete(row.taskId);
                      else next.add(row.taskId);
                      return next;
                    })
                  }
                  onChanged={refresh}
                />
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}

function ConfirmationRowView({
  row,
  locks,
  view,
  canWrite,
  selected,
  onToggle,
  onChanged,
}: {
  row: ConfirmationRow;
  locks: WorkLocks;
  view: "open" | "resolved";
  canWrite: boolean;
  selected: boolean;
  onToggle: () => void;
  onChanged: () => void;
}) {
  const t = useT();
  const { showToast } = useToast();
  const [reply, setReply] = useState("");
  const onError = (e: unknown) => showToast("error", problemMessage(e, t("confirm.error")));

  const send = useMutation({
    mutationFn: () => sendConfirmation(row.taskId),
    onSuccess: (r) => {
      onChanged();
      if (r.channel === "simulated") showToast("warning", t("confirm.simulated"));
      else showToast("success", t("confirm.sent", { order: row.orderNumber }));
    },
    onError,
  });
  const resolve = useMutation({
    mutationFn: (outcome: ConfirmationOutcome) => resolveConfirmation(row.taskId, outcome),
    onSuccess: (_r, outcome) => {
      onChanged();
      showToast("success", t(`confirm.done.${outcome}`, { order: row.orderNumber }));
    },
    onError,
  });
  const answer = useMutation({
    mutationFn: () => replyConfirmation(row.taskId, reply),
    onSuccess: (r) => {
      if (!r.understood) {
        showToast("warning", t("confirm.notUnderstood"));
        return;
      }
      setReply("");
      onChanged();
      showToast("success", t(`confirm.done.${r.outcome}`, { order: row.orderNumber }));
    },
    onError,
  });
  // Someone else is on this customer (e.g. calling them): actions wait for them.
  const blocked = locks.lockedByOther(row.taskId) !== undefined;
  const busy = blocked || send.isPending || resolve.isPending || answer.isPending;
  const open = view === "open";

  return (
    <TR>
      {canWrite && open ? (
        <TD>
          <input
            type="checkbox"
            aria-label={t("confirm.select", { order: row.orderNumber })}
            checked={selected}
            disabled={blocked && !selected}
            onChange={onToggle}
          />
        </TD>
      ) : null}
      <TD>
        <Link className="font-mono text-primary hover:underline" to={`/orders/${encodeURIComponent(row.orderId)}`}>
          {row.orderNumber}
        </Link>
        {row.status === "needs_agent" ? (
          <span className="ms-2 rounded bg-warning/20 px-1.5 text-caption text-ink-800">{t("confirm.needsCall")}</span>
        ) : null}
      </TD>
      <TD>
        <div>{row.customerName ?? "—"}</div>
        <a className="font-mono text-caption text-primary" dir="ltr" href={`tel:${row.phone}`}>
          {formatPhone(row.phone)}
        </a>
      </TD>
      <TD>{formatMoney(row.amountMinor, row.currency)}</TD>
      <TD>
        {open ? (
          formatRelative(row.createdAt)
        ) : (
          <span className={row.outcome === "confirmed" ? "text-success" : row.outcome === "cancelled" ? "text-alert" : ""}>
            {t(`confirm.outcome.${row.outcome ?? "no_answer"}`)}
          </span>
        )}
      </TD>
      <TD className="text-caption text-ink-600">
        {open
          ? row.sends > 0 && row.lastSentAt
            ? t("confirm.sentTimes", { n: formatNumber(row.sends), when: formatRelative(row.lastSentAt) })
            : t("confirm.notSent")
          : row.source === "customer_reply"
            ? t("confirm.byCustomer")
            : (row.confirmedByName ?? t("confirm.byTeam"))}
      </TD>
      {canWrite && open ? (
        <TD>
          <div className="flex flex-wrap items-center gap-2">
            <WorkLockControl locks={locks} id={row.taskId} />
            <Button size="sm" variant="outlined" disabled={busy} onClick={() => send.mutate()}>
              {row.sends > 0 ? t("confirm.resend") : t("confirm.send")}
            </Button>
            <Button size="sm" disabled={busy} onClick={() => resolve.mutate("confirmed")}>
              {t("confirm.markConfirmed")}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => resolve.mutate("cancelled")}>
              {t("confirm.markCancelled")}
            </Button>
            <Button size="sm" variant="text" disabled={busy} onClick={() => resolve.mutate("no_answer")}>
              {t("confirm.markNoAnswer")}
            </Button>
            <form
              className="flex items-center gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                if (reply.trim()) answer.mutate();
              }}
            >
              <input
                aria-label={t("confirm.replyLabel", { order: row.orderNumber })}
                placeholder={t("confirm.replyPlaceholder")}
                value={reply}
                onChange={(e) => setReply(e.target.value)}
                className="h-8 w-36 rounded border border-ink-300 bg-surface px-2 text-body2"
              />
              <Button size="sm" variant="secondary" type="submit" disabled={busy || !reply.trim()}>
                {t("confirm.replySubmit")}
              </Button>
            </form>
          </div>
        </TD>
      ) : null}
    </TR>
  );
}
