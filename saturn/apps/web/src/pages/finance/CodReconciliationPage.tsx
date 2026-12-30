import { useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { ApiError } from "../../lib/api/client";
import {
  getCodReport,
  importSettlement,
  type CodOrderRow,
  type RepeatChoice,
  type SettlementImportResult,
} from "../../lib/api/finance";
import { problemCode, problemMessage } from "../../lib/api/problem-message";
import { formatDate, formatMoney, formatNumber, isoDay } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Button, Card, EmptyState, ErrorState, Modal, PageHeader, Segmented, Skeleton, StatCard, Tag, useToast } from "../../components/ui";
import { PayoutsPanel } from "./PayoutsPanel";

const DAY = 86_400_000;
// Local calendar day: a UTC date is yesterday's after midnight in Cairo.
const iso = isoDay;
const TONE = { paid: "success", short: "alert", over: "warning", unpaid: "warning" } as const;

/** What an import may need the person to look at, most important first. */
const WARNINGS = ["overCollected", "reopened", "addedToEarlier", "otherCurrency", "noCodPayment", "rowsWithoutTracking"] as const;

interface PendingImport {
  carrier: string;
  content: string;
}

function ImportResult({ result }: { result: SettlementImportResult }) {
  const t = useT();
  const warnings = WARNINGS.filter((key) => result[key] > 0);
  const facts = (["collected", "partial", "skippedRepeats"] as const).filter((key) => result[key] > 0);
  return (
    <Card variant={warnings.length > 0 ? "alert" : "panel"} className="p-4" role="status">
      <h2 className="font-semibold">{t("codr.result.title")}</h2>
      <p className="text-body2 text-ink-700">
        {t("codr.imported", { lines: result.imported, matched: result.matched, unmatched: result.unmatched })}
      </p>
      <ul className="mt-2 list-disc space-y-1 ps-5 text-body2">
        {facts.map((key) => <li key={key}>{t(`codr.result.${key}`, { n: formatNumber(result[key]) })}</li>)}
        {warnings.map((key) => (
          <li key={key} className="font-semibold text-warning-dark">{t(`codr.result.${key}`, { n: formatNumber(result[key]) })}</li>
        ))}
      </ul>
    </Card>
  );
}

/**
 * COD reconciliation: import the courier's statement, then see — for every
 * delivered cash-on-delivery order — what should have come in, what the
 * statements report collected, the fees, and what is still outstanding. The
 * statements don't show whether the courier transferred the money.
 */
export function CodReconciliationPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "payouts" ? "payouts" : "orders";
  return (
    <div className="space-y-6">
      <PageHeader
        title={t("codr.title")}
        description={t(tab === "payouts" ? "payout.description" : "codr.description")}
        actions={
          <Segmented
            ariaLabel={t("codr.title")}
            value={tab}
            onChange={(next) => setParams(next === "payouts" ? { tab: next } : {}, { replace: true })}
            options={[{ value: "orders", label: t("payout.tab.orders") }, { value: "payouts", label: t("payout.tab.payouts") }]}
          />
        }
      />
      {tab === "payouts" ? <PayoutsPanel /> : <CollectionsPanel />}
    </div>
  );
}

function CollectionsPanel() {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [days, setDays] = useState(30);
  const [filter, setFilter] = useState<"all" | "unpaid" | "short" | "over">("all");
  const [carrier, setCarrier] = useState("bosta");
  const range = useMemo(() => ({ from: iso(new Date(Date.now() - days * DAY)), to: iso(new Date()) }), [days]);
  const q = useQuery({ queryKey: ["cod-report", range], queryFn: () => getCodReport(range) });
  const [result, setResult] = useState<SettlementImportResult | null>(null);
  // The file the server refused because lines may count cash twice, until the person decides.
  const [repeats, setRepeats] = useState<{ file: PendingImport; params: Record<string, string> } | null>(null);
  const upload = useMutation({
    mutationFn: (input: PendingImport & { repeats?: RepeatChoice }) => importSettlement(input),
    onSuccess: (r) => {
      setRepeats(null);
      setResult(r.duplicate || r.fileId === null ? null : r);
      showToast(
        r.duplicate || r.fileId === null ? "info" : "success",
        r.duplicate ? t("codr.duplicate") : r.fileId === null ? t("codr.nothingNew", { n: formatNumber(r.skippedRepeats) }) : t("codr.imported", { lines: r.imported, matched: r.matched, unmatched: r.unmatched }),
      );
      void qc.invalidateQueries();
    },
    onError: (e, { carrier: from, content }) => {
      if (e instanceof ApiError && problemCode(e) === "settlement-repeats") {
        setRepeats({ file: { carrier: from, content }, params: e.problem.params ?? {} });
        // Our own message: without one, the app-wide notifier would report an error.
        showToast("info", t("codr.repeats.toast"));
        return;
      }
      showToast("error", problemMessage(e, t("codr.importFailed")));
    },
  });
  const allowed = q.data?.importsAllowedFor.includes(carrier) ?? false;
  const s = q.data?.summary;
  const cur = s?.currency ?? "EGP";
  const rows = (q.data?.orders ?? []).filter((o) => filter === "all" || o.status === filter);

  return (
    <div className="space-y-6">
      <Card className="flex flex-wrap items-end gap-3 p-4">
        <label className="flex flex-col gap-1 text-body2">
          <span className="font-semibold">{t("codr.carrier")}</span>
          <select value={carrier} onChange={(e) => setCarrier(e.target.value)} className="h-10 rounded border border-ink-300 bg-surface px-2">
            <option value="bosta">Bosta</option>
            <option value="posta">Egypt Post</option>
            <option value="jt">J&T</option>
          </select>
        </label>
        <input
          ref={fileRef}
          type="file"
          accept=".csv,text/csv,text/plain"
          className="hidden"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (file) upload.mutate({ carrier, content: await file.text() });
            e.target.value = "";
          }}
        />
        <Button loading={upload.isPending} disabled={!allowed} onClick={() => fileRef.current?.click()}>{t("codr.import")}</Button>
        {q.data && !allowed ? (
          <p className="max-w-xl rounded-md border border-warning/30 bg-warning-light/60 px-3 py-2 text-body2 text-ink-800" role="note">{t("codr.importBlocked")}</p>
        ) : (
          <p className="max-w-xl text-caption text-ink-600">{t("codr.importHelp")}</p>
        )}
        <label className="ms-auto flex flex-col gap-1 text-body2">
          <span className="font-semibold">{t("codr.period")}</span>
          <select value={days} onChange={(e) => setDays(Number(e.target.value))} className="h-10 rounded border border-ink-300 bg-surface px-2">
            {[7, 30, 90, 365].map((d) => <option key={d} value={d}>{t("codr.lastDays", { n: d })}</option>)}
          </select>
        </label>
      </Card>

      {result ? <ImportResult result={result} /> : null}

      <section className="grid grid-cols-2 gap-3 md:grid-cols-3" aria-label={t("codr.summary")}>
        <StatCard loading={q.isLoading} label={t("codr.expected")} value={s ? formatMoney(s.expectedMinor, cur) : "—"} hint={s ? t("codr.ordersN", { n: formatNumber(s.orders) }) : undefined} />
        <StatCard loading={q.isLoading} label={t("codr.paid")} value={s ? formatMoney(s.paidMinor, cur) : "—"} />
        <StatCard loading={q.isLoading} label={t("codr.fees")} value={s ? formatMoney(s.feesMinor, cur) : "—"} hint={s ? (s.feesUnknownOrders > 0 ? t("codr.feesUnknown", { n: formatNumber(s.feesUnknownOrders) }) : `${t("codr.net")}: ${formatMoney(s.netMinor, cur)}`) : undefined} />
        <StatCard loading={q.isLoading} label={t("codr.unpaid")} value={s ? formatMoney(s.unpaidMinor, cur) : "—"} hint={s ? t("codr.ordersN", { n: formatNumber(s.unpaidOrders) }) : undefined} />
        <StatCard loading={q.isLoading} label={t("codr.short")} value={s ? formatMoney(s.shortMinor, cur) : "—"} hint={s ? t("codr.ordersN", { n: formatNumber(s.shortOrders) }) : undefined} />
        <StatCard loading={q.isLoading} label={t("codr.over")} value={s ? formatMoney(s.overMinor, cur) : "—"} hint={s ? t("codr.ordersN", { n: formatNumber(s.overOrders) }) : undefined} />
      </section>

      {(q.data?.otherCurrencies ?? []).length > 0 ? (
        <Card className="p-4">
          <h2 className="font-semibold">{t("codr.otherCurrencies")}</h2>
          <ul className="mt-1 space-y-1 text-body2 text-ink-700">
            {q.data!.otherCurrencies.map((o) => (
              <li key={o.currency}>
                {t("codr.otherCurrencyLine", {
                  n: formatNumber(o.orders),
                  expected: formatMoney(o.expectedMinor, o.currency),
                  collected: formatMoney(o.paidMinor, o.currency),
                  outstanding: formatMoney(o.unpaidMinor + o.shortMinor, o.currency),
                })}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <Card className="p-0">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-200 p-4">
          <h2 className="font-semibold">{t("codr.ordersTitle")}</h2>
          <div className="flex flex-wrap gap-2">
            {(["all", "unpaid", "short", "over"] as const).map((f) => (
              <Button key={f} size="sm" variant={filter === f ? "primary" : "outlined"} onClick={() => setFilter(f)}>{t(`codr.filter.${f}`)}</Button>
            ))}
          </div>
        </div>
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : q.isLoading ? (
          <Skeleton className="m-4 h-40" />
        ) : rows.length === 0 ? (
          <EmptyState title={t("codr.empty")} description={t("codr.emptyHint")} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-body2">
              <thead className="bg-ink-100/60 text-caption font-semibold text-ink-600">
                <tr>
                  <th className="px-4 py-2 text-start">{t("codr.col.order")}</th>
                  <th className="px-4 py-2 text-start">{t("codr.col.delivered")}</th>
                  <th className="px-4 py-2 text-end">{t("codr.expected")}</th>
                  <th className="px-4 py-2 text-end">{t("codr.paid")}</th>
                  <th className="px-4 py-2 text-end">{t("codr.fees")}</th>
                  <th className="px-4 py-2 text-end">{t("codr.col.outstanding")}</th>
                  <th className="px-4 py-2 text-start">{t("codr.col.status")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((o: CodOrderRow) => (
                  <tr key={o.orderId} className="border-t border-ink-200">
                    <td className="px-4 py-2">
                      <Link to={`/orders/${o.orderId}`} className="font-semibold text-primary hover:underline">{o.orderNumber}</Link>
                      {o.trackingNumber ? <span dir="ltr" className="ms-2 font-mono text-caption text-ink-500">{o.trackingNumber}</span> : null}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2 text-ink-700">{formatDate(o.deliveredAt, undefined, { month: "short", day: "numeric" })}</td>
                    <td className="whitespace-nowrap px-4 py-2 text-end">{formatMoney(o.expectedMinor, o.currency)}</td>
                    <td className="whitespace-nowrap px-4 py-2 text-end">{o.paidMinor === 0 ? "—" : formatMoney(o.paidMinor, o.currency)}</td>
                    <td className="whitespace-nowrap px-4 py-2 text-end text-ink-600">{o.feesMinor === null ? t("money.unknown") : formatMoney(o.feesMinor, o.currency)}</td>
                    <td className={`whitespace-nowrap px-4 py-2 text-end font-semibold ${o.status === "short" ? "text-alert" : ""}`}>
                      {o.outstandingMinor === 0 ? "—" : formatMoney(o.outstandingMinor, o.currency)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2">
                      <Tag tone={TONE[o.status]}>{t(`codr.status.${o.status}`)}</Tag>
                      {o.status === "unpaid" ? <span className="ms-2 text-caption text-ink-500">{t("codr.waiting", { n: o.daysWaiting })}</span> : null}
                      {o.overMinor > 0 ? <span className="ms-2 text-caption text-ink-600">{t("codr.overBy", { amount: formatMoney(o.overMinor, o.currency) })}</span> : null}
                      {o.otherCurrencyLines > 0 ? <span className="ms-2 text-caption text-warning-dark">{t("codr.otherLines", { n: formatNumber(o.otherCurrencyLines) })}</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {(q.data?.unmatched ?? []).length > 0 ? (
        <Card className="p-4">
          <h2 className="font-semibold">{t("codr.unmatchedTitle")}</h2>
          <p className="mb-2 text-caption text-ink-600">{t("codr.unmatchedHelp")}</p>
          <ul className="divide-y divide-ink-200 text-body2">
            {q.data!.unmatched.slice(0, 50).map((u, i) => (
              <li key={`${u.trackingNumber}-${i}`} className="flex justify-between gap-2 py-1.5">
                <span dir="ltr" className="font-mono">{u.trackingNumber}</span>
                <span>{u.amountMinor ? formatMoney(u.amountMinor, u.currency) : `${t("codr.fees")}: ${formatMoney(u.feeMinor, u.currency)}`}</span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <Modal
        open={repeats !== null}
        onClose={() => setRepeats(null)}
        title={t("codr.repeats.title")}
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" disabled={upload.isPending} onClick={() => setRepeats(null)}>{t("action.cancel")}</Button>
            {(["count", "skip"] as const).map((choice) => (
              <Button
                key={choice}
                variant={choice === "skip" ? "primary" : "outlined"}
                loading={upload.isPending && upload.variables?.repeats === choice}
                disabled={upload.isPending}
                onClick={() => { if (repeats) upload.mutate({ ...repeats.file, repeats: choice }); }}
              >
                {t(`codr.repeats.${choice}`)}
              </Button>
            ))}
          </div>
        }
      >
        <div className="space-y-3">
          <p>{t("codr.repeats.body", { count: "", tracking: "", ...repeats?.params })}</p>
          <ul className="list-disc space-y-1 ps-5">
            {(["identical", "added", "fees"] as const)
              .filter((kind) => Number(repeats?.params[kind] ?? 0) > 0)
              .map((kind) => <li key={kind}>{t(`codr.repeats.${kind}`, { n: repeats?.params[kind] ?? "" })}</li>)}
          </ul>
          <p>{t("codr.repeats.skipHelp")}</p>
          <p>{t("codr.repeats.countHelp")}</p>
          <p className="font-semibold">{t("codr.repeats.final")}</p>
        </div>
      </Modal>
    </div>
  );
}
