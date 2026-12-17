import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";

import {
  Button,
  Card,
  ConfirmDialog,
  ErrorState,
  Input,
  Modal,
  PageHeader,
  Skeleton,
  Table,
  TD,
  TH,
  THead,
  TR,
  Tag,
  useToast,
} from "../../components/ui";
import { problemMessage } from "../../lib/api/problem-message";
import {
  cancelManufacturingOrder,
  completeManufacturingOrder,
  getManufacturingOrder,
  holdManufacturingOrder,
  resumeManufacturingOrder,
  cancelLay,
  listLays,
  listMaterialIssues,
  releaseManufacturingOrder,
  skipJob,
  type Job,
  type Lay,
  type MoDetail,
} from "../../lib/api/manufacturing";
import { formatDate, formatDayAndTime, formatMoney, formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { RecordRunModal, SettleModal } from "./JobDialogs";
import { CutLayModal, LayStatusTag, PlanLayModal, RatioText, invalidateCutting } from "./CuttingDialogs";
import { WipBoard } from "./FloorParts";
import { MaterialMoveModal } from "./MaterialDialogs";
import { JobStatusTag, MoStatusTag, PriorityTag, useCan, wholeNumber } from "./shared";
import { StepLine } from "./WorkerPicker";

/** One manufacturing order: lines and demand, the steps with their pieces, materials and runs. */
export function ManufacturingOrderPage() {
  const t = useT();
  const { moId = "" } = useParams<{ moId: string }>();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const canApprove = useCan("manufacturing:approve");
  const canExecute = useCan("manufacturing:execute");
  const canPlan = useCan("manufacturing:write");
  const [recording, setRecording] = useState<Job | null>(null);
  const [settling, setSettling] = useState<Job | null>(null);
  const [completing, setCompleting] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const canMove = useCan("manufacturing:materials");
  const [moving, setMoving] = useState<{ material: MoDetail["materials"][number]; kind: "issue" | "return" } | null>(null);
  const q = useQuery({ queryKey: ["mfg-order", moId], queryFn: () => getManufacturingOrder(moId), refetchInterval: 30_000 });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["mfg-order", moId] });
    void qc.invalidateQueries({ queryKey: ["mfg-orders"] });
    void qc.invalidateQueries({ queryKey: ["mfg-overview"] });
    void qc.invalidateQueries({ queryKey: ["mfg-wip"] });
  };
  const onError = (e: unknown) => showToast("error", problemMessage(e, t("mfg.error")));
  const release = useMutation({ mutationFn: () => releaseManufacturingOrder(moId), onSuccess: refresh, onError });
  const cancel = useMutation({
    mutationFn: () => cancelManufacturingOrder(moId),
    onSuccess: () => {
      setConfirmCancel(false);
      refresh();
    },
    onError,
  });
  const skip = useMutation({ mutationFn: (jobId: string) => skipJob(jobId), onSuccess: refresh, onError });
  const [holding, setHolding] = useState(false);
  const resume = useMutation({ mutationFn: () => resumeManufacturingOrder(moId), onSuccess: refresh, onError });

  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-64" />;
  const mo = q.data;
  const running = mo.status === "released" || mo.status === "in_progress";
  return (
    <div className="space-y-6">
      <PageHeader
        title={`${mo.number} · ${mo.productName}`}
        description={t("mfg.order.summary", {
          pieces: formatNumber(mo.plannedQty),
          bom: mo.bomVersion ? formatNumber(mo.bomVersion) : "—",
          routing: mo.routingVersion ? formatNumber(mo.routingVersion) : "—",
        })}
        meta={
          <span className="inline-flex items-center gap-2">
            <MoStatusTag status={mo.status} late={mo.late} /> <PriorityTag priority={mo.priority} />
            {mo.plannedFinish ? <span className="text-caption text-ink-600">{t("mfg.due", { date: formatDate(mo.plannedFinish) })}</span> : null}
          </span>
        }
        actions={
          canApprove ? (
            <div className="flex flex-wrap gap-2">
              {mo.status === "draft" ? (
                <Button disabled={release.isPending} onClick={() => release.mutate()}>{t("mfg.order.release")}</Button>
              ) : null}
              {mo.status === "in_progress" ? <Button onClick={() => setCompleting(true)}>{t("mfg.order.complete")}</Button> : null}
              {running ? (
                <Button variant="ghost" onClick={() => setHolding(true)}>{t("mfg.hold.hold")}</Button>
              ) : null}
              {mo.status === "on_hold" ? (
                <Button disabled={resume.isPending} onClick={() => resume.mutate()}>{t("mfg.hold.resume")}</Button>
              ) : null}
              {mo.status === "draft" || (mo.status === "released" && mo.runs.length === 0) ? (
                <Button variant="danger-outlined" onClick={() => setConfirmCancel(true)}>{t("mfg.order.cancel")}</Button>
              ) : null}
            </div>
          ) : undefined
        }
      />
      {mo.status === "draft" ? <p className="rounded-md bg-info-light p-3 text-body-sm">{t("mfg.order.draftHint")}</p> : null}
      {mo.status === "on_hold" ? (
        <p className="rounded-md bg-warning-light p-3 text-body-sm">{t("mfg.hold.banner", { reason: mo.holdReason ?? "" })}</p>
      ) : null}

      <Card className="p-0">
        <h2 className="px-4 pt-4 font-semibold">{t("mfg.order.lines")}</h2>
        <Table ariaLabel={t("mfg.order.lines")}>
          <THead>
            <TR>
              <TH>{t("mfg.variant")}</TH>
              <TH>{t("mfg.col.planned")}</TH>
              <TH>{t("mfg.col.finished")}</TH>
              <TH>{t("mfg.order.serves")}</TH>
            </TR>
          </THead>
          <tbody>
            {mo.lines.map((l) => (
              <TR key={l.id}>
                <TD>
                  {l.variantTitle} <span className="font-mono text-caption text-ink-500">{l.sku}</span>
                </TD>
                <TD>{formatNumber(l.plannedQty)}</TD>
                <TD>{mo.status === "completed" ? formatNumber(l.finishedQty) : "—"}</TD>
                <TD className="text-caption">
                  {l.allocations.length === 0
                    ? t("mfg.order.forStock")
                    : l.allocations
                        .map((a) => `${a.demandNumber}${a.orderNumber ? ` (${a.orderNumber})` : ""} × ${formatNumber(a.quantity)}`)
                        .join(" · ")}
                </TD>
              </TR>
            ))}
          </tbody>
        </Table>
      </Card>

      {mo.jobs.length > 0 ? (
        <Card className="p-0">
          <div className="flex items-center justify-between px-4 pt-4">
            <h2 className="font-semibold">{t("mfg.order.steps")}</h2>
            <span className="text-body-sm text-ink-600">{t("mfg.order.output", { count: formatNumber(mo.output) })}</span>
          </div>
          <Table ariaLabel={t("mfg.order.steps")}>
            <THead>
              <TR>
                <TH>{t("mfg.step")}</TH>
                <TH>{t("mfg.after")}</TH>
                <TH>{t("mfg.col.received")}</TH>
                <TH>{t("mfg.qty.good")}</TH>
                <TH>{t("mfg.qty.rework")}</TH>
                <TH>{t("mfg.qty.scrap")}</TH>
                <TH>{t("mfg.qty.hold")}</TH>
                <TH>{t("mfg.col.left")}</TH>
                <TH>{t("mfg.col.status")}</TH>
                <TH>{t("mfg.col.actions")}</TH>
              </TR>
            </THead>
            <tbody>
              {mo.jobs.map((j) => (
                <TR key={j.id}>
                  <TD>
                    <div className="font-semibold">{j.name}</div>
                    <div className="text-caption text-ink-600">
                      {t(`mfg.dept.${j.department}`)}
                      {j.executionType === "outsourced" ? ` · ${t("mfg.exec.outsourced")}` : ""}
                      {j.qcGate ? ` · ${t("mfg.qcGate")}` : ""}
                      {j.optional ? ` · ${t("mfg.optional")}` : ""}
                    </div>
                    <StepLine jobId={j.id} lineId={j.lineId} canPlan={canPlan} />
                  </TD>
                  <TD className="text-caption">{j.predecessors.length === 0
                      ? "—"
                      : j.predecessors.map((k) => mo.jobs.find((x) => x.stepKey === k)?.name ?? k).join(" + ")}</TD>
                  <TD>{formatNumber(j.receivedQty)}</TD>
                  <TD>{formatNumber(j.goodQty)}</TD>
                  <TD>{j.reworkQty > 0 ? <Tag tone="warning">{formatNumber(j.reworkQty)}</Tag> : "0"}</TD>
                  <TD>{formatNumber(j.scrapQty)}</TD>
                  <TD>{j.holdQty > 0 ? <Tag tone="warning">{formatNumber(j.holdQty)}</Tag> : "0"}</TD>
                  <TD>{formatNumber(j.availableQty)}</TD>
                  <TD><JobStatusTag status={j.status} /></TD>
                  <TD>
                    {running ? (
                      <div className="flex flex-wrap gap-1">
                        {canExecute && j.availableQty > 0 && j.status !== "completed" && j.status !== "skipped" ? (
                          <Button size="sm" variant="outlined" onClick={() => setRecording(j)}>{t("mfg.run.record")}</Button>
                        ) : null}
                        {canExecute && j.reworkQty + j.holdQty > 0 ? (
                          <Button size="sm" variant="text" onClick={() => setSettling(j)}>{t("mfg.settle.open")}</Button>
                        ) : null}
                        {canApprove && j.optional && j.goodQty + j.reworkQty + j.scrapQty + j.holdQty === 0 && j.status !== "skipped" ? (
                          <Button size="sm" variant="text" disabled={skip.isPending} onClick={() => skip.mutate(j.id)}>{t("mfg.skip")}</Button>
                        ) : null}
                      </div>
                    ) : null}
                  </TD>
                </TR>
              ))}
            </tbody>
          </Table>
        </Card>
      ) : null}

      {mo.materials.length > 0 ? (
        <Card className="p-0">
          <h2 className="px-4 pt-4 font-semibold">{t("mfg.order.materials")}</h2>
          <Table ariaLabel={t("mfg.order.materials")}>
            <THead>
              <TR>
                <TH>{t("mfg.material")}</TH>
                <TH>{t("mfg.col.needed")}</TH>
                <TH>{t("mfg.issue.issued")}</TH>
                <TH>{t("mfg.issue.toIssue")}</TH>
                <TH>{t("mfg.store.available")}</TH>
                <TH>{t("mfg.col.standardCost")}</TH>
                <TH />
              </TR>
            </THead>
            <tbody>
              {mo.materials.map((m) => {
                const unit = t(`mfg.unit.${m.unit}`);
                const net = m.issued - m.returned;
                const short = m.outstanding > m.available;
                return (
                  <TR key={m.materialId}>
                    <TD>
                      {m.name} <span className="font-mono text-caption text-ink-500">{m.code}</span>
                    </TD>
                    <TD>
                      {formatNumber(m.quantity)} {unit}
                    </TD>
                    <TD>
                      {formatNumber(net)} {unit}
                      {m.returned > 0 ? (
                        <div className="text-caption text-ink-500">{t("mfg.issue.returnedSome", { qty: `${formatNumber(m.returned)} ${unit}` })}</div>
                      ) : null}
                    </TD>
                    <TD>
                      {m.outstanding > 0 ? `${formatNumber(m.outstanding)} ${unit}` : <Tag tone="success">{t("mfg.issue.allIssued")}</Tag>}
                    </TD>
                    <TD className={short && m.outstanding > 0 ? "text-alert" : undefined}>
                      {formatNumber(m.available)} {unit}
                      {short && m.outstanding > 0 ? <div className="text-caption">{t("mfg.issue.short")}</div> : null}
                    </TD>
                    <TD>{formatMoney(Math.round(m.quantity * m.standardCostMinor))}</TD>
                    <TD>
                      {canMove ? (
                        <div className="flex gap-1">
                          {running ? (
                            <Button size="sm" variant="outlined" onClick={() => setMoving({ material: m, kind: "issue" })}>
                              {t("mfg.issue.issue")}
                            </Button>
                          ) : null}
                          {net > 0 && mo.status !== "draft" ? (
                            <Button size="sm" variant="text" onClick={() => setMoving({ material: m, kind: "return" })}>
                              {t("mfg.issue.return")}
                            </Button>
                          ) : null}
                        </div>
                      ) : null}
                    </TD>
                  </TR>
                );
              })}
            </tbody>
          </Table>
          <p className="px-4 pb-4 text-caption text-ink-600">{t("mfg.order.materialsHint")}</p>
        </Card>
      ) : null}

      {mo.status !== "draft" && mo.materials.length > 0 ? <MaterialHistory moId={mo.id} /> : null}

      {mo.status !== "draft" ? <CuttingCard mo={mo} /> : null}

      {mo.status !== "draft" ? <WipBoard moId={mo.id} /> : null}

      {mo.runs.length > 0 ? (
        <Card className="p-0">
          <h2 className="px-4 pt-4 font-semibold">{t("mfg.order.runs")}</h2>
          <Table ariaLabel={t("mfg.order.runs")}>
            <THead>
              <TR>
                <TH>{t("mfg.col.when")}</TH>
                <TH>{t("mfg.step")}</TH>
                <TH>{t("mfg.col.who")}</TH>
                <TH>{t("mfg.qty.good")}</TH>
                <TH>{t("mfg.qty.rework")}</TH>
                <TH>{t("mfg.qty.scrap")}</TH>
                <TH>{t("mfg.qty.hold")}</TH>
                <TH>{t("mfg.notes")}</TH>
              </TR>
            </THead>
            <tbody>
              {mo.runs.map((r) => (
                <TR key={r.id}>
                  <TD>{r.status === "open" ? <Tag tone="primary">{t("mfg.run.open")}</Tag> : <When iso={r.endedAt ?? r.startedAt} />}</TD>
                  <TD>{mo.jobs.find((j) => j.id === r.jobId)?.name ?? r.stepKey}</TD>
                  <TD>
                    {r.workerNames && r.workerNames.length > 0 ? r.workerNames.join("، ") : (r.operatorName ?? "—")}
                    {r.workstation ? ` · ${r.workstation}` : ""}
                    {r.lineName ? <div className="text-caption text-ink-600">{r.lineName}</div> : null}
                  </TD>
                  <TD>{formatNumber(r.goodQty)}</TD>
                  <TD>{formatNumber(r.reworkQty)}</TD>
                  <TD>{formatNumber(r.scrapQty)}</TD>
                  <TD>{formatNumber(r.holdQty)}</TD>
                  <TD className="text-caption">{r.notes ?? ""}</TD>
                </TR>
              ))}
            </tbody>
          </Table>
        </Card>
      ) : null}

      <p className="text-body-sm">
        <Link className="text-primary hover:underline" to="/manufacturing/orders">{t("mfg.backToOrders")}</Link>
      </p>

      {recording ? <RecordRunModal job={recording} onClose={() => setRecording(null)} /> : null}
      {settling ? <SettleModal job={settling} onClose={() => setSettling(null)} /> : null}
      {moving ? <MaterialMoveModal moId={mo.id} material={moving.material} kind={moving.kind} onClose={() => setMoving(null)} /> : null}
      {completing ? <CompleteModal mo={mo} onClose={() => setCompleting(false)} onDone={refresh} /> : null}
      {holding ? <HoldModal moId={mo.id} number={mo.number} onClose={() => setHolding(false)} onDone={refresh} /> : null}
      <ConfirmDialog
        open={confirmCancel}
        title={t("mfg.order.cancelTitle", { number: mo.number })}
        body={t("mfg.order.cancelBody")}
        confirmLabel={t("mfg.order.cancel")}
        loading={cancel.isPending}
        onConfirm={() => cancel.mutate()}
        onClose={() => setConfirmCancel(false)}
      />
    </div>
  );
}

function When({ iso }: { iso: string }) {
  const { date, time } = formatDayAndTime(iso);
  return (
    <span>
      {date} <span className="text-caption text-ink-600">{time}</span>
    </span>
  );
}

/** Finished pieces per line; they must add up to the last step's good output. */
function CompleteModal({ mo, onClose, onDone }: { mo: MoDetail; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const { showToast } = useToast();
  // Suggest: fill lines in order, up to their planned pieces, from the output.
  const [qty, setQty] = useState<Record<string, string>>(() => {
    let left = mo.output;
    return Object.fromEntries(
      mo.lines.map((l) => {
        const give = Math.min(left, l.plannedQty);
        left -= give;
        return [l.id, String(give)];
      }),
    );
  });
  const total = Object.values(qty).reduce((s, v) => s + (v === "0" ? 0 : wholeNumber(v)), 0);
  const save = useMutation({
    mutationFn: () =>
      completeManufacturingOrder(mo.id, Object.fromEntries(Object.entries(qty).map(([k, v]) => [k, v === "0" ? 0 : wholeNumber(v)]))),
    onSuccess: () => {
      onDone();
      showToast("success", t("mfg.order.completed", { number: mo.number }));
      onClose();
    },
    onError: (e) => showToast("error", problemMessage(e, t("mfg.error"))),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={t("mfg.order.completeTitle", { number: mo.number })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("mfg.cancel")}</Button>
          <Button disabled={total !== mo.output || save.isPending} onClick={() => save.mutate()}>{t("mfg.order.complete")}</Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-body-sm">{t("mfg.order.completeHint", { output: formatNumber(mo.output) })}</p>
        {mo.lines.map((l) => (
          <Input
            key={l.id}
            label={`${l.variantTitle} (${t("mfg.col.planned")} ${formatNumber(l.plannedQty)})`}
            type="number"
            min={0}
            value={qty[l.id] ?? "0"}
            onChange={(e) => setQty({ ...qty, [l.id]: e.target.value })}
          />
        ))}
        <p className={`text-body-sm ${total === mo.output ? "text-ink-600" : "text-alert"}`}>
          {t("mfg.order.completeTotal", { total: formatNumber(total), output: formatNumber(mo.output) })}
        </p>
      </div>
    </Modal>
  );
}

/** What went to the order and what came back, newest first. */
function MaterialHistory({ moId }: { moId: string }) {
  const t = useT();
  const q = useQuery({ queryKey: ["mfg-material-issues", moId], queryFn: () => listMaterialIssues(moId) });
  const rows = q.data?.issues ?? [];
  if (q.isError || rows.length === 0) return null;
  return (
    <Card className="p-0">
      <h2 className="px-4 pt-4 font-semibold">{t("mfg.issue.history")}</h2>
      <Table ariaLabel={t("mfg.issue.history")}>
        <THead>
          <TR>
            <TH>{t("mfg.col.when")}</TH>
            <TH>{t("mfg.material")}</TH>
            <TH>{t("mfg.issue.movement")}</TH>
            <TH>{t("mfg.roll.roll")}</TH>
            <TH>{t("mfg.store.location")}</TH>
            <TH>{t("mfg.col.who")}</TH>
          </TR>
        </THead>
        <tbody>
          {rows.map((r) => (
            <TR key={r.id}>
              <TD>
                <When iso={r.createdAt} />
              </TD>
              <TD>
                {r.materialName} <span className="font-mono text-caption text-ink-500">{r.materialCode}</span>
              </TD>
              <TD>
                <Tag tone={r.kind === "issue" ? "info" : "secondary"}>{t(`mfg.issue.kind.${r.kind}`)}</Tag>{" "}
                {formatNumber(r.quantity)} {t(`mfg.unit.${r.unit}`)}
              </TD>
              <TD className="font-mono">{r.rollCode ?? "—"}</TD>
              <TD>{r.locationName ?? "—"}</TD>
              <TD>{r.createdByName ?? "—"}</TD>
            </TR>
          ))}
        </tbody>
      </Table>
    </Card>
  );
}

/**
 * Lays for this order: plan one from a marker, cut it (rolls, plies, end
 * bits, remnants), then print its bundle tickets.
 */
function CuttingCard({ mo }: { mo: MoDetail }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const canPlan = useCan("manufacturing:write");
  const canCut = useCan("manufacturing:execute");
  const canReturn = useCan("manufacturing:materials");
  const [planning, setPlanning] = useState(false);
  const [cutting, setCutting] = useState<Lay | null>(null);
  const q = useQuery({ queryKey: ["mfg-lays", mo.id], queryFn: () => listLays({ moId: mo.id }) });
  const cancel = useMutation({
    mutationFn: (id: string) => cancelLay(id),
    onSuccess: () => invalidateCutting(qc),
    onError: (e) => showToast("error", problemMessage(e, t("mfg.error"))),
  });
  const running = mo.status === "released" || mo.status === "in_progress";
  const lays = q.data?.lays ?? [];
  if (q.isError || (!running && lays.length === 0)) return null;
  const cutPieces = lays.reduce((s, l) => s + (l.status === "cut" ? (l.pieces ?? 0) : 0), 0);
  return (
    <Card className="p-0">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-4">
        <div>
          <h2 className="font-semibold">{t("mfg.cutting.lays")}</h2>
          <p className="text-caption text-ink-600">
            {t("mfg.lay.orderSummary", { cut: formatNumber(cutPieces), planned: formatNumber(mo.plannedQty) })}
          </p>
        </div>
        {running && canPlan ? <Button size="sm" onClick={() => setPlanning(true)}>{t("mfg.lay.plan")}</Button> : null}
      </div>
      {lays.length === 0 ? (
        <p className="px-4 pb-4 pt-2 text-body-sm text-ink-600">{t("mfg.lay.noneYet")}</p>
      ) : (
        <Table ariaLabel={t("mfg.cutting.lays")}>
          <THead>
            <TR>
              <TH>{t("mfg.lay.lay")}</TH>
              <TH>{t("mfg.marker.ratio")}</TH>
              <TH>{t("mfg.lay.plies")}</TH>
              <TH>{t("mfg.lay.pieces")}</TH>
              <TH>{t("mfg.lay.fabric")}</TH>
              <TH>{t("mfg.lay.rolls")}</TH>
              <TH />
            </TR>
          </THead>
          <tbody>
            {lays.map((l) => (
              <TR key={l.id}>
                <TD className="whitespace-nowrap">
                  <span className="font-mono">{l.number}</span> <LayStatusTag status={l.status} />
                </TD>
                <TD className="text-caption"><RatioText ratios={l.ratios} /></TD>
                <TD>{l.status === "cut" ? formatNumber(l.cutPlies ?? 0) : formatNumber(l.plannedPlies)}</TD>
                <TD>{l.pieces !== null ? formatNumber(l.pieces) : "—"}</TD>
                <TD className="whitespace-nowrap">
                  {l.usedFabric !== null
                    ? t("mfg.lay.usedOf", { used: formatNumber(l.usedFabric), planned: formatNumber(l.plannedFabric), unit: t(`mfg.unit.${l.unit}`) })
                    : `${formatNumber(l.plannedFabric)} ${t(`mfg.unit.${l.unit}`)}`}
                </TD>
                <TD className="text-caption">
                  {l.rolls.map((r) => (
                    <div key={r.rollId} className="whitespace-nowrap">
                      <span className="font-mono">{r.rollCode}</span> × {formatNumber(r.plies)}
                      {r.remnantRollCode ? ` → ${r.remnantRollCode}` : ""}
                    </div>
                  ))}
                </TD>
                <TD>
                  <div className="flex flex-wrap gap-1">
                    {l.status === "planned" && running && canCut ? (
                      <Button size="sm" onClick={() => setCutting(l)}>{t("mfg.lay.cut")}</Button>
                    ) : null}
                    {l.status === "planned" && canPlan ? (
                      <Button size="sm" variant="ghost" disabled={cancel.isPending} onClick={() => cancel.mutate(l.id)}>
                        {t("mfg.lay.cancel")}
                      </Button>
                    ) : null}
                    {l.status === "cut" ? (
                      <Link className="whitespace-nowrap text-body-sm text-primary hover:underline" to={`/manufacturing/lays/${l.id}/tickets`}>
                        {t("mfg.lay.ticketsShort", { count: formatNumber(l.bundleCount) })}
                      </Link>
                    ) : null}
                  </div>
                </TD>
              </TR>
            ))}
          </tbody>
        </Table>
      )}
      {planning ? <PlanLayModal mo={mo} onClose={() => setPlanning(false)} /> : null}
      {cutting ? <CutLayModal lay={cutting} canReturn={canReturn} onClose={() => setCutting(null)} /> : null}
    </Card>
  );
}

/** Holding an order stops all work on it (runs, bundles, issues) until it is resumed. */
function HoldModal({ moId, number, onClose, onDone }: { moId: string; number: string; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const { showToast } = useToast();
  const [reason, setReason] = useState("");
  const hold = useMutation({
    mutationFn: () => holdManufacturingOrder(moId, reason.trim()),
    onSuccess: () => {
      onDone();
      onClose();
    },
    onError: (e) => showToast("error", problemMessage(e, t("mfg.error"))),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={t("mfg.hold.title", { number })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("mfg.cancel")}</Button>
          <Button disabled={!reason.trim() || hold.isPending} onClick={() => hold.mutate()}>{t("mfg.hold.hold")}</Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-body-sm text-ink-600">{t("mfg.hold.body")}</p>
        <Input label={t("mfg.settle.reason")} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
      </div>
    </Modal>
  );
}
