import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Link } from "react-router-dom";

import {
  createBatch,
  getWarehouseMetrics,
  getWarehouseQueue,
  checkPack,
  type PackCheck,
  packOrder,
  PACK_PROBLEM_REASONS,
  reportPackProblem,
  pickLine,
  type WarehouseProgress,
} from "../../lib/api/warehouse";
import { playScanSound } from "../../lib/media/scan-sound";
import { photoToDataUrl } from "../../lib/media/photo";
import { BarcodeScanner, cameraScanSupported } from "../../components/BarcodeScanner";
import { problemMessage } from "../../lib/api/problem-message";
import { useCan } from "../../lib/auth/use-can";
import { useT } from "../../lib/i18n";
import { formatNumber } from "../../lib/format";
import { Button, Card, EmptyState, Input, Modal, PageHeader, Select, Skeleton, useToast, ErrorState } from "../../components/ui";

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
  const [scanning, setScanning] = useState(false);

  const ids = (text: string) => text.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
  const onError = (e: unknown) => toast.showToast("error", problemMessage(e, t("warehouse.actionFailed")));
  const queryClient = useQueryClient();
  // Every warehouse action changes the queue and the worker results.
  const onOk = (msg: string) => () => {
    toast.showToast("success", msg);
    void queryClient.invalidateQueries({ queryKey: ["warehouse-metrics"] });
    void queryClient.invalidateQueries({ queryKey: ["warehouse-queue"] });
  };
  const [selected, setSelected] = useState<string[]>([]);
  const queue = useQuery({ queryKey: ["warehouse-queue"], queryFn: getWarehouseQueue });
  const toggle = (orderNumber: string) =>
    setSelected((s) => (s.includes(orderNumber) ? s.filter((x) => x !== orderNumber) : [...s, orderNumber]));
  const progressLabel = (o: WarehouseProgress): string => {
    if (o.packedAt) return t("warehouse.progress.packed");
    if (o.inBatch) return t("warehouse.progress.picked", { picked: o.pickedUnits, units: o.units });
    return t("warehouse.progress.ready");
  };
  const onPhoto = async (file: File | undefined) => {
    if (!file) return;
    try {
      setPhotoUrl(await photoToDataUrl(file));
    } catch {
      toast.showToast("error", t("warehouse.photoInvalid"));
    }
  };

  const batch = useMutation({
    mutationFn: (refs?: string[]) => createBatch(refs ?? ids(orderIds)),
    onSuccess: (r) => {
      setBatchId(r.batchId);
      setItems(r.items);
      setPickQty({});
      setSelected([]);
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
    onSuccess: () => {
      setPackOrderId("");
      writeCodes("");
      setPhotoUrl("");
      setLeft(null);
      onOk(t("warehouse.packed"))();
    },
    onError,
  });
  const [cannot, setCannot] = useState<{ reason: string; note: string } | null>(null);
  const report = useMutation({
    mutationFn: () => reportPackProblem(packOrderId, cannot!),
    onSuccess: () => {
      setCannot(null);
      setPackOrderId("");
      writeCodes("");
      setPhotoUrl("");
      setLeft(null);
      onOk(t("warehouse.cannot.saved"))();
      void queryClient.invalidateQueries({ queryKey: ["exceptions"] });
    },
    onError,
  });
  // Each item is answered at once; sealing checks the whole list again.
  const [item, setItem] = useState("");
  const [left, setLeft] = useState<PackCheck["missing"] | null>(null);
  const [checking, setChecking] = useState(0);
  // What is on the screen now, for checks that wait their turn.
  const now = useRef({ order: packOrderId, codes: barcodes });
  now.current.order = packOrderId;
  /** One check after the other: a scanner is faster than the network, and no piece may be lost or counted twice. */
  const checks = useRef<Promise<void>>(Promise.resolve());
  const writeCodes = (text: string) => {
    now.current.codes = text;
    setBarcodes(text);
  };
  const check = (raw: string) => {
    const code = raw.trim();
    const order = packOrderId;
    setItem("");
    setChecking((n) => n + 1);
    checks.current = checks.current.then(async () => {
      try {
        if (now.current.order !== order) return;
        const before = now.current.codes;
        const list = code ? [...ids(before), code] : ids(before);
        const result = await checkPack(order, list);
        if (now.current.order !== order) return;
        const extra = code === "" ? undefined : result.unexpected.find((u) => u.barcode === code);
        if (extra) {
          const known = list.filter((c) => c === code).length > extra.quantity;
          playScanSound(known ? "again" : "wrong");
          toast.showToast("error", t(known ? "warehouse.itemExtra" : "warehouse.itemWrong", { code }));
          return;
        }
        if (code) {
          playScanSound("ok");
          // Typed in the list meanwhile: that stays too.
          writeCodes([...ids(now.current.codes), code].join("\n"));
        }
        setLeft(result.missing);
      } catch (e) {
        playScanSound("wrong");
        onError(e);
      } finally {
        setChecking((n) => n - 1);
      }
    });
  };

  const seesResults = useCan("reports:read");
  const metrics = useQuery({ queryKey: ["warehouse-metrics"], queryFn: () => getWarehouseMetrics({}), enabled: seesResults });

  return (
    <div className="space-y-6">
      <PageHeader title={t("warehouse.title")} description={t("warehouse.description")} />

      <Card className="p-0">
        <div className="flex flex-wrap items-center justify-between gap-2 p-4">
          <h2 className="font-semibold">{t("warehouse.queueTitle")}</h2>
          <Button
            size="sm"
            disabled={selected.length === 0}
            loading={batch.isPending}
            onClick={() => batch.mutate(selected)}
          >
            {t("warehouse.batchSelected", { count: selected.length })}
          </Button>
        </div>
        {queue.isError && queue.data === undefined ? (
<ErrorState error={queue.error} onRetry={() => void queue.refetch()} />
) : queue.isLoading ? (
          <Skeleton className="m-4 h-24" />
        ) : (queue.data?.orders ?? []).length === 0 ? (
          <EmptyState title={t("warehouse.queueEmpty")} />
        ) : (
          <div className="overflow-x-auto"><table className="w-full text-start text-body2">
            <thead className="text-ink-600">
              <tr>
                <th className="w-10 p-3" aria-label={t("warehouse.select")} />
                <th className="p-3 text-start">{t("warehouse.col.order")}</th>
                <th className="p-3 text-start">{t("warehouse.col.customer")}</th>
                <th className="p-3 text-start">{t("warehouse.col.units")}</th>
                <th className="p-3 text-start">{t("warehouse.col.progress")}</th>
                <th className="p-3" />
              </tr>
            </thead>
            <tbody>
              {(queue.data?.orders ?? []).map((o) => (
                <tr key={o.orderId} className="border-t border-ink-200">
                  <td className="p-3">
                    <input
                      type="checkbox"
                      aria-label={`${t("warehouse.select")} ${o.orderNumber}`}
                      disabled={o.inBatch}
                      checked={selected.includes(o.orderNumber)}
                      onChange={() => toggle(o.orderNumber)}
                      className="h-4 w-4 cursor-pointer accent-primary"
                    />
                  </td>
                  <td className="p-3 font-semibold">
                    <Link className="text-primary hover:underline" to={`/orders/${o.orderId}`}>{o.orderNumber}</Link>
                  </td>
                  <td className="p-3">{o.customerName ?? "—"}</td>
                  <td className="p-3">{formatNumber(o.units)}</td>
                  <td className="p-3">{progressLabel(o)}</td>
                  <td className="p-3 text-end">
                    {o.inBatch && !o.packedAt ? (
                      <Button size="sm" variant="outlined" onClick={() => { setPackOrderId(o.orderNumber); writeCodes(""); setLeft(null); }}>
                        {t("warehouse.packThis")}
                      </Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table></div>
        )}
      </Card>

      {/* Two even columns: pick and hand over on one side, pack by scan on the other. */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-4">
        <Card className="flex flex-1 flex-col gap-3 p-4">
          <h2 className="font-semibold">{t("warehouse.batchTitle")}</h2>
          <Input label={t("warehouse.orderIds")} value={orderIds} onChange={(e) => setOrderIds(e.target.value)} />
          <Button className="self-start" loading={batch.isPending} onClick={() => batch.mutate(undefined)}>{t("warehouse.createBatch")}</Button>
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
          ) : (
            <p className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-ink-200 px-4 py-5 text-center text-small text-ink-600">
              {t("warehouse.batchEmpty")}
            </p>
          )}
        </Card>
        <Card className="space-y-3 p-4">
          <h2 className="font-semibold">{t("warehouse.handoverTitle")}</h2>
          <p className="text-body2 text-ink-600">{t("warehouse.handoverHint")}</p>
          <Link className="font-semibold text-primary hover:underline" to="/warehouse/handovers">{t("warehouse.handoverOpen")}</Link>
        </Card>
        </div>

        <Card className="space-y-3 p-4">
          <h2 className="font-semibold">{t("warehouse.packTitle")}</h2>
          <Input label={t("warehouse.orderId")} value={packOrderId} onChange={(e) => { setPackOrderId(e.target.value); setLeft(null); }} />
          <div className="flex items-center justify-between gap-2">
            <span className="text-body2 font-semibold">{t("warehouse.barcodes")}</span>
            <Button
              size="sm"
              variant="outlined"
              onClick={() => (cameraScanSupported() ? setScanning(true) : toast.showToast("info", t("scan.unsupported")))}
            >
              {t("scan.button")}
            </Button>
          </div>
          <BarcodeScanner
            open={scanning}
            onClose={() => setScanning(false)}
            onScan={(code) => (packOrderId.trim() ? check(code) : writeCodes([...ids(now.current.codes), code].join("\n")))}
          />
          <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); check(item); }}>
            <Input dir="ltr" label={t("warehouse.scanItem")} value={item} onChange={(e) => setItem(e.target.value)} />
            <Button type="submit" variant="outlined" disabled={!packOrderId.trim()}>{t("warehouse.check")}</Button>
          </form>
          {left ? (
            <p aria-live="polite" className={left.length === 0 ? "font-semibold text-success" : "text-ink-700"}>
              {left.length === 0 ? t("warehouse.allScanned") : t("warehouse.left", { list: left.map((m) => `${m.barcode} ×${formatNumber(m.quantity)}`).join(" · ") })}
            </p>
          ) : null}
          <label className="block text-body2">
            <span className="sr-only">{t("warehouse.barcodes")}</span>
            <textarea value={barcodes} onChange={(e) => writeCodes(e.target.value)} rows={3} className="mt-1 w-full rounded border border-ink-300 p-2 font-mono" />
          </label>
          <label className="block text-body2">
            <span className="font-semibold">{t("warehouse.photo")}</span>
            <input
              type="file"
              accept="image/*"
              capture="environment"
              onChange={(e) => void onPhoto(e.target.files?.[0])}
              className="mt-1 block w-full cursor-pointer text-body2 file:me-3 file:cursor-pointer file:rounded file:border-0 file:bg-primary-lightest file:px-3 file:py-2 file:font-semibold file:text-primary-dark"
            />
          </label>
          {photoUrl.startsWith("data:image/") ? (
            <img src={photoUrl} alt={t("warehouse.photoPreview")} className="h-28 w-auto rounded border border-ink-200 object-cover" />
          ) : (
            <Input label={t("warehouse.photoUrl")} value={photoUrl} onChange={(e) => setPhotoUrl(e.target.value)} />
          )}
          <div className="flex flex-wrap gap-2">
            <Button loading={pack.isPending} disabled={checking > 0} onClick={() => pack.mutate()}>{t("warehouse.packAction")}</Button>
            <Button variant="outlined" disabled={!packOrderId.trim()} onClick={() => setCannot({ reason: "", note: "" })}>{t("warehouse.cannot.open")}</Button>
          </div>
        </Card>
      </div>

      <Modal
        open={cannot !== null}
        onClose={() => setCannot(null)}
        title={t("warehouse.cannot.title", { order: packOrderId })}
        footer={
          <Button
            loading={report.isPending}
            disabled={!cannot?.reason || (cannot.reason === "other" && cannot.note.trim().length < 3)}
            onClick={() => report.mutate()}
          >
            {t("warehouse.cannot.save")}
          </Button>
        }
      >
        <div className="flex flex-col gap-3">
          <Select
            label={t("warehouse.cannot.reason")}
            value={cannot?.reason ?? ""}
            onChange={(e) => setCannot((c) => c && { ...c, reason: e.target.value })}
            options={[{ value: "", label: t("form.choose") }, ...PACK_PROBLEM_REASONS.map((r) => ({ value: r, label: t(`warehouse.cannot.${r}`) }))]}
          />
          <Input label={t("warehouse.cannot.note")} value={cannot?.note ?? ""} maxLength={500} onChange={(e) => setCannot((c) => c && { ...c, note: e.target.value })} />
          <p className="text-body2 text-ink-600">{t("warehouse.cannot.hint")}</p>
        </div>
      </Modal>

      {seesResults ? (
      <Card className="p-0">
        <h2 className="p-4 font-semibold">{t("warehouse.metricsTitle")}{metrics.data ? ` · ${t("warehouse.cutoff")} ${metrics.data.cutoff}` : ""}</h2>
        {metrics.isError && metrics.data === undefined ? (
<ErrorState error={metrics.error} onRetry={() => void metrics.refetch()} />
) : metrics.isLoading ? (
          <Skeleton className="m-4 h-24" />
        ) : (metrics.data?.workers ?? []).length === 0 ? (
          <EmptyState title={t("warehouse.noMetrics")} />
        ) : (
          <div className="overflow-x-auto"><table className="w-full text-start text-body2">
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
          </table></div>
        )}
      </Card>
      ) : null}
    </div>
  );
}
