import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  getFeeEstimates,
  getOrderProfit,
  getOrderProfits,
  importUnitCosts,
  saveFeeEstimates,
  type OrderProfit,
} from "../../lib/api/finance";
import { ApiError } from "../../lib/api/client";
import { problemMessage } from "../../lib/api/problem-message";
import { formatMoney, formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Button, Card, EmptyState, ErrorState, Input, Skeleton, Tag, useToast } from "../../components/ui";
import { UnknownAmount } from "./UnknownAmount";

const money = (minor: number, currency: string) => formatMoney(minor, currency);

function ProfitValue({ p }: { p: OrderProfit }) {
  if (p.profitMinor === null) return <UnknownAmount />;
  return (
    <span className={`font-semibold ${p.profitMinor < 0 ? "text-alert" : "text-success"}`}>
      {money(p.profitMinor, p.currency)}
    </span>
  );
}

/** Money page: every order's real profit, worst first when asked. */
export function OrderProfitTable({ range }: { range: { from?: string; to?: string } }) {
  const t = useT();
  const [losingOnly, setLosingOnly] = useState(false);
  const q = useQuery({ queryKey: ["profit-order", range], queryFn: () => getOrderProfits(range) });
  const rows = (q.data?.orders ?? []).filter((o) => !losingOnly || (o.profitMinor !== null && o.profitMinor < 0));
  // An order with an unknown cost is left out of the totals and counted beside them.
  const priced = rows.filter((o): o is OrderProfit & { profitMinor: number } => o.profitMinor !== null);
  const unknown = rows.length - priced.length;
  const totals = priced.reduce(
    (s, o) => ({ revenue: s.revenue + o.revenueMinor - o.refundsMinor, profit: s.profit + o.profitMinor, currency: o.currency }),
    { revenue: 0, profit: 0, currency: rows[0]?.currency ?? "EGP" },
  );
  return (
    <Card className="p-0">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-200 p-4">
        <div>
          <h2 className="font-semibold">{t("pp.title")}</h2>
          <p className="text-caption text-ink-600">{t("pp.formula")}</p>
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-body2">
          <input type="checkbox" className="h-4 w-4 accent-primary" checked={losingOnly} onChange={(e) => setLosingOnly(e.target.checked)} />
          {t("pp.losingOnly")}
        </label>
      </div>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.isLoading ? (
        <Skeleton className="m-4 h-40" />
      ) : rows.length === 0 ? (
        <EmptyState title={losingOnly ? t("pp.noLosing") : t("pp.empty")} />
      ) : (
        <>
          <div className="flex flex-wrap gap-6 border-b border-ink-200 px-4 py-3 text-body2">
            <span>{t("pp.kept")}: <strong>{money(totals.revenue, totals.currency)}</strong></span>
            <span>{t("pp.profit")}: <strong className={totals.profit < 0 ? "text-alert" : "text-success"}>{money(totals.profit, totals.currency)}</strong></span>
            {totals.revenue > 0 ? <span>{t("pp.margin")}: <strong>{formatNumber(Math.round((totals.profit / totals.revenue) * 1000) / 10)}%</strong></span> : null}
          </div>
          {unknown > 0 || q.data?.hasMore ? (
            <p className="border-b border-ink-200 px-4 py-2 text-caption text-warning-dark">
              {unknown > 0 ? t("pp.unknownCount", { n: formatNumber(unknown), of: formatNumber(rows.length) }) : null}{" "}
              {q.data?.hasMore ? t("pp.latestOnly", { n: formatNumber(q.data.orders.length) }) : null}
            </p>
          ) : null}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[880px] text-body2">
              <thead className="bg-ink-100/60 text-caption font-semibold text-ink-600">
                <tr>
                  <th className="px-4 py-2 text-start">{t("pp.col.order")}</th>
                  <th className="px-4 py-2 text-end">{t("pp.col.revenue")}</th>
                  <th className="px-4 py-2 text-end">{t("pp.col.refunds")}</th>
                  <th className="px-4 py-2 text-end">{t("pp.col.productCost")}</th>
                  <th className="px-4 py-2 text-end">{t("pp.col.shipping")}</th>
                  <th className="px-4 py-2 text-end">{t("pp.col.cod")}</th>
                  <th className="px-4 py-2 text-end">{t("pp.col.profit")}</th>
                  <th className="px-4 py-2 text-end">{t("pp.col.margin")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((o) => (
                  <tr key={o.orderId} className="border-t border-ink-200">
                    <td className="px-4 py-2">
                      <Link to={`/orders/${o.orderId}`} className="font-semibold text-primary hover:underline">{o.orderNumber}</Link>
                      <span className="ms-2 text-caption text-ink-500">{o.customerName ?? ""}</span>
                      {o.linesMissingCost > 0 ? <Tag tone="warning" className="ms-2">{t("pp.noCost")}</Tag> : null}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2 text-end">{money(o.revenueMinor, o.currency)}</td>
                    <td className="whitespace-nowrap px-4 py-2 text-end text-ink-600">{o.refundsMinor ? `−${money(o.refundsMinor, o.currency)}` : "—"}</td>
                    <td className="whitespace-nowrap px-4 py-2 text-end text-ink-600">{o.productCostMinor === null ? <UnknownAmount /> : `−${money(o.productCostMinor, o.currency)}`}</td>
                    <td className="whitespace-nowrap px-4 py-2 text-end text-ink-600">
                      {o.shippingMinor ? `−${money(o.shippingMinor, o.currency)}` : "—"}
                      {o.feesEstimated ? <span title={t("pp.estimated")} className="ms-1 text-warning-dark">*</span> : null}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2 text-end text-ink-600">{o.codFeeMinor ? `−${money(o.codFeeMinor, o.currency)}` : "—"}</td>
                    <td className="whitespace-nowrap px-4 py-2 text-end"><ProfitValue p={o} /></td>
                    <td className="whitespace-nowrap px-4 py-2 text-end">{o.marginPercent === null ? "—" : `${formatNumber(o.marginPercent)}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="px-4 py-3 text-caption text-ink-500">* {t("pp.estimatedNote")}</p>
        </>
      )}
    </Card>
  );
}

/** Order page: where this order's money went. */
export function OrderProfitCard({ orderId }: { orderId: string }) {
  const t = useT();
  const q = useQuery({
    queryKey: ["order-profit", orderId],
    // A cancelled order has no profit: the API answers 404, which is an
    // answer ("nothing to show"), not a failure worth an error message.
    queryFn: async () => {
      try {
        return await getOrderProfit(orderId);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
    retry: false,
  });
  const p = q.data;
  if (!p) return null;
  const line = (label: string, minor: number, sign = "−") =>
    minor ? (
      <div className="flex justify-between gap-2 text-body2">
        <span className="text-ink-600">{label}</span>
        <span>{sign}{money(minor, p.currency)}</span>
      </div>
    ) : null;
  return (
    <Card className="p-6">
      <h2 className="text-subtitle2 font-semibold text-ink-900">{t("pp.cardTitle")}</h2>
      <div className="mt-3 space-y-1.5">
        {line(t("pp.col.revenue"), p.revenueMinor, "")}
        {line(t("pp.col.refunds"), p.refundsMinor)}
        {p.productCostMinor === null ? (
          <div className="flex justify-between gap-2 text-body2">
            <span className="text-ink-600">{t("pp.col.productCost")}</span>
            <UnknownAmount />
          </div>
        ) : line(t("pp.col.productCost"), p.productCostMinor)}
        {line(`${t("pp.col.shipping")}${p.feesEstimated ? " *" : ""}`, p.shippingMinor)}
        {line(`${t("pp.col.cod")}${p.feesEstimated ? " *" : ""}`, p.codFeeMinor)}
        <div className="flex justify-between gap-2 border-t border-ink-200 pt-2 text-body1">
          <span className="font-semibold">{t("pp.col.profit")}</span>
          <span><ProfitValue p={p} />{p.marginPercent !== null ? <span className="ms-2 text-caption text-ink-500">({formatNumber(p.marginPercent)}%)</span> : null}</span>
        </div>
      </div>
      {p.linesMissingCost > 0 ? <p className="mt-2 text-caption text-warning-dark">{t("pp.missingCostNote", { n: p.linesMissingCost })}</p> : null}
      {p.feesEstimated ? <p className="mt-2 text-caption text-ink-500">* {t("pp.estimatedNote")}</p> : null}
    </Card>
  );
}

/** Costs page: paste or upload a CSV of product costs. */
export function CostImportCard() {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [csv, setCsv] = useState("");
  const run = useMutation({
    mutationFn: () => importUnitCosts(csv),
    onSuccess: (r) => {
      showToast(r.updated > 0 ? "success" : "info", t("costimp.result", { updated: r.updated, unchanged: r.unchanged, unknown: r.unknownSkus.length, invalid: r.invalidRows.length }));
      void qc.invalidateQueries();
      setCsv("");
    },
    onError: (e) => showToast("error", problemMessage(e, t("costimp.failed"))),
  });
  return (
    <Card className="space-y-3 p-4">
      <div>
        <h2 className="font-semibold">{t("costimp.title")}</h2>
        <p className="text-caption text-ink-600">{t("costimp.help")}</p>
      </div>
      <label htmlFor="cost-csv" className="sr-only">{t("costimp.title")}</label>
      <textarea
        id="cost-csv"
        dir="ltr"
        rows={5}
        value={csv}
        onChange={(e) => setCsv(e.target.value)}
        placeholder={"sku,cost\n11548-Gray-M,450.50\n1653-DarkGray-30,620"}
        className="w-full rounded border border-ink-300 bg-surface p-2 font-mono text-caption"
      />
      <div className="flex flex-wrap gap-2">
        <input
          ref={fileRef}
          type="file"
          accept=".csv,text/csv,text/plain"
          className="hidden"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (file) setCsv(await file.text());
            e.target.value = "";
          }}
        />
        <Button variant="outlined" onClick={() => fileRef.current?.click()}>{t("costimp.chooseFile")}</Button>
        <Button loading={run.isPending} disabled={!csv.trim()} onClick={() => run.mutate()}>{t("costimp.import")}</Button>
      </div>
    </Card>
  );
}

/** Costs page: shipping and COD fee estimates used until a courier statement arrives. */
export function FeeEstimatesCard() {
  const t = useT();
  const { showToast } = useToast();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["fee-estimates"], queryFn: getFeeEstimates });
  const [shipping, setShipping] = useState("");
  const [cod, setCod] = useState("");
  useEffect(() => {
    if (q.data) {
      setShipping(String(q.data.shippingMinor / 100));
      setCod(String(q.data.codFeePercent));
    }
  }, [q.data]);
  const save = useMutation({
    mutationFn: () => saveFeeEstimates({ shippingMinor: Math.round(Number(shipping) * 100), codFeePercent: Number(cod) }),
    onSuccess: () => {
      showToast("success", t("fe.saved"));
      void qc.invalidateQueries({ queryKey: ["profit-order"] });
      void qc.invalidateQueries({ queryKey: ["order-profit"] });
    },
    onError: (e) => showToast("error", problemMessage(e, t("fe.failed"))),
  });
  const valid = shipping !== "" && cod !== "" && Number(shipping) >= 0 && Number(cod) >= 0 && Number(cod) <= 20;
  return (
    <Card className="space-y-3 p-4">
      <div>
        <h2 className="font-semibold">{t("fe.title")}</h2>
        <p className="text-caption text-ink-600">{t("fe.help")}</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input label={t("fe.shipping")} type="number" min={0} step="0.5" value={shipping} onChange={(e) => setShipping(e.target.value)} />
        <Input label={t("fe.cod")} type="number" min={0} max={20} step="0.1" value={cod} onChange={(e) => setCod(e.target.value)} />
      </div>
      <Button loading={save.isPending} disabled={!valid} onClick={() => save.mutate()}>{t("fe.save")}</Button>
    </Card>
  );
}
