import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";

import { getSupplierAccount, getSupplierLines, type SupplierEntry } from "../../lib/api/supplier-accounts";
import { useApprovedPolicy, useCan } from "../../lib/auth/use-can";
import { formatDate, formatMoney, formatNumber, isoDay } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Button, Card, EmptyState, ErrorState, PageHeader, Skeleton, Table, Tag, TD, TH, THead, TR } from "../../components/ui";
import { SupplierDialog, type SupplierAsk } from "./SupplierDialog";

const dayText = (iso: string) => formatDate(iso, undefined, { year: "numeric", month: "short", day: "numeric" });

/** One supplier: the balance, the rows behind it, and what does not match (G20). */
export function SupplierAccountPage() {
  const t = useT();
  const { id = "" } = useParams();
  const canWrite = useCan("finance:write");
  const approved = useApprovedPolicy();
  const mayPay = useCan("supplier_payments:record");
  const q = useQuery({ queryKey: ["supplier-accounts", id], queryFn: () => getSupplierAccount(id) });
  const [ask, setAsk] = useState<SupplierAsk | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-64" />;

  const a = q.data;
  const m = (n: number, currency = a.currency) => <bdi dir="ltr">{formatMoney(n, currency)}</bdi>;
  const bills = a.open.filter((e) => e.amountMinor > 0);
  const credits = a.open.filter((e) => e.amountMinor < 0);
  const today = isoDay(new Date());
  const nameOf = (e: SupplierEntry) => `${t(`sup.kind.${e.kind}`)}${e.documentNumber ? ` ${e.documentNumber}` : ""}`;
  const entryOf = (entryId: string) => a.entries.find((e) => e.id === entryId) ?? a.open.find((e) => e.id === entryId);
  const mismatched = a.orderLines.filter((l) => (l.receivedQty !== l.billedQty && !(l.beforeOpening && l.receivedQty > l.billedQty)) || (l.billedCostMinor && (l.billedCostMinor.min !== l.orderCostMinor || l.billedCostMinor.max !== l.orderCostMinor)));
  const costGaps = a.orderCosts.filter((o) => o.writtenMinor !== o.billedMinor);
  const last = a.checks[0];

  return (
    <div className="space-y-6">
      <PageHeader
        title={a.supplier.name}
        description={t("sup.terms", { n: formatNumber(a.supplier.paymentTermsDays) })}
        actions={canWrite ? (
          <div className="flex flex-wrap gap-2">
            {approved ? <Link to="/supplier-bills"><Button variant="outlined">{t("nav.supplierBills")}</Button></Link>
              : <Button onClick={() => setAsk({ what: "bill" })}>{t("sup.do.bill")}</Button>}
            {!approved || mayPay ? <Button variant="outlined" onClick={() => setAsk({ what: "pay" })}>{t("sup.do.pay")}</Button> : null}
            {credits.length > 0 ? <Button variant="outlined" onClick={() => setAsk({ what: "refund" })}>{t("sup.do.refund")}</Button> : null}
            <Button variant="ghost" onClick={() => setAsk({ what: "correct", opening: a.entryCount === 0 })}>{t(a.entryCount === 0 ? "sup.do.opening" : "sup.do.correct")}</Button>
          </div>
        ) : undefined}
      />
      <Link to="/finance/suppliers" className="text-body2 text-primary hover:underline">{t("sup.back")}</Link>

      <div className="grid gap-3 sm:grid-cols-3">
        {(a.balances.length ? a.balances : [{ currency: a.currency, balanceMinor: 0 }]).map((b) => (
          <Card key={b.currency} className="p-4">
            <p className="text-body2 text-ink-700">{t(b.balanceMinor < 0 ? "sup.theyHold" : "sup.weOwe")}</p>
            <p className="mt-1 text-h5 font-semibold">{m(Math.abs(b.balanceMinor), b.currency)}</p>
          </Card>
        ))}
        <Card className="p-4">
          <p className="text-body2 text-ink-700">{t("sup.overdue")}</p>
          <p className="mt-1 text-h5 font-semibold">{m(bills.filter((b) => b.dueOn && b.dueOn < today && b.currency === a.currency).reduce((s, b) => s + b.openMinor, 0))}</p>
        </Card>
        <Card className="flex flex-col p-4">
          <p className="text-body2 text-ink-700">{t("sup.check.title")}</p>
          {last ? (
            <p className="mt-1 text-body2">
              {last.theirMinor === last.ourMinor
                ? t("sup.check.same", { day: dayText(last.asOf) })
                : <>{t("sup.check.differs", { day: dayText(last.asOf) })} {m(last.theirMinor - last.ourMinor, last.currency)}</>}
            </p>
          ) : <p className="mt-1 text-body2 text-ink-600">{t("sup.check.never")}</p>}
          {canWrite ? <Button size="sm" variant="ghost" className="mt-auto self-start" onClick={() => setAsk({ what: "check" })}>{t("sup.do.check")}</Button> : null}
        </Card>
      </div>

      {a.open.length > 0 ? (
        <Card className="p-0">
          <h2 className="p-4 font-semibold">{t("sup.open")}</h2>
          <Table ariaLabel={t("sup.open")}>
            <THead><TR><TH>{t("sup.what")}</TH><TH>{t("sup.due")}</TH><TH numeric>{t("sup.amount")}</TH><TH numeric>{t("sup.left")}</TH><TH /></TR></THead>
            <tbody>
              {a.open.map((e) => (
                <TR key={e.id}>
                  <TD>{nameOf(e)}</TD>
                  <TD>{e.dueOn ? <span className={e.dueOn < today ? "text-warning-dark" : ""}>{dayText(e.dueOn)}{e.dueOn < today ? ` · ${t("sup.late")}` : ""}</span> : dayText(e.occurredOn)}</TD>
                  <TD numeric>{m(Math.abs(e.amountMinor), e.currency)}</TD>
                  <TD numeric>{m(e.openMinor, e.currency)}</TD>
                  <TD>
                    {!canWrite ? null : e.amountMinor > 0 ? (
                      <Button size="sm" onClick={() => setAsk({ what: "pay", bill: e })}>{t("sup.do.pay")}</Button>
                    ) : bills.length > 0 ? (
                      <Button size="sm" variant="outlined" onClick={() => setAsk({ what: "use", credit: e })}>{t("sup.do.use")}</Button>
                    ) : null}
                  </TD>
                </TR>
              ))}
            </tbody>
          </Table>
        </Card>
      ) : null}

      {mismatched.length > 0 || costGaps.length > 0 ? (
        <Card className="p-0">
          <div className="p-4">
            <h2 className="font-semibold">{t("sup.gaps")}</h2>
            <p className="text-body2 text-ink-600">{t("sup.gapsHint")}</p>
          </div>
          {mismatched.length > 0 ? (
            <Table ariaLabel={t("sup.gaps")}>
              <THead><TR><TH>{t("sup.order")}</TH><TH>SKU</TH><TH numeric>{t("sup.received")}</TH><TH numeric>{t("sup.billed")}</TH><TH numeric>{t("sup.orderPrice")}</TH><TH numeric>{t("sup.billPrice")}</TH><TH>{t("sup.gap")}</TH></TR></THead>
              <tbody>
                {mismatched.map((l) => (
                  <TR key={l.poLineId}>
                    <TD className="font-mono">{l.poNumber}</TD><TD className="font-mono">{l.sku}</TD>
                    <TD numeric>{formatNumber(l.receivedQty)}</TD><TD numeric>{formatNumber(l.billedQty)}</TD>
                    <TD numeric>{m(l.orderCostMinor, l.currency)}</TD>
                    <TD numeric>{l.billedCostMinor ? <>{m(l.billedCostMinor.min, l.currency)}{l.billedCostMinor.max !== l.billedCostMinor.min ? <> – {m(l.billedCostMinor.max, l.currency)}</> : null}</> : "—"}</TD>
                    <TD>{t(l.receivedQty > l.billedQty ? "sup.gap.noBill" : l.receivedQty < l.billedQty ? "sup.gap.over" : "sup.gap.price")}</TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          ) : null}
          {costGaps.map((o) => (
            <p key={o.poId} className="border-t border-ink-200 px-4 py-2 text-body2">
              <bdi className="font-mono">{o.poNumber}</bdi>: {t("sup.gap.costs")} {m(o.writtenMinor, o.currency)} · {t("sup.gap.costsBilled")} {m(o.billedMinor, o.currency)}
            </p>
          ))}
        </Card>
      ) : null}

      <Card className="p-0">
        <h2 className="p-4 font-semibold">{t("sup.history")}</h2>
        {a.entries.length === 0 ? <EmptyState title={t("sup.noRows")} description={t("sup.noRowsHint")} /> : (
          <Table ariaLabel={t("sup.history")}>
            <THead><TR><TH>{t("sup.day")}</TH><TH>{t("sup.what")}</TH><TH numeric>{t("sup.amount")}</TH><TH>{t("sup.by")}</TH><TH /></TR></THead>
            <tbody>
              {a.entries.map((e) => {
                const covers = a.allocations.filter((x) => x.creditId === e.id);
                return (
                  <TR key={e.id}>
                    <TD>{dayText(e.occurredOn)}</TD>
                    <TD>
                      {e.kind === "bill" || e.kind === "return" ? (
                        <button type="button" aria-expanded={shown === e.id} className="font-medium text-primary hover:underline" onClick={() => setShown(shown === e.id ? null : e.id)}>{nameOf(e)}</button>
                      ) : <span className="font-medium">{nameOf(e)}</span>}
                      {e.reversesId ? <Tag tone="neutral" className="ms-2">{t("sup.isReversal")}</Tag> : e.reversed ? <Tag tone="neutral" className="ms-2">{t("sup.reversed")}</Tag> : null}
                      {e.cashAccount ? <span className="block text-caption text-ink-600">{t(e.amountMinor < 0 ? "sup.fromAccount" : "sup.toAccount", { name: e.cashAccount })}</span>
                        : (e.kind === "payment" || e.kind === "refund") && !e.reversesId ? <span className="block text-caption text-ink-600">{t("sup.noAccount")}</span> : null}
                      {e.reverseReason ?? e.note ? <span className="block text-caption text-ink-600">{e.reverseReason ?? e.note}</span> : null}
                      {covers.map((x) => {
                        const debit = entryOf(x.debitId);
                        return (
                          <span key={x.debitId} className="block text-caption text-ink-600">
                            {t("sup.covers", { what: debit ? nameOf(debit) : "—" })} {m(x.amountMinor, e.currency)}
                            {canWrite ? <button type="button" className="ms-2 text-primary hover:underline" onClick={() => setAsk({ what: "free", creditId: x.creditId, debitId: x.debitId })}>{t("sup.do.free")}</button> : null}
                          </span>
                        );
                      })}
                      {shown === e.id ? <EntryLines entry={e} /> : null}
                    </TD>
                    <TD numeric>{e.amountMinor > 0 ? "+" : ""}{m(e.amountMinor, e.currency)}</TD>
                    <TD>{e.createdBy ?? "—"}</TD>
                    <TD>
                      {canWrite && !e.reversesId && !e.reversed ? (
                        <div className="flex flex-wrap gap-1">
                          {e.kind === "bill" ? <Button size="sm" variant="ghost" onClick={() => setAsk({ what: "credit", bill: e })}>{t("sup.do.credit")}</Button> : null}
                          <Button size="sm" variant="ghost" onClick={() => setAsk({ what: "reverse", entry: e })}>{t("sup.do.reverse")}</Button>
                        </div>
                      ) : null}
                    </TD>
                  </TR>
                );
              })}
            </tbody>
          </Table>
        )}
        {a.entryCount > a.entries.length ? <p className="p-4 text-caption text-ink-600">{t("sup.more", { shown: formatNumber(a.entries.length), all: formatNumber(a.entryCount) })}</p> : null}
      </Card>
      {ask ? <SupplierDialog ask={ask} account={a} onClose={() => setAsk(null)} /> : null}
    </div>
  );
}

function EntryLines({ entry }: { entry: SupplierEntry }) {
  const t = useT();
  const q = useQuery({ queryKey: ["supplier-accounts", "lines", entry.id], queryFn: () => getSupplierLines(entry.id) });
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-8" />;
  return (
    <ul role="list" className="mt-1 space-y-0.5 text-caption text-ink-700">
      {q.data.lines.map((l) => (
        <li key={l.id}>
          {l.kind === "goods" || l.kind === "returned" ? (l.sku ?? l.description) : `${t(`sup.extra.${l.kind}`)}${l.description ? ` · ${l.description}` : ""}`}
          {l.poNumber ? ` · ${l.poNumber}` : ""}
          {l.quantity !== null ? <> · <bdi dir="ltr">{formatNumber(l.quantity)} × {formatMoney(l.unitCostMinor ?? 0, entry.currency)}</bdi></> : null}
          {" = "}<bdi dir="ltr">{formatMoney(l.amountMinor, entry.currency)}</bdi>
          {l.returnedQty > 0 ? ` · ${t("sup.returnedQty", { n: formatNumber(l.returnedQty) })}` : ""}
        </li>
      ))}
    </ul>
  );
}
