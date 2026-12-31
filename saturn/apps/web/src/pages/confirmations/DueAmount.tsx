import { formatMoney } from "../../lib/format";
import { useT } from "../../lib/i18n";

/** What the customer still pays on delivery: never the total again when they paid all or part of it. */
export function DueAmount({ row }: { row: { amountMinor: number; paidMinor?: number; currency: string } }) {
  const t = useT();
  const paid = row.paidMinor ?? 0;
  if (paid > 0 && row.amountMinor === 0) return <span className="text-success">{t("call.paid")}</span>;
  return (
    <span>
      {formatMoney(row.amountMinor, row.currency)}
      {paid > 0 ? <span className="block text-caption text-ink-600">{t("call.deposit", { paid: formatMoney(paid, row.currency) })}</span> : null}
    </span>
  );
}
