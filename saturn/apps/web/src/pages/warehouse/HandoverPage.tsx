import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams } from "react-router-dom";

import { BarcodeScanner, cameraScanSupported } from "../../components/BarcodeScanner";
import { closeHandover, getHandover, removeHandoverParcel, scanHandover, voidHandover, type ScanAnswer } from "../../lib/api/handovers";
import { problemMessage } from "../../lib/api/problem-message";
import { useSession } from "../../lib/auth/store";
import { formatDayAndTime, formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { photoToDataUrl } from "../../lib/media/photo";
import { playScanSound } from "../../lib/media/scan-sound";
import { Button, Card, ConfirmDialog, EmptyState, ErrorState, Input, PageHeader, Skeleton, Table, Tag, TD, TH, THead, TR, useToast } from "../../components/ui";
import { HANDOVER_TONES } from "./HandoversPage";

type Line = { key: number; code: string } & ({ answer: ScanAnswer } | { failed: string });

/** One pickup: scan each parcel, count them with the courier, name who took them, close. */
export function HandoverPage() {
  const { handoverId = "" } = useParams();
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const { session } = useSession();
  const canWrite = session?.user.permissions?.includes("shipments:write") ?? false;
  const sheet = useQuery({ queryKey: ["handover", handoverId], queryFn: () => getHandover(handoverId) });
  const [code, setCode] = useState("");
  const [camera, setCamera] = useState(false);
  const [lines, setLines] = useState<Line[]>([]);
  const [receiver, setReceiver] = useState("");
  const [photo, setPhoto] = useState<string | null>(null);
  const [voiding, setVoiding] = useState(false);
  const [reason, setReason] = useState("");
  const counter = useRef(0);
  const input = useRef<HTMLFormElement>(null);
  /** Codes go to the server one after the other: a scanner is faster than the network. */
  const queue = useRef<Promise<void>>(Promise.resolve());

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["handover", handoverId] });
    void qc.invalidateQueries({ queryKey: ["handovers"] });
    void qc.invalidateQueries({ queryKey: ["warehouse-queue"] });
    void qc.invalidateQueries({ queryKey: ["warehouse-metrics"] });
  };
  const onError = (e: unknown) => {
    showToast("error", problemMessage(e, t("handover.error")));
    refresh();
  };
  const scan = (raw: string) => {
    const value = raw.trim();
    if (!value) return;
    setCode("");
    const key = ++counter.current;
    const show = (line: Line) => setLines((s) => [line, ...s].slice(0, 8));
    queue.current = queue.current.then(async () => {
      try {
        const answer = await scanHandover(handoverId, value);
        playScanSound(answer.result === "added" ? "ok" : answer.result === "already_here" ? "again" : "wrong");
        show({ key, code: value, answer });
      } catch (e) {
        playScanSound("wrong");
        show({ key, code: value, failed: problemMessage(e, t("handover.error")) });
      }
      refresh();
    });
    input.current?.querySelector("input")?.focus();
  };
  const remove = useMutation({ mutationFn: (orderId: string) => removeHandoverParcel(handoverId, orderId), onSuccess: refresh, onError });
  const close = useMutation({
    mutationFn: (parcels: number) => closeHandover(handoverId, { parcels, receiverName: receiver.trim(), proofPhoto: photo }),
    onSuccess: () => { showToast("success", t("handover.closed")); refresh(); },
    onError,
  });
  const drop = useMutation({
    mutationFn: () => voidHandover(handoverId, reason.trim()),
    onSuccess: () => { setVoiding(false); showToast("success", t("handover.voided")); refresh(); },
    onError,
  });
  const onPhoto = async (file: File | undefined) => {
    if (!file) return;
    try {
      setPhoto(await photoToDataUrl(file));
    } catch {
      showToast("error", t("warehouse.photoInvalid"));
    }
  };

  if (sheet.isError && !sheet.data) return <ErrorState error={sheet.error} onRetry={() => void sheet.refetch()} />;
  const h = sheet.data;
  if (!h) return <Skeleton className="h-60" />;
  const moment = (iso: string) => t("orders.placedAt", formatDayAndTime(iso));
  const open = h.status === "open" && canWrite;

  return (
    <div className="space-y-6">
      <PageHeader
        title={h.carrier ? t("handover.titleOf", { courier: h.carrier }) : t("handover.one")}
        description={h.closedAt ? moment(h.closedAt) : moment(h.openedAt)}
        actions={
          <>
            {h.items.length > 0 ? <Button variant="outlined" onClick={() => window.print()}>{t("handover.print")}</Button> : null}
            {canWrite && h.status !== "void" ? <Button variant="text" onClick={() => { setReason(""); setVoiding(true); }}>{t("handover.void")}</Button> : null}
          </>
        }
      />
      <div className="flex flex-wrap items-center gap-2">
        <Tag tone={HANDOVER_TONES[h.status]}>{t(`handover.status.${h.status}`)}</Tag>
        <span className="text-subtitle1 font-semibold text-ink-900">{t("handover.count", { n: formatNumber(h.parcels) })}</span>
        {h.refused > 0 ? <span className="text-body2 text-ink-600">{t("handover.refused", { n: formatNumber(h.refused) })}</span> : null}
        {h.notScannedByCourier > 0 ? <Tag tone="warning">{t("handover.waiting", { n: formatNumber(h.notScannedByCourier) })}</Tag> : null}
        {h.voidReason ? <span className="text-body2 text-ink-600">{h.voidReason}</span> : null}
      </div>

      {open ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card className="space-y-3 p-4">
            <h2 className="font-semibold">{t("handover.scanTitle")}</h2>
            <form ref={input} className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); scan(code); }}>
              <Input autoFocus dir="ltr" label={t("handover.scanLabel")} value={code} onChange={(e) => setCode(e.target.value)} />
              <Button type="submit" disabled={!code.trim()}>{t("handover.add")}</Button>
            </form>
            {cameraScanSupported() ? <Button size="sm" variant="outlined" onClick={() => setCamera(true)}>{t("scan.button")}</Button> : null}
            <BarcodeScanner open={camera} onClose={() => setCamera(false)} onScan={scan} />
            <ul aria-live="polite" className="space-y-1">
              {lines.map((l) => {
                const result = "answer" in l ? l.answer.result : null;
                return (
                  <li key={l.key} className="flex flex-wrap items-center gap-2">
                    <Tag tone={result === "added" ? "success" : result === "already_here" ? "info" : "alert"}>
                      {"answer" in l ? t(`handover.result.${l.answer.result}`) : l.failed}
                    </Tag>
                    <span dir="ltr" className="font-mono text-caption text-ink-600">{l.code}</span>
                    {"answer" in l && l.answer.orderNumber && l.answer.orderNumber !== l.code ? <span className="text-caption text-ink-600">{l.answer.orderNumber}</span> : null}
                  </li>
                );
              })}
            </ul>
          </Card>
          <Card className="space-y-3 p-4">
            <h2 className="font-semibold">{t("handover.closeTitle")}</h2>
            <p className="text-body2 text-ink-600">{t("handover.closeHint")}</p>
            <Input label={t("handover.receiver")} value={receiver} maxLength={120} onChange={(e) => setReceiver(e.target.value)} />
            <label className="block text-body2">
              <span className="font-semibold">{t("handover.photo")}</span>
              <input type="file" accept="image/*" capture="environment" onChange={(e) => void onPhoto(e.target.files?.[0])}
                className="mt-1 block w-full cursor-pointer text-body2 file:me-3 file:cursor-pointer file:rounded file:border-0 file:bg-primary-lightest file:px-3 file:py-2 file:font-semibold file:text-primary-dark" />
            </label>
            {photo ? <img src={photo} alt={t("handover.photo")} className="h-28 w-auto rounded border border-ink-200" /> : null}
            <Button disabled={h.parcels === 0 || receiver.trim().length < 2} loading={close.isPending} onClick={() => close.mutate(h.parcels)}>
              {t("handover.close", { n: formatNumber(h.parcels) })}
            </Button>
          </Card>
        </div>
      ) : null}

      <Card className="print-area p-0">
        <div className="hidden p-4 print:block">
          <h2 className="text-subtitle1 font-semibold">{t("handover.titleOf", { courier: h.carrier ?? "" })}</h2>
          <p>{moment(h.closedAt ?? h.openedAt)} · {t("handover.count", { n: formatNumber(h.parcels) })}</p>
        </div>
        {h.items.length === 0 ? <EmptyState title={t("handover.noParcels")} description={t("handover.noParcelsHint")} /> : (
          <Table ariaLabel={t("handover.parcels")}>
            <THead><TR><TH>#</TH><TH>{t("handover.col.order")}</TH><TH>{t("handover.col.tracking")}</TH><TH>{t("handover.col.scanned")}</TH>{open ? <TH className="print:hidden" /> : null}</TR></THead>
            <tbody>
              {h.items.map((p, i) => (
                <TR key={p.trackingNumber}>
                  <TD>{formatNumber(h.items.length - i)}</TD>
                  <TD className="font-mono">{p.orderNumber}</TD>
                  <TD className="font-mono" dir="ltr">{p.trackingNumber}</TD>
                  <TD>{[moment(p.scannedAt), p.scannedBy].filter(Boolean).join(" · ")}</TD>
                  {open ? <TD className="print:hidden"><Button size="sm" variant="text" disabled={remove.isPending} onClick={() => remove.mutate(p.orderId)}>{t("handover.remove")}</Button></TD> : null}
                </TR>
              ))}
            </tbody>
          </Table>
        )}
        <div className="hidden justify-between gap-8 p-4 pt-10 print:flex">
          <span>{t("handover.receiver")}: {h.receiverName ?? "........................"}</span>
          <span>{t("handover.signature")}: ........................</span>
        </div>
      </Card>
      {h.status === "closed" ? (
        <Card className="space-y-2 p-4">
          <p>{t("handover.receiver")}: <strong>{h.receiverName}</strong>{h.closedBy ? ` · ${t("handover.closedBy", { name: h.closedBy })}` : ""}</p>
          {h.proofPhoto ? <img src={h.proofPhoto} alt={t("handover.photo")} className="max-h-96 w-auto rounded border border-ink-200" /> : <p className="text-ink-600">{t("handover.noPhoto")}</p>}
        </Card>
      ) : null}
      <ConfirmDialog open={voiding} onClose={() => setVoiding(false)} onConfirm={() => drop.mutate()} title={t("handover.void")} confirmLabel={t("handover.void")}
        loading={drop.isPending} confirmDisabled={reason.trim().length < 3}
        body={<div className="space-y-3"><p>{t("handover.voidBody")}</p><Input label={t("handover.voidReason")} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} /></div>} />
    </div>
  );
}
