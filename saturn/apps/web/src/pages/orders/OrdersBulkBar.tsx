import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { listLocations } from "../../lib/api/inventory";
import { transitionOrder, validateOrder } from "../../lib/api/orders";
import { useT } from "../../lib/i18n";
import { OrderTagsDialog } from "./OrderTags";
import { CancelReasonSelect } from "../../components/cancel-reason/CancelReasonSelect";
import type { CancelReason } from "../../lib/call-queue";
import { Button, ConfirmDialog, useToast } from "../../components/ui";

type Action = "validate" | "confirmed" | "allocated" | "on_hold" | "cancelled";

/**
 * Acts on many orders at once. Each order goes through the normal rules on
 * its own: one that can't make the move (wrong status, no stock) is skipped
 * and counted, never forced. Shows progress, then one summary.
 */
export function OrdersBulkBar({ ids, onDone }: { ids: string[]; onDone: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [tagging, setTagging] = useState(false);
  const [reason, setReason] = useState<CancelReason | "">("");
  const [locationId, setLocationId] = useState("");
  const locations = useQuery({ queryKey: ["locations"], queryFn: () => listLocations() });
  const locs = locations.data?.locations ?? [];
  const location = locationId || locs[0]?.id || "";

  const run = async (action: Action) => {
    setCancelling(false);
    let ok = 0;
    let held = 0;
    let skipped = 0;
    let waiting = 0;
    setBusy({ done: 0, total: ids.length });
    for (const [i, id] of ids.entries()) {
      try {
        if (action === "validate") {
          const r = await validateOrder(id, location);
          if (r.status === "validated") ok += 1;
          else held += 1;
        } else {
          const r = await transitionOrder(id, { to: action, note: t("orders.bulk.note"), ...(action === "cancelled" && reason ? { cancelReason: reason } : {}) });
          // Asked for, or something is in the way: not cancelled yet.
          if (r.cancellation && r.cancellation.status !== "done") waiting += 1;
          else ok += 1;
        }
      } catch {
        skipped += 1;
      }
      setBusy({ done: i + 1, total: ids.length });
    }
    setBusy(null);
    showToast(
      skipped === 0 && held === 0 && waiting === 0 ? "success" : "warning",
      waiting > 0 ? t("cancel.bulk", { ok, waiting, skipped }) : held > 0 ? t("orders.bulk.resultHeld", { ok, held, skipped }) : t("orders.bulk.result", { ok, skipped }),
    );
    void qc.invalidateQueries();
    onDone();
  };

  return (
    <div
      role="region"
      aria-label={t("orders.bulk.title")}
      className="sticky top-2 z-20 flex flex-wrap items-center gap-2 rounded-lg border border-primary/30 bg-primary-lightest p-3 shadow-sm"
    >
      <span className="font-semibold text-primary-dark">{t("orders.bulk.selected", { n: ids.length })}</span>
      {busy ? (
        <span className="text-body2 text-ink-700">{t("orders.bulk.progress", { done: busy.done, total: busy.total })}</span>
      ) : (
        <>
          <span className="flex items-center gap-1">
            <Button size="sm" onClick={() => void run("validate")} disabled={!location}>{t("orders.bulk.validate")}</Button>
            {locs.length > 1 ? (
              <select
                aria-label={t("orders.bulk.location")}
                value={location}
                onChange={(e) => setLocationId(e.target.value)}
                className="h-8 rounded border border-ink-300 bg-surface px-1 text-body2"
              >
                {locs.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            ) : null}
          </span>
          <Button size="sm" variant="outlined" onClick={() => void run("confirmed")}>{t("orders.bulk.confirm")}</Button>
          <Button size="sm" variant="outlined" onClick={() => void run("allocated")}>{t("orders.bulk.allocate")}</Button>
          <Button size="sm" variant="outlined" onClick={() => void run("on_hold")}>{t("orders.bulk.hold")}</Button>
          <Button size="sm" variant="outlined" onClick={() => setTagging(true)}>{t("orders.tags.button")}</Button>
          <Button size="sm" variant="ghost" onClick={() => { setReason(""); setCancelling(true); }}>{t("orders.bulk.cancel")}</Button>
          <Button size="sm" variant="ghost" onClick={onDone}>{t("orders.bulk.clear")}</Button>
        </>
      )}
      {tagging ? <OrderTagsDialog orderIds={ids} onClose={() => setTagging(false)} /> : null}
      <ConfirmDialog
        open={cancelling}
        onClose={() => setCancelling(false)}
        onConfirm={() => void run("cancelled")}
        title={t("orders.bulk.cancel")}
        body={
          <div className="flex flex-col gap-3">
            <p>{t("orders.bulk.confirmCancel", { n: ids.length })}</p>
            <CancelReasonSelect value={reason} onChange={setReason} withOther={false} />
          </div>
        }
        confirmLabel={t("orders.bulk.cancel")}
        confirmDisabled={reason === ""}
      />
    </div>
  );
}
