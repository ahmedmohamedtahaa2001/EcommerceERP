import { useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { getCodReport, importSettlement, type CodOrderRow } from "../../lib/api/finance";
import { problemMessage } from "../../lib/api/problem-message";
import { formatDate, formatMoney, formatNumber, isoDay } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Button, Card, EmptyState, ErrorState, PageHeader, Skeleton, StatCard, Tag, useToast } from "../../components/ui";

const DAY = 86_400_000;
// Local calendar day: a UTC date is yesterday's after midnight in Cairo.
const iso = isoDay;
const TONE = { paid: "success", short: "alert", over: "warning", unpaid: "warning" } as const;

/**
 * COD reconciliation: import the courier's statement, then see — for every
 * delivered cash-on-delivery order — what should have come in, what the
 * courier paid, its fees, and which orders are short or still unpaid.
 */
export function CodReconciliationPage() {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [days, setDays] = useState(30);
  const [filter, setFilter] = useState<"all" | "unpaid" | "short">("all");
  const [carrier, setCarrier] = useState("bosta");
  const range = useMemo(() => ({ from: iso(new Date(Date.now() - days * DAY)), to: iso(new Date()) }), [days]);
  const q = useQuery({ queryKey: ["cod-report", range], queryFn: () => getCodReport(range) });
  const upload = useMutation({
    mutationFn: (content: string) => importSettlement(carrier, content),
    onSuccess: (r) => {
      showToast(
        r.duplicate ? "info" : "success",
        r.duplicate ? t("codr.duplicate") : t("codr.imported", { lines: r.imported, matched: r.matched, unmatched: r.unmatched }),
      );
      void qc.invalidateQueries();
    },
    onError: (e) => showToast("error", problemMessage(e, t("codr.importFailed"))),
  });
  const s = q.data?.summary;
  const cur = q.data?.orders[0]?.currency ?? "EGP";
  const rows = (q.data?.orders ?? []).filter((o) => filter === "all" || o.status === filter);

  return (
    <div className="space-y-6">
      <PageHeader title={t("codr.title")} description={t("codr.description")} />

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
            if (file) upload.mutate(await file.text());
            e.target.value = "";
          }}
        />
        <Button loading={upload.isPending} onClick={() => fileRef.current?.click()}>{t("codr.import")}</Button>
        <p className="max-w-xl text-caption text-ink-600">{t("codr.importHelp")}</p>
        <label className="ms-auto flex flex-col gap-1 text-body2">
          <span className="font-semibold">{t("codr.period")}</span>
          <select value={days} onChange={(e) => setDays(Number(e.target.value))} className="h-10 rounded border border-ink-300 bg-surface px-2">
            {[7, 30, 90, 365].map((d) => <option key={d} value={d}>{t("codr.lastDays", { n: d })}</option>)}
          </select>
        </label>
      </Card>

      <section className="grid grid-cols-2 gap-3 lg:grid-cols-5" aria-label={t("codr.summary")}>
        <StatCard loading={q.isLoading} label={t("codr.expected")} value={s ? formatMoney(s.expectedMinor, cur) : "—"} hint={s ? t("codr.ordersN", { n: formatNumber(s.orders) }) : undefined} />
        <StatCard loading={q.isLoading} label={t("codr.paid")} value={s ? formatMoney(s.paidMinor, cur) : "—"} />
        <StatCard loading={q.isLoading} label={t("codr.fees")} value={s ? formatMoney(s.feesMinor, cur) : "—"} hint={s ? `${t("codr.net")}: ${formatMoney(s.netMinor, cur)}` : undefined} />
        <StatCard loading={q.isLoading} label={t("codr.unpaid")} value={s ? formatMoney(s.unpaidMinor, cur) : "—"} hint={s ? t("codr.ordersN", { n: formatNumber(s.unpaidOrders) }) : undefined} />
        <StatCard loading={q.isLoading} label={t("codr.short")} value={s ? formatMoney(s.shortMinor, cur) : "—"} hint={s ? t("codr.ordersN", { n: formatNumber(s.shortOrders) }) : undefined} />
      </section>

      <Card className="p-0">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-200 p-4">
          <h2 className="font-semibold">{t("codr.ordersTitle")}</h2>
          <div className="flex gap-2">
            {(["all", "unpaid", "short"] as const).map((f) => (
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
                  <th className="px-4 py-2 text-end">{t("codr.col.difference")}</th>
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
                    <td className="whitespace-nowrap px-4 py-2 text-end">{o.status === "unpaid" ? "—" : formatMoney(o.paidMinor, o.currency)}</td>
                    <td className="whitespace-nowrap px-4 py-2 text-end text-ink-600">{o.feesMinor ? formatMoney(o.feesMinor, o.currency) : "—"}</td>
                    <td className={`whitespace-nowrap px-4 py-2 text-end font-semibold ${o.differenceMinor < 0 && o.status !== "unpaid" ? "text-alert" : ""}`}>
                      {o.status === "unpaid" ? "—" : formatMoney(o.differenceMinor, o.currency)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2">
                      <Tag tone={TONE[o.status]}>{t(`codr.status.${o.status}`)}</Tag>
                      {o.status === "unpaid" ? <span className="ms-2 text-caption text-ink-500">{t("codr.waiting", { n: o.daysWaiting })}</span> : null}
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
                <span>{u.amountMinor ? formatMoney(u.amountMinor, cur) : `${t("codr.fees")}: ${formatMoney(u.feeMinor, cur)}`}</span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}
