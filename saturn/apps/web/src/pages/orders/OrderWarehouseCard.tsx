import { useQuery } from "@tanstack/react-query";

import { getWarehouseProgress } from "../../lib/api/warehouse";
import { formatDate } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { ApiError } from "../../lib/api/client";
import { Card, ErrorState, Tag } from "../../components/ui";

type Step = { key: string; done: boolean; detail?: string | undefined };

/**
 * Where the order stands on the warehouse floor: batched, picked, packed
 * (with the packing photo) and handed to the courier. These steps are
 * recorded by the warehouse module and don't change the order status.
 */
export function OrderWarehouseCard({ orderId }: { orderId: string }) {
  const t = useT();
  const query = useQuery({
    queryKey: ["warehouse-progress", orderId],
    queryFn: () => getWarehouseProgress(orderId),
  });
  const p = query.data;
  if (query.isError && !(query.error instanceof ApiError && query.error.status === 403)) {
    return <Card className="p-6"><ErrorState error={query.error} onRetry={() => void query.refetch()} /></Card>;
  }
  if (!p || (!p.inBatch && !p.packedAt)) return null;

  const steps: Step[] = [
    { key: "orders.warehouse.batched", done: p.inBatch },
    {
      key: "orders.warehouse.picked",
      done: p.units > 0 && p.pickedUnits >= p.units,
      detail: t("orders.warehouse.units", { picked: p.pickedUnits, units: p.units }),
    },
    {
      key: "orders.warehouse.packed",
      done: p.packedAt !== null,
      detail: p.packedAt ? formatDate(p.packedAt) : undefined,
    },
    {
      key: "orders.warehouse.handedOver",
      done: p.handedOverAt !== null,
      detail: p.handedOverAt ? formatDate(p.handedOverAt) : undefined,
    },
  ];

  return (
    <Card className="p-6">
      <h2 className="text-subtitle2 font-semibold text-ink-900">{t("orders.warehouse.title")}</h2>
      <ol className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {steps.map((step) => (
          <li key={step.key} className="flex flex-col gap-1">
            <Tag tone={step.done ? "success" : "neutral"}>
              {step.done ? "✓ " : ""}
              {t(step.key)}
            </Tag>
            {step.detail ? <span className="text-caption text-ink-600">{step.detail}</span> : null}
          </li>
        ))}
      </ol>
      {p.photoUrl ? (
        <a href={p.photoUrl} target="_blank" rel="noreferrer" className="mt-4 inline-block">
          {p.photoUrl.startsWith("data:image/") || /\.(jpe?g|png|webp)$/i.test(p.photoUrl) ? (
            <img src={p.photoUrl} alt={t("orders.warehouse.photo")} className="h-28 w-auto rounded border border-ink-200 object-cover" />
          ) : (
            <span className="text-body2 text-primary hover:underline">{t("orders.warehouse.photo")}</span>
          )}
        </a>
      ) : null}
    </Card>
  );
}
