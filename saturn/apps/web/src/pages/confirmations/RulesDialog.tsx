import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { getQueueRules, saveQueueRules, type QueueRules } from "../../lib/api/call-queue";
import { problemMessage } from "../../lib/api/problem-message";
import { useT } from "../../lib/i18n";
import { Button, Checkbox, ErrorState, Input, Modal, Skeleton, useToast } from "../../components/ui";

const whole = (text: string, from: number, to: number) => /^\d+$/.test(text) && Number(text) >= from && Number(text) <= to;

/** How often to try a customer, and when untouched customers go back to everyone. */
export function RulesDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const rules = useQuery({ queryKey: ["confirmations", "rules"], queryFn: getQueueRules });
  return rules.data ? <RulesForm rules={rules.data} onClose={onClose} /> : (
    <Modal open onClose={onClose} title={t("call.rules")}>
      {rules.isError ? <ErrorState error={rules.error} onRetry={() => void rules.refetch()} /> : <Skeleton className="h-24" />}
    </Modal>
  );
}

function RulesForm({ rules, onClose }: { rules: QueueRules; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [tries, setTries] = useState(String(rules.maxTries));
  const [back, setBack] = useState(rules.giveBackAfterHours !== null);
  const [hours, setHours] = useState(String(rules.giveBackAfterHours ?? 24));
  const triesOk = whole(tries, 2, 12);
  const hoursOk = !back || whole(hours, 1, 72);
  const save = useMutation({
    mutationFn: () => saveQueueRules({ maxTries: Number(tries), giveBackAfterHours: back ? Number(hours) : null }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["confirmations", "rules"] }); showToast("success", t("call.rules.saved")); onClose(); },
    onError: (e) => showToast("error", problemMessage(e, t("call.error"))),
  });
  return (
    <Modal open onClose={onClose} title={t("call.rules")}
      footer={<Button disabled={!triesOk || !hoursOk} loading={save.isPending} onClick={() => save.mutate()}>{t("call.save")}</Button>}>
      <div className="space-y-4">
        <Input type="number" min={2} max={12} label={t("call.rules.tries")} hint={t("call.rules.triesHint")} value={tries}
          error={triesOk ? null : t("call.rules.range", { a: "2", b: "12" })} onChange={(e) => setTries(e.target.value)} />
        <Checkbox label={t("call.rules.back")} checked={back} onChange={setBack} />
        {back ? (
          <Input type="number" min={1} max={72} label={t("call.rules.hours")} hint={t("call.rules.hoursHint")} value={hours}
            error={hoursOk ? null : t("call.rules.range", { a: "1", b: "72" })} onChange={(e) => setHours(e.target.value)} />
        ) : null}
      </div>
    </Modal>
  );
}
