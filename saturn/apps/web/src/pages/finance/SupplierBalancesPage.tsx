import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";

import { getSupplierBalances } from "../../lib/api/supplier-accounts";
import { formatDate, formatMoney } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Card, EmptyState, ErrorState, PageHeader, Skeleton, Table, Tag, TD, TH, THead, TR } from "../../components/ui";

/** What the business owes each supplier (G20). Every figure is the sum of the supplier's rows. */
export function SupplierBalancesPage() {
  const t = useT();
  const q = useQuery({ queryKey: ["supplier-accounts"], queryFn: getSupplierBalances });
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-64" />;
  const rows = [...q.data.suppliers].sort((a, b) => b.overdueMinor - a.overdueMinor || b.balanceMinor - a.balanceMinor);
  const money = (n: number, currency: string) => (n === 0 ? "—" : <bdi dir="ltr">{formatMoney(n, currency)}</bdi>);
  const totals = [...new Set(rows.map((r) => r.currency))].map((c) => formatMoney(rows.filter((r) => r.currency === c).reduce((s, r) => s + r.balanceMinor, 0), c));
  return (
    <div className="space-y-6">
      <PageHeader title={t("nav.supplierBalances")} description={t("sup.description")} />
      {rows.length === 0 ? (
        <Card className="p-0"><EmptyState title={t("sup.none")} description={t("sup.noneHint")} /></Card>
      ) : (
        <>
          <p className="text-body2 text-ink-700">{t("sup.total")} <strong dir="ltr">{totals.join(" · ")}</strong></p>
          <Card className="p-0">
            <Table ariaLabel={t("nav.supplierBalances")}>
              <THead><TR><TH>{t("sup.supplier")}</TH><TH numeric>{t("sup.owed")}</TH><TH numeric>{t("sup.overdue")}</TH><TH numeric>{t("sup.credit")}</TH><TH numeric>{t("sup.notBilled")}</TH><TH>{t("sup.last")}</TH></TR></THead>
              <tbody>
                {rows.map((r) => (
                  <TR key={`${r.supplierId}${r.currency}`}>
                    <TD><Link to={`/finance/suppliers/${r.supplierId}`} className="font-semibold text-primary hover:underline">{r.name}</Link></TD>
                    <TD numeric>{r.balanceMinor < 0 ? <Tag tone="info">{t("sup.theyOwe", { amount: formatMoney(-r.balanceMinor, r.currency) })}</Tag> : money(r.balanceMinor, r.currency)}</TD>
                    <TD numeric className={r.overdueMinor > 0 ? "text-warning-dark" : ""}>{money(r.overdueMinor, r.currency)}</TD>
                    <TD numeric>{money(r.creditMinor, r.currency)}</TD>
                    <TD numeric>{money(r.receivedNotBilledMinor, r.currency)}</TD>
                    <TD>{r.lastOn ? formatDate(r.lastOn, undefined, { year: "numeric", month: "short", day: "numeric" }) : "—"}</TD>
                  </TR>
                ))}
              </tbody>
            </Table>
          </Card>
          <p className="text-caption text-ink-600">{t("sup.notBilledHint")}</p>
        </>
      )}
    </div>
  );
}
