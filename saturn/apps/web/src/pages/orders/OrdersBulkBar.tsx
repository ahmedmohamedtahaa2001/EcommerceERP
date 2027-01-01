import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { ApiError } from "../../lib/api/client";
import { listCheckLocations, transitionOrder, validateOrder } from "../../lib/api/orders";
import { problemMessage } from "../../lib/api/problem-message";
import { formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { OrderTagsDialog } from "./OrderTags";
import { CancelReasonSelect } from "../../components/cancel-reason/CancelReasonSelect";
import type { CancelReason } from "../../lib/call-queue";
import { Button, ConfirmDialog, useToast } from "../../components/ui";

type Action = "validate" | "confirmed" | "allocated" | "on_hold" | "cancelled";

/** An order the action did not finish for, and why. */
export interface BulkLeft { id: string; orderNumber: string; why: string }
export interface BulkResult { ok: number; left: BulkLeft[] }

/**
 * Acts on many orders at once. Each order goes through the normal rules on
 * its own: one that can't make the move (wrong status, no stock) is left as it
 * is and named with its reason, never forced.
 */
export function OrdersBulkBar({ orders, onDone, onBusy }: { orders: readonly { id: string; orderNumber: string; status: string }[]; onDone: (result?: BulkResult) => void; onBusy?: (busy: boolean) => void }) {
  const ids = orders.map((o) => o.id);
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [tagging, setTagging] = useState(false);
  const [reason, setReason] = useState<CancelReason | "">("");
  const [locationId, setLocationId] = useState("");
  const locations = useQuery({ queryKey: ["check-locations"], queryFn: listCheckLocations });
  const locs = locations.data?.locations ?? [];
  const location = locationId || locs[0]?.id || "";

  // Nobody would see what did not go through: leaving the page stops the rest.
  const gone = useRef(false);
  useEffect(() => { gone.current = false; return () => { gone.current = true; }; }, []);

  const run = async (action: Action) => {
    setCancelling(false);
    let ok = 0;
    const left: BulkLeft[] = [];
    setBusy({ done: 0, total: ids.length });
    onBusy?.(true);
    for (const [i, { id, orderNumber, status }] of orders.entries()) {
      if (gone.current) break;
      const leave = (why: string) => left.push({ id, orderNumber, why });
      try {
        if (action === "validate") {
          const r = await validateOrder(id, location);
          if (r.status === "validated") ok += 1;
          else {
            const label = t(`reason.${r.reasonCode ?? ""}`);
            leave(t("orders.bulk.held", { why: label.startsWith("reason.") ? r.reasonCode ?? "" : label }));
          }
        } else {
          const r = await transitionOrder(id, { to: action, expectedFrom: status, note: t("orders.bulk.note"), ...(action === "cancelled" && reason ? { cancelReason: reason } : {}) });
          // Asked for, or something is in the way: not cancelled yet.
          if (r.cancellation && r.cancellation.status !== "done") leave(t(`cancel.saved.${r.cancellation.status}`));
          else ok += 1;
        }
      } catch (error) {
        leave(problemMessage(error, t("state.error")));
        // No connection or no longer signed in: the rest would fail the same way.
        if (error instanceof ApiError && [0, 401, 503].includes(error.status)) {
          for (const rest of orders.slice(i + 1)) left.push({ id: rest.id, orderNumber: rest.orderNumber, why: t("orders.bulk.notTried") });
          break;
        }
      }
      setBusy({ done: i + 1, total: ids.length });
    }
    void qc.invalidateQueries();
    if (gone.current) return showToast("warning", t("orders.bulk.stopped", { ok, left: ids.length - ok }));
    setBusy(null);
    onBusy?.(false);
    showToast(left.length === 0 ? "success" : "warning", t("orders.bulk.result", { ok, skipped: left.length }));
    onDone({ ok, left });
  };

  return (
    <div
      role="region"
      aria-label={t("orders.bulk.title")}
      className="sticky top-2 z-20 flex flex-wrap items-center gap-2 rounded-lg border border-primary/30 bg-primary-lightest p-3 shadow-sm"
    >
      <span className="font-semibold text-primary-dark">{t("orders.bulk.selected", { n: busy?.total ?? ids.length })}</span>
      {busy ? (
        <span className="text-body2 text-ink-700">{t("orders.bulk.progress", { done: busy.done, total: busy.total })}</span>
      ) : (
        <>
          <span className="flex items-center gap-1">
            <Button size="sm" onClick={() => void run("validate")} disabled={!location} title={locations.isSuccess && !location ? t("orders.detail.noLocations") : undefined}>{t("orders.bulk.validate")}</Button>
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
          <Button size="sm" variant="ghost" onClick={() => onDone()}>{t("orders.bulk.clear")}</Button>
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

/** After a bulk action: the orders it did not finish for, each with its reason. */
export function BulkLeftOver({ result, onClose }: { result: BulkResult; onClose: () => void }) {
  const t = useT();
  if (result.left.length === 0) return null;
  return (
    <div role="status" className="mx-4 mb-3 rounded-lg border border-warning p-3 sm:mx-5">
      <div className="flex items-center justify-between gap-2">
        <p className="font-semibold text-ink-900">{t("orders.bulk.left", { n: formatNumber(result.left.length) })}</p>
        <Button size="sm" variant="ghost" onClick={onClose}>{t("action.close")}</Button>
      </div>
      <ul className="mt-2 max-h-64 divide-y divide-ink-200 overflow-y-auto">
        {result.left.map((o) => (
          <li key={o.id} className="flex flex-wrap gap-x-3 py-1.5 text-body2">
            <Link to={`/orders/${o.id}`} className="font-mono font-semibold text-primary hover:underline"><bdi>{o.orderNumber}</bdi></Link>
            <span className="text-ink-800">{o.why}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
