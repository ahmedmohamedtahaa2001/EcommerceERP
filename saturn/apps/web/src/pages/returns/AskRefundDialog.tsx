import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { Button, ErrorState, Input, Modal, Skeleton, useToast } from "../../components/ui";
import { problemMessage } from "../../lib/api/problem-message";
import { getReturn, requestRefund } from "../../lib/api/returns";
import { toMinor } from "../../lib/filters";
import { useT } from "../../lib/i18n";

/** A person works out what the customer gets back for a return. Above the business's limit somebody else approves it; no money moves here. */
export function AskRefundDialog({ id, orderId, orderNumber, onClose }: { id: string; orderId: string; orderNumber: string; onClose: () => void }) {
  const t = useT();
  const { showToast } = useToast();
  const qc = useQueryClient();
  const detail = useQuery({ queryKey: ["return", id], queryFn: () => getReturn(id) });
  const [typed, setTyped] = useState<string | null>(null);
  const value = typed ?? (detail.data ? String(detail.data.lines.reduce((sum, l) => sum + l.amountMinor, 0) / 100) : "");
  const amountMinor = toMinor(value);
  const ask = useMutation({
    mutationFn: () => requestRefund({ orderId, returnId: id, amountMinor: amountMinor! }),
    onSuccess: (r) => { showToast("success", t(r.needsApproval ? "refund.asked" : "returns.refundApproved")); void qc.invalidateQueries({ queryKey: ["refunds"] }); onClose(); },
    onError: (e) => showToast("error", problemMessage(e, t("returns.actionFailed"))),
  });
  return (
    <Modal open onClose={onClose} title={t("refund.askFor", { order: orderNumber })} footer={(
      <>
        <Button variant="outlined" onClick={onClose}>{t("action.cancel")}</Button>
        <Button loading={ask.isPending} disabled={!detail.data || !amountMinor} onClick={() => ask.mutate()}>{t("refund.ask")}</Button>
      </>
    )}>
      {detail.isError && !detail.data ? <ErrorState error={detail.error} onRetry={() => void detail.refetch()} /> : !detail.data ? <Skeleton className="h-24" /> : (
        <div className="space-y-3">
          <Input label={t("returns.col.amount")} hint={t("refund.amountHint")} inputMode="decimal" dir="ltr" value={value} onChange={(e) => setTyped(e.target.value)} />
          <p className="text-caption text-ink-600">{t("refund.limitNote")}</p>
          {detail.data.refundedInShopify ? <p className="rounded-md bg-warning-light p-2.5 text-caption text-warning-dark">{t("refund.inShopify")}</p> : null}
        </div>
      )}
    </Modal>
  );
}
