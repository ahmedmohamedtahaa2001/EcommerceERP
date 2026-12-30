import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { actOnCancellation, listCancellations } from "../../lib/api/cancellations";
import { problemMessage } from "../../lib/api/problem-message";
import { useCan } from "../../lib/auth/use-can";
import { formatRelative } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Button, Card, Input, Modal, Select, useToast } from "../../components/ui";

/** A cancellation that is not carried out yet: who asked, what is in the way, what to do (approved policy). */
export function CancellationCard({ orderId }: { orderId: string }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [ask, setAsk] = useState<"payment" | "withdraw" | null>(null);
  const [text, setText] = useState("");
  const [disposition, setDisposition] = useState("refunded");
  const canSettle = useCan("refunds:approve");
  const rights = [useCan("orders:cancel"), useCan("orders:record_refusal"), useCan("orders:request_cancel")];
  const canAct = rights.some(Boolean);
  const q = useQuery({ queryKey: ["cancellations", orderId], queryFn: () => listCancellations(orderId) });
  const c = q.data?.cancellations.find((x) => ["waiting_approval", "blocked", "authorized"].includes(x.status));
  const act = useMutation({
    mutationFn: (what: "retry" | "payment" | "withdraw") =>
      actOnCancellation(c!.id, what, what === "payment" ? { disposition, reference: text } : what === "withdraw" ? { reason: text } : {}),
    onSuccess: (r) => {
      showToast(r.status === "blocked" ? "warning" : "success", t(`cancel.saved.${r.status}`));
      setAsk(null);
      setText("");
      void qc.invalidateQueries();
    },
    onError: (e) => showToast("error", problemMessage(e, t("state.error"))),
  });
  if (!c) return null;
  const settled = c.paymentDisposition !== null;
  return (
    <Card className="border border-warning p-4" role="status">
      <h2 className="text-subtitle2 font-semibold text-ink-900">{t(`cancel.state.${c.status}`)}</h2>
      <p className="mt-1 text-body2 text-ink-700">
        {t(`cancel.kind.${c.kind}`)} · {t(`cancel.source.${c.source}`)} · {c.actorName ?? t("cancel.byCustomer")} · {formatRelative(c.createdAt)}
        {c.note ? ` · ${c.note}` : ""}
      </p>
      {c.blockers.length > 0 ? (
        <ul className="mt-2 list-disc ps-5 text-body2 text-ink-900">
          {c.blockers.map((b) => <li key={b}>{t(b === "paid" && settled ? "cancel.blocker.paidSettled" : `cancel.blocker.${b}`)}</li>)}
        </ul>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        {c.status !== "waiting_approval" && canAct ? (
          <Button size="sm" loading={act.isPending && act.variables === "retry"} onClick={() => act.mutate("retry")}>{t("cancel.retry")}</Button>
        ) : null}
        {c.blockers.includes("paid") && !settled && canSettle ? <Button size="sm" variant="outlined" onClick={() => setAsk("payment")}>{t("cancel.settle")}</Button> : null}
        {canAct ? <Button size="sm" variant="ghost" onClick={() => setAsk("withdraw")}>{t("cancel.withdraw")}</Button> : null}
      </div>
      <Modal open={ask !== null} onClose={() => setAsk(null)} title={t(ask === "payment" ? "cancel.settle" : "cancel.withdraw")}
        footer={<Button loading={act.isPending} disabled={text.trim() === ""} onClick={() => act.mutate(ask!)}>{t("cancel.save")}</Button>}>
        <div className="flex flex-col gap-3">
          {ask === "payment" ? (
            <>
              <p className="text-body2 text-ink-700">{t("cancel.settleHint")}</p>
              <Select label={t("cancel.disposition")} value={disposition} onChange={(e) => setDisposition(e.target.value)}
                options={["refunded", "not_paid"].map((v) => ({ value: v, label: t(`cancel.disposition.${v}`) }))} />
            </>
          ) : null}
          <Input label={t(ask === "payment" ? "cancel.reference" : "cancel.why")} value={text} maxLength={300} onChange={(e) => setText(e.target.value)} />
        </div>
      </Modal>
    </Card>
  );
}
