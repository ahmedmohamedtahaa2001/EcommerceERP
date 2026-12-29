import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { allowBostaResend, DECIDE_AFTER_MS, recheckBostaCreate, type ToShipRow } from "../../lib/api/shipping";
import { problemMessage } from "../../lib/api/problem-message";
import { useSession } from "../../lib/auth/store";
import { useT } from "../../lib/i18n";
import { Button, Modal, Tag, useToast } from "../../components/ui";

/**
 * An order whose request to Bosta got no clear answer. It is never sent again
 * by itself: either its parcel is found, or a person looks at Bosta and says
 * there is none. The same for a tracking number that only Shopify shows.
 */
export function UnclearParcel({ row }: { row: ToShipRow }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const { session } = useSession();
  const can = (permission: string) => session?.user.permissions?.includes(permission) ?? false;
  const [asking, setAsking] = useState(false);
  const [checked, setChecked] = useState(false);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["to-ship"] });
    void qc.invalidateQueries({ queryKey: ["attention"] });
  };
  const recheck = useMutation({
    mutationFn: () => recheckBostaCreate(row.orderId),
    onSuccess: (r) => {
      refresh();
      if (r.trackingNumber) showToast("success", t("ship.recheck.found", { number: r.trackingNumber }));
      else showToast("info", t(r.doubtful ? "ship.recheck.doubtful" : "ship.recheck.none"));
    },
    onError: (e) => showToast("error", problemMessage(e, t("ship.error"))),
  });
  const allow = useMutation({
    mutationFn: () => allowBostaResend(row.orderId),
    onSuccess: () => showToast("success", t(closing ? "ship.close.done" : "ship.allow.done", { order: row.orderNumber })),
    onError: (e) => showToast("error", problemMessage(e, t("ship.error"))),
    onSettled: () => {
      setAsking(false);
      refresh();
    },
  });
  // With a linked parcel, or a cancelled order, the decision only closes the question.
  const closing = row.trackingNumber !== null || row.status === "cancelled";
  const allowLabel = t(closing ? "ship.close" : "ship.allow");
  const fromShopify = row.unclearSince === null;
  const tooEarly = row.unclearSince !== null && Date.now() - new Date(row.unclearSince).getTime() < DECIDE_AFTER_MS;

  return (
    <div className="min-w-56 space-y-2">
      <Tag tone="warning">{t("ship.unclear")}</Tag>
      {fromShopify ? <p dir="ltr" className="font-mono text-caption">{row.shopifyNumber}</p> : null}
      <p className="text-caption text-ink-600">{t(row.trackingNumber ? "ship.close.hint" : fromShopify ? "ship.shopifyHint" : "ship.unclearHint")}</p>
      <div className="flex flex-wrap gap-2">
        {can("orders:write") ? (
          <Button size="sm" variant="outlined" loading={recheck.isPending} onClick={() => recheck.mutate()}>{t("ship.recheck")}</Button>
        ) : null}
        {can("shipments:write") ? (
          <Button size="sm" variant="ghost" disabled={tooEarly} title={tooEarly ? t("ship.allow.wait") : undefined}
            onClick={() => { setChecked(false); setAsking(true); }}>
            {allowLabel}
          </Button>
        ) : null}
      </div>
      {tooEarly && can("shipments:write") ? <p className="text-caption text-ink-500">{t("ship.allow.wait")}</p> : null}
      <Modal
        open={asking}
        onClose={() => setAsking(false)}
        title={t(closing ? "ship.close.title" : "ship.allow.title", { order: row.orderNumber })}
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" onClick={() => setAsking(false)}>{t("action.cancel")}</Button>
            <Button disabled={!checked} loading={allow.isPending} onClick={() => allow.mutate()}>{allowLabel}</Button>
          </div>
        }
      >
        <div className="space-y-3">
          <p>{t(closing ? "ship.close.body" : "ship.allow.body", { order: row.orderNumber })}</p>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
            <span>{t(closing ? "ship.close.confirm" : "ship.allow.confirm")}</span>
          </label>
        </div>
      </Modal>
    </div>
  );
}
