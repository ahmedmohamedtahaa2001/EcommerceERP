import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link } from "react-router-dom";

import { Button, Card, ErrorState, Modal, Select, Skeleton, useToast } from "../../../components/ui";
import { ApiError } from "../../../lib/api/client";
import { listFlowRuns, listStartableFlows, startFlow } from "../../../lib/api/flows";
import { problemMessage } from "../../../lib/api/problem-message";
import { useCan } from "../../../lib/auth/use-can";
import { formatRelative } from "../../../lib/format";
import { useT } from "../../../lib/i18n";
import { RunState } from "./RunsTab";

/** What automation did with this order, and the flows a person may start for it. Nothing is shown when there is neither. */
export function OrderFlowsCard({ orderId, cancelled = false }: { orderId: string; cancelled?: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const canAct = useCan("orders:write");
  const canShip = useCan("shipments:write");
  const [open, setOpen] = useState(false);
  const [flowId, setFlowId] = useState("");
  const request = useRef("");
  const runs = useQuery({ queryKey: ["flow-runs", "order", orderId], queryFn: () => listFlowRuns({ orderId }),
    // One that was just started is still queued: watch it until it ends or waits.
    refetchInterval: (q) => (q.state.data?.runs.some((r) => r.status === "pending" || r.status === "running") ? 3_000 : false) });
  const startable = useQuery({ queryKey: ["flows", "startable"], queryFn: listStartableFlows, enabled: canAct && !cancelled });
  const flows = (canAct && !cancelled ? startable.data?.flows ?? [] : [])
    // One that runs only once for an order, and did.
    .filter((f) => (canShip || !f.ships) && !(f.once && runs.data?.runs.some((r) => r.flowId === f.id)));
  const chosen = flows.find((f) => f.id === flowId) ?? flows[0];
  const choose = (id: string) => { request.current = ""; setFlowId(id); };
  const start = useMutation({
    mutationFn: (id: string) => startFlow(id, { orderId, requestId: (request.current ||= crypto.randomUUID()) }),
    onSuccess: () => { request.current = ""; setOpen(false); showToast("success", t("fl.hand.done")); },
    // A clear refusal ends this request. With no answer it may have started: the same number is sent again.
    onError: (e) => { if (e instanceof ApiError && e.status < 500) request.current = ""; showToast("error", problemMessage(e, t("fl.error"))); },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["flow-runs"] }),
  });
  if (!runs.data?.runs.length && flows.length === 0) return null;
  return (
    <Card className="p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-subtitle2 font-semibold text-ink-900">{t("fl.order.title")}</h2>
        {flows.length > 0 ? <Button size="sm" variant="outlined" onClick={() => { if (!flows.some((f) => f.id === flowId)) choose(flows[0]!.id); setOpen(true); }}>{t("fl.hand.start")}</Button> : null}
      </div>
      {runs.data?.runs.length ? (
        <ul className="mt-3 divide-y divide-ink-200">
          {runs.data.runs.map((r) => (
            <li key={r.id} className="flex items-center justify-between gap-3 py-2.5">
              <span className="min-w-0"><Link to={`/automations/runs/${r.id}`} className="font-medium text-primary hover:underline" dir="auto">{r.flowName}</Link><span className="block text-caption text-ink-600">{formatRelative(r.startedAt)}</span></span>
              <span className="text-end"><RunState run={r} /></span>
            </li>
          ))}
        </ul>
      ) : runs.isSuccess ? <p className="mt-2 text-body2 text-ink-600">{t("fl.hand.none")}</p>
        : runs.isError ? <ErrorState error={runs.error} onRetry={() => void runs.refetch()} /> : <Skeleton className="mt-3 h-10" />}
      <Link to="/automations/runs" className="mt-3 inline-block text-caption text-primary hover:underline">{t("fl.runs.all")}</Link>
      <Modal open={open} onClose={() => setOpen(false)} title={t("fl.hand.start")} footer={(
        <>
          <Button variant="outlined" onClick={() => setOpen(false)}>{t("action.cancel")}</Button>
          <Button loading={start.isPending} disabled={!chosen} onClick={() => { if (chosen) start.mutate(chosen.id); }}>{t("fl.hand.go")}</Button>
        </>
      )}>
        {chosen ? (
          <div className="space-y-4">
            <Select label={t("fl.col.name")} value={chosen.id} onChange={(e) => choose(e.target.value)} options={flows.map((f) => ({ value: f.id, label: f.name }))} />
            <div><p className="text-caption text-ink-600">{t("fl.hand.steps")}</p><p className="mt-1 text-body2 text-ink-800">{chosen.steps.map((s) => t(`fl.step.${s}`)).join(" · ")}</p></div>
            {chosen.texts.map((text, i) => <p key={i} dir="auto" className="whitespace-pre-wrap rounded-md bg-surface-subtle p-3 text-body2 text-ink-800">{text}</p>)}
            {chosen.writes ? <p className="rounded-md bg-warning-light p-3 text-caption text-warning-dark">{t("fl.hand.writes")}</p> : null}
            {chosen.ships ? <p className="rounded-md bg-warning-light p-3 text-caption text-warning-dark">{t("fl.publish.ships")}</p> : null}
          </div>
        ) : null}
      </Modal>
    </Card>
  );
}
