import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";

import { Button, ErrorState, PageHeader, Skeleton } from "../../components/ui";
import { getLay } from "../../lib/api/manufacturing";
import { formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Barcode } from "./CuttingDialogs";

/**
 * Bundle tickets for one cut lay, ready to print: one ticket per bundle with
 * a scannable barcode of its code, the size, quantity, roll and shade.
 * Printing shows only the tickets (`print-area`).
 */
export function BundleTicketsPage() {
  const t = useT();
  const { layId = "" } = useParams<{ layId: string }>();
  const q = useQuery({ queryKey: ["mfg-lay", layId], queryFn: () => getLay(layId) });
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.isLoading || !q.data) return <Skeleton className="h-64" />;
  const { lay, bundles } = q.data;
  return (
    <div className="space-y-6">
      <PageHeader
        title={t("mfg.ticket.title", { number: lay.number })}
        description={t("mfg.ticket.description", { count: formatNumber(bundles.length), pieces: formatNumber(lay.pieces ?? 0) })}
        actions={bundles.length > 0 ? <Button onClick={() => window.print()}>{t("mfg.ticket.print")}</Button> : undefined}
      />
      <div className="print-area grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 print:grid-cols-3 print:gap-2">
        {bundles.map((b) => (
          <div
            // Printed tickets: barcodes must be pure black on white in every theme.
            key={b.id} className="break-inside-avoid rounded border border-ink-300 bg-[#FFFFFF] p-3 text-[#000000]">
            <div dir="ltr">
              <Barcode value={b.code} />
              <p className="mt-1 text-center font-mono text-body-sm font-semibold">{b.code}</p>
            </div>
            <div className="mt-2 flex items-baseline justify-between gap-2">
              <span className="text-lg font-bold">{b.variantTitle}</span>
              <span className="text-lg font-bold">× {formatNumber(b.quantity)}</span>
            </div>
            <p className="text-caption">{b.productName} · <bdi className="font-mono">{b.sku}</bdi></p>
            <p className="text-caption">
              <bdi>{b.moNumber}</bdi>
              {b.rollCode ? <> · {t("mfg.roll.roll")} <bdi>{b.rollCode}</bdi></> : null}
              {b.dyeLot ? <> · <bdi>{t("mfg.roll.dyeLotShort", { lot: b.dyeLot })}</bdi></> : null}
              {b.shade ? <> · <bdi>{b.shade}</bdi></> : null}
            </p>
          </div>
        ))}
      </div>
      <p className="text-body-sm print:hidden">
        <Link className="text-primary hover:underline" to={`/manufacturing/orders/${lay.moId}`}>{t("mfg.ticket.back", { number: lay.moNumber })}</Link>
      </p>
    </div>
  );
}
