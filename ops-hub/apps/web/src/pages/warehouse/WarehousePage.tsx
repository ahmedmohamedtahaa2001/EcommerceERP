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
  const [lineId, setLineId] = useState("");
  const [pickQty, setPickQty] = useState("1");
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
      onOk(t("warehouse.batchCreated"))();
    },
    onError,
  });
  const pick = useMutation({
    mutationFn: () => pickLine(batchId, lineId, Number(pickQty)),
    onSuccess: onOk(t("warehouse.picked")),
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
          {batchId ? <p className="font-mono text-body2">{t("warehouse.currentBatch")}: {batchId}</p> : null}
          <div className="grid grid-cols-3 gap-2">
            <Input label={t("warehouse.batchId")} value={batchId} onChange={(e) => setBatchId(e.target.value)} />
            <Input label={t("warehouse.lineId")} value={lineId} onChange={(e) => setLineId(e.target.value)} />
            <Input label={t("warehouse.quantity")} value={pickQty} onChange={(e) => setPickQty(e.target.value)} />
          </div>
          <Button variant="outlined" loading={pick.isPending} onClick={() => pick.mutate()}>{t("warehouse.pickAction")}</Button>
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
                  <td className="p-3 font-mono">{w.workerId.slice(0, 8)}</td>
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
