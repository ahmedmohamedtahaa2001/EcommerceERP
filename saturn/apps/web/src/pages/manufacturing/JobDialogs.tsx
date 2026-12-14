import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { Button, Input, Modal, Select, useToast } from "../../components/ui";
import { problemMessage } from "../../lib/api/problem-message";
import { finishRun, recordRun, settleJob, type Job } from "../../lib/api/manufacturing";
import { formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { WorkerPicker } from "./WorkerPicker";

const n = (text: string) => {
  const v = Number(text);
  return Number.isInteger(v) && v >= 0 ? v : NaN;
};

function invalidateAll(qc: ReturnType<typeof useQueryClient>) {
  for (const key of ["mfg-order", "mfg-orders", "mfg-floor", "mfg-overview"]) {
    void qc.invalidateQueries({ queryKey: [key] });
  }
}

/**
 * Good, rework, scrap and held pieces for a run. With `runId`, it finishes a
 * started run; without, it records a finished run in one step. The request
 * key is made when the dialog opens, so a double tap records once.
 */
export function RecordRunModal({ job, runId, onClose }: { job: Job; runId?: string | null; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [requestKey] = useState(() => crypto.randomUUID());
  const [good, setGood] = useState(String(job.availableQty));
  const [rework, setRework] = useState("0");
  const [scrap, setScrap] = useState("0");
  const [hold, setHold] = useState("0");
  const [notes, setNotes] = useState("");
  const [workerIds, setWorkerIds] = useState<string[]>([]);
  const counts = { good: n(good), rework: n(rework), scrap: n(scrap), hold: n(hold) };
  const total = counts.good + counts.rework + counts.scrap + counts.hold;
  const invalid = Object.values(counts).some(Number.isNaN);
  const tooMany = !invalid && total > job.availableQty;
  const save = useMutation({
    mutationFn: () =>
      runId
        ? finishRun(runId, { ...counts, notes: notes || null, workerIds })
        : recordRun(job.id, { ...counts, notes: notes || null, workerIds }, requestKey),
    onSuccess: () => {
      invalidateAll(qc);
      showToast("success", t("mfg.run.saved", { count: formatNumber(counts.good) }));
      onClose();
    },
    onError: (e) => showToast("error", problemMessage(e, t("mfg.error"))),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={t("mfg.run.title", { step: job.name })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("mfg.cancel")}</Button>
          <Button disabled={invalid || tooMany || save.isPending} onClick={() => save.mutate()}>
            {runId ? t("mfg.run.finish") : t("mfg.run.record")}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-body-sm text-ink-700">{t("mfg.run.available", { count: formatNumber(job.availableQty) })}</p>
        <div className="grid grid-cols-2 gap-3">
          <Input label={t("mfg.qty.good")} type="number" inputMode="numeric" min={0} value={good} onChange={(e) => setGood(e.target.value)} />
          <Input label={t("mfg.qty.rework")} type="number" inputMode="numeric" min={0} value={rework} onChange={(e) => setRework(e.target.value)} />
          <Input label={t("mfg.qty.scrap")} type="number" inputMode="numeric" min={0} value={scrap} onChange={(e) => setScrap(e.target.value)} />
          <Input label={t("mfg.qty.hold")} type="number" inputMode="numeric" min={0} value={hold} onChange={(e) => setHold(e.target.value)} />
        </div>
        <Input label={t("mfg.notes")} value={notes} onChange={(e) => setNotes(e.target.value)} />
        <WorkerPicker value={workerIds} onChange={setWorkerIds} lineId={job.lineId} operationId={job.operationId} />
        <p className={`text-body-sm ${tooMany ? "text-alert" : "text-ink-600"}`}>
          {tooMany
            ? t("mfg.run.tooMany", { total: formatNumber(total), available: formatNumber(job.availableQty) })
            : t("mfg.run.total", { total: Number.isNaN(total) ? "—" : formatNumber(total) })}
        </p>
      </div>
    </Modal>
  );
}

/** Rework or held pieces, decided: to good or to scrap. */
export function SettleModal({ job, onClose }: { job: Job; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [from, setFrom] = useState<"rework" | "hold">(job.reworkQty > 0 ? "rework" : "hold");
  const waiting = from === "rework" ? job.reworkQty : job.holdQty;
  const [toGood, setToGood] = useState(String(waiting));
  const [toScrap, setToScrap] = useState("0");
  const [reason, setReason] = useState("");
  const good = n(toGood);
  const scrapped = n(toScrap);
  const invalid = Number.isNaN(good) || Number.isNaN(scrapped) || good + scrapped === 0 || good + scrapped > waiting;
  const save = useMutation({
    mutationFn: () => settleJob(job.id, { from, toGood: good, toScrap: scrapped, reason: reason || null }),
    onSuccess: () => {
      invalidateAll(qc);
      onClose();
    },
    onError: (e) => showToast("error", problemMessage(e, t("mfg.error"))),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={t("mfg.settle.title", { step: job.name })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("mfg.cancel")}</Button>
          <Button disabled={invalid || save.isPending} onClick={() => save.mutate()}>{t("mfg.settle.save")}</Button>
        </>
      }
    >
      <div className="space-y-4">
        <Select
          label={t("mfg.settle.from")}
          value={from}
          onChange={(e) => setFrom(e.target.value as "rework" | "hold")}
          options={[
            { value: "rework", label: t("mfg.settle.fromRework", { count: formatNumber(job.reworkQty) }) },
            { value: "hold", label: t("mfg.settle.fromHold", { count: formatNumber(job.holdQty) }) },
          ]}
        />
        <div className="grid grid-cols-2 gap-3">
          <Input label={t("mfg.settle.toGood")} type="number" min={0} value={toGood} onChange={(e) => setToGood(e.target.value)} />
          <Input label={t("mfg.settle.toScrap")} type="number" min={0} value={toScrap} onChange={(e) => setToScrap(e.target.value)} />
        </div>
        <Input label={t("mfg.settle.reason")} value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
    </Modal>
  );
}
