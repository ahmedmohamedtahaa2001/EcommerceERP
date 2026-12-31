import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";

import { listCallers, moveCustomers, type MoveRequest } from "../../lib/api/call-queue";
import { problemMessage } from "../../lib/api/problem-message";
import { formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Button, Checkbox, ErrorState, Input, Modal, Select, Skeleton, useToast } from "../../components/ui";

/** Moves many customers. What will happen is always shown first, and exactly those customers move, or none. */
export function MoveManyDialog({ from: start, fromName, taskIds, onClose, onMoved }: {
  /** Whose customers; null: nobody's. Not used with `taskIds`. */
  from: string | null;
  /** Shown when that person left and is no longer among the callers. */
  fromName?: string | null;
  taskIds?: string[];
  onClose: () => void;
  onMoved: () => void;
}) {
  const t = useT();
  const { showToast } = useToast();
  const n = formatNumber;
  const [from, setFrom] = useState(start);
  const [to, setTo] = useState<string[]>([]);
  const [how, setHow] = useState<MoveRequest["how"]>("all");
  const [count, setCount] = useState("10");
  const [started, setStarted] = useState(true);
  const callers = useQuery({ queryKey: ["confirmations", "callers"], queryFn: listCallers });
  const people = callers.data?.callers ?? [];
  const receivers = to.filter((id) => taskIds || id !== from);
  const wanted = Number(count);
  const request: MoveRequest = {
    ...(taskIds ? { taskIds } : { from }), to: receivers, how, started, ...(how === "count" ? { count: wanted } : {}),
  };
  const ready = receivers.length > 0 && (how !== "count" || (Number.isInteger(wanted) && wanted >= 1 && wanted <= 10_000));
  const preview = useQuery({
    queryKey: ["confirmations", "move", request],
    queryFn: () => moveCustomers({ ...request, preview: true }),
    enabled: ready, staleTime: 0, gcTime: 0,
  });
  const move = useMutation({
    mutationFn: (shown: string) => moveCustomers({ ...request, preview: false, seen: shown }),
    onSuccess: (r) => { showToast("success", t("call.many.done", { n: n(r.customers) })); onMoved(); },
    // Something changed, or the answer was lost: look again before trying again.
    onError: (e) => { showToast("error", problemMessage(e, t("call.error"))); void preview.refetch(); },
  });
  const seen = ready && !preview.isFetching && !preview.isError ? preview.data : undefined;
  const reasons = seen ? (["onCall", "started", "already"] as const).filter((k) => seen.stayed[k] > 0) : [];
  return (
    <Modal
      open
      onClose={() => { if (!move.isPending) onClose(); }}
      title={taskIds ? t("call.many.titleChosen", { n: n(taskIds.length) }) : t("call.many.title")}
      footer={
        <Button disabled={!seen || seen.customers === 0} loading={move.isPending} onClick={() => move.mutate(seen!.seen)}>
          {seen ? t("call.many.move", { n: n(seen.customers) }) : t("call.move")}
        </Button>
      }
    >
      {callers.isError ? <ErrorState error={callers.error} onRetry={() => void callers.refetch()} /> : callers.isLoading ? <Skeleton className="h-24" /> : (
        <fieldset disabled={move.isPending} className="space-y-4">
          {taskIds ? null : (
            <Select label={t("call.many.from")} value={from ?? ""} onChange={(e) => { setFrom(e.target.value || null); if (!e.target.value && how === "balance") setHow("all"); }}
              options={[{ value: "", label: t("call.many.free") }, ...people.map((p) => ({ value: p.userId, label: t("call.move.open", { name: p.name ?? "—", n: n(p.open) }) })),
                ...(start !== null && !people.some((p) => p.userId === start) ? [{ value: start, label: fromName ?? t("call.leftTeam") }] : [])]} />
          )}
          <div role="group" aria-label={t("call.many.to")} className="space-y-2">
            <p className="font-semibold text-ink-900">{t("call.many.to")}</p>
            <div className="max-h-48 space-y-2 overflow-y-auto">
              {people.filter((p) => taskIds || p.userId !== from).map((p) => (
                <Checkbox key={p.userId} label={t("call.move.open", { name: p.name ?? "—", n: n(p.open) })} checked={to.includes(p.userId)}
                  onChange={(on) => setTo((s) => (on ? [...s, p.userId] : s.filter((x) => x !== p.userId)))} />
              ))}
            </div>
          </div>
          <Select label={t("call.many.how")} value={how} onChange={(e) => setHow(e.target.value as MoveRequest["how"])}
            options={(["all", "count", ...(taskIds || from === null ? [] : ["balance" as const])] as const).map((k) => ({ value: k, label: t(`call.many.how.${k}`) }))} />
          {how === "count" ? <Input type="number" min={1} max={10000} label={t("call.many.count")} value={count} onChange={(e) => setCount(e.target.value)} /> : null}
          <Checkbox label={t("call.many.started")} checked={started} onChange={setStarted} />
          <div aria-live="polite" className="rounded border border-ink-200 p-3">
            {!ready ? <p className="text-ink-600">{t("call.many.choose")}</p>
              : preview.isError ? <p className="text-alert">{problemMessage(preview.error, t("call.error"))}</p>
              : !seen ? <Skeleton className="h-10" /> : (
                <div className="space-y-1">
                  <p className="font-semibold text-ink-900">{t("call.many.result", { n: n(seen.customers), total: n(seen.total), orders: n(seen.orders) })}</p>
                  {reasons.map((k) => <p key={k} className="text-caption text-ink-600">{t(`call.many.stay.${k}`, { n: n(seen.stayed[k]) })}</p>)}
                  <ul className="text-caption">
                    {seen.people.map((p) => <li key={p.userId}>{t("call.many.person", { name: p.name ?? "—", before: n(p.before), after: n(p.after) })}</li>)}
                  </ul>
                </div>
              )}
          </div>
        </fieldset>
      )}
    </Modal>
  );
}
