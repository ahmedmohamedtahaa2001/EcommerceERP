import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";

import { createBatch, getWarehouseMetrics, handover, packOrder, pickLine } from "../../lib/api/warehouse";
import { problemMessage } from "../../lib/api/problem-message";
import { useT } from "../../lib/i18n";
import { formatNumber } from "../../lib/format";
import { Button, Card, EmptyState, Input, PageHeader, Skeleton, useToast } from "../../components/ui";

function pct(v: number | null): string {
  return v === null ? "—" : `${formatNumber(Math.round(v * 1000) / 10)}%`;
}

/**
 * Warehouse floor (MR-13 to MR-16): group orders into a pick batch, pick
 * lines, pack by scanning barcodes with a photo, scan parcels at handover,
 * and review per-worker results.
 */
export function WarehousePage() {
  const t = useT();
  const toast = useToast();
  const [orderIds, setOrderIds] = useState("");
  const [batchId, setBatchId] = useState("");
  const [items, setItems] = useState<{ lineId: string; orderNumber: string; sku: string; quantity: number; picked?: number }[]>([]);
  const [pickQty, setPickQty] = useState<Record<string, string>>({});
  const [packOrderId, setPackOrderId] = useState("");
  const [barcodes, setBarcodes] = useState("");
  const [photoUrl, setPhotoUrl] = useState("");
  const [handoverIds, setHandoverIds] = useState("");

  const ids = (text: string) => text.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
  const onError = (e: unknown) => toast.showToast("error", problemMessage(e, t("warehouse.actionFailed")));
  const onOk = (msg: string) => () => toast.showToast("success", msg);

  const batch = useMutation({
    mutationFn: () => createBatch(ids(orderIds)),
    onSuccess: (r) => {
      setBatchId(r.batchId);
      setItems(r.items);
      setPickQty({});
      onOk(t("warehouse.batchCreated"))();
    },
    onError,
  });
  const pick = useMutation({
    mutationFn: (line: { lineId: string; quantity: number }) => pickLine(batchId, line.lineId, line.quantity),
    onSuccess: (r, line) => {
      setItems((s) => s.map((i) => (i.lineId === line.lineId ? { ...i, picked: r.pickedQuantity } : i)));
      onOk(t("warehouse.picked"))();
    },
    onError,
  });
  const pack = useMutation({
    mutationFn: () => packOrder(packOrderId, ids(barcodes), photoUrl),
    onSuccess: onOk(t("warehouse.packed")),
    onError,
  });
  const hand = useMutation({
    mutationFn: () => handover(ids(handoverIds)),
    onSuccess: (r) => toast.showToast("success", t("warehouse.handedOver", { count: r.handedOver })),
    onError,
  });

  const metrics = useQuery({ queryKey: ["warehouse-metrics"], queryFn: () => getWarehouseMetrics({}) });

  return (
    <div className="space-y-6">
      <PageHeader title={t("warehouse.title")} description={t("warehouse.description")} />

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="space-y-3 p-4">
          <h2 className="font-semibold">{t("warehouse.batchTitle")}</h2>
          <Input label={t("warehouse.orderIds")} value={orderIds} onChange={(e) => setOrderIds(e.target.value)} />
          <Button loading={batch.isPending} onClick={() => batch.mutate()}>{t("warehouse.createBatch")}</Button>
          {items.length > 0 ? (
            <ul className="divide-y divide-ink-200 rounded border border-ink-200" aria-label={t("warehouse.currentBatch")}>
              {items.map((i) => {
                const done = (i.picked ?? 0) >= i.quantity;
                return (
                  <li key={i.lineId} className="flex flex-wrap items-center justify-between gap-2 p-2 text-body2">
                    <span>
                      <span className="font-mono">{i.sku}</span>
                      <span className="ms-2 text-caption text-ink-500">{i.orderNumber}</span>
                    </span>
                    {done ? (
                      <span className="font-semibold text-success">✓ {formatNumber(i.quantity)}</span>
                    ) : (
                      <span className="flex items-center gap-1">
                        <input type="number" min={1} max={i.quantity} aria-label={`${t("warehouse.quantity")} ${i.sku}`}
                          value={pickQty[i.lineId] ?? String(i.quantity)}
                          onChange={(e) => setPickQty((s) => ({ ...s, [i.lineId]: e.target.value }))}
                          className="h-8 w-16 rounded border border-ink-300 bg-surface px-2" />
                        <Button size="sm" variant="outlined" disabled={pick.isPending}
                          onClick={() => pick.mutate({ lineId: i.lineId, quantity: Number(pickQty[i.lineId] ?? i.quantity) })}>
                          {t("warehouse.pickAction")}
                        </Button>
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </Card>

        <Card className="space-y-3 p-4">
          <h2 className="font-semibold">{t("warehouse.packTitle")}</h2>
          <Input label={t("warehouse.orderId")} value={packOrderId} onChange={(e) => setPackOrderId(e.target.value)} />
          <label className="block text-body2">
            <span className="font-semibold">{t("warehouse.barcodes")}</span>
            <textarea value={barcodes} onChange={(e) => setBarcodes(e.target.value)} rows={3} className="mt-1 w-full rounded border border-ink-300 p-2 font-mono" />
          </label>
          <Input label={t("warehouse.photoUrl")} value={photoUrl} onChange={(e) => setPhotoUrl(e.target.value)} />
          <Button loading={pack.isPending} onClick={() => pack.mutate()}>{t("warehouse.packAction")}</Button>
          <h2 className="pt-2 font-semibold">{t("warehouse.handoverTitle")}</h2>
          <Input label={t("warehouse.orderIds")} value={handoverIds} onChange={(e) => setHandoverIds(e.target.value)} />
          <Button variant="outlined" loading={hand.isPending} onClick={() => hand.mutate()}>{t("warehouse.handoverAction")}</Button>
        </Card>
      </div>

      <Card className="p-0">
        <h2 className="p-4 font-semibold">{t("warehouse.metricsTitle")}{metrics.data ? ` · ${t("warehouse.cutoff")} ${metrics.data.cutoff}` : ""}</h2>
        {metrics.isLoading ? (
          <Skeleton className="m-4 h-24" />
        ) : (metrics.data?.workers ?? []).length === 0 ? (
          <EmptyState title={t("warehouse.noMetrics")} />
        ) : (
          <table className="w-full text-start text-body2">
            <thead className="text-ink-600">
              <tr>
                <th className="p-3 text-start">{t("warehouse.col.worker")}</th>
                <th className="p-3 text-start">{t("warehouse.col.picks")}</th>
                <th className="p-3 text-start">{t("warehouse.col.perHour")}</th>
                <th className="p-3 text-start">{t("warehouse.col.packs")}</th>
                <th className="p-3 text-start">{t("warehouse.col.accuracy")}</th>
                <th className="p-3 text-start">{t("warehouse.col.cutoff")}</th>
              </tr>
            </thead>
            <tbody>
              {(metrics.data?.workers ?? []).map((w) => (
                <tr key={w.workerId} className="border-t border-ink-100">
                  <td className="p-3">{w.name ?? w.workerId.slice(0, 8)}</td>
                  <td className="p-3">{formatNumber(w.linesPicked)}</td>
                  <td className="p-3">{w.linesPerHour === null ? "—" : formatNumber(w.linesPerHour)}</td>
                  <td className="p-3">{formatNumber(w.packs)}</td>
                  <td className="p-3">{pct(w.packAccuracy)}</td>
                  <td className="p-3">{pct(w.handoverCutoffCompliance)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}
