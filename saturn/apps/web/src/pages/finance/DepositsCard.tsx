import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { getDeposits, setDeposits } from "../../lib/api/finance";
import { problemMessage } from "../../lib/api/problem-message";
import { useCan } from "../../lib/auth/use-can";
import { formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Button, Card, Checkbox, ErrorState, Modal, Skeleton, useToast } from "../../components/ui";

/** Costs page: whether a deposit paid in the shop comes off what the courier collects. Off until someone switches it on. */
export function DepositsCard() {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const canChange = useCan("settings:write");
  const q = useQuery({ queryKey: ["deposits"], queryFn: getDeposits });
  /** The new value, waiting for a yes. */
  const [asked, setAsked] = useState<boolean | null>(null);
  const save = useMutation({
    mutationFn: setDeposits,
    onSuccess: (r) => {
      showToast("success", r.enabled ? t("dep.saved", { changed: formatNumber(r.ordersChanged), read: formatNumber(r.ordersToRead) }) : t("dep.savedOff"));
      setAsked(null);
      void qc.invalidateQueries();
    },
    onError: (e) => showToast("error", problemMessage(e, t("dep.failed"))),
  });
  const way = asked === false ? "off" : "on";
  return (
    <Card className="space-y-3 p-4">
      <div className="space-y-1">
        <h2 className="font-semibold">{t("dep.title")}</h2>
        <p className="text-body2 text-ink-700">{t("dep.help")}</p>
        <p className="text-caption text-ink-600">{t("dep.limits")}</p>
      </div>
      {q.isPending ? <Skeleton className="h-6 w-64" /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
        <Checkbox label={t("dep.switch")} checked={q.data.enabled} disabled={!canChange} onChange={setAsked} />
      )}
      {canChange ? null : <p className="text-caption text-ink-600">{t("dep.ownerOnly")}</p>}
      <Modal
        open={asked !== null}
        onClose={() => setAsked(null)}
        title={t(`dep.${way}Title`)}
        footer={
          <>
            <Button variant="ghost" onClick={() => setAsked(null)}>{t("action.cancel")}</Button>
            <Button loading={save.isPending} onClick={() => save.mutate(asked === true)}>{t(way === "off" ? "dep.confirmOff" : "dep.confirmOn")}</Button>
          </>
        }
      >
        <p>{t(`dep.${way}Body`)}</p>
      </Modal>
    </Card>
  );
}
