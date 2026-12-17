import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";

import { Button, Card, Input, PageHeader, Table, TD, TH, THead, TR, useToast } from "../../components/ui";
import { problemMessage } from "../../lib/api/problem-message";
import {
  findBundle,
  receiveBundle,
  recordBundle,
  settleBundle,
  type BundleStep,
  type BundleView,
} from "../../lib/api/manufacturing";
import { formatDayAndTime, formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { BundleStatusTag, scanLink } from "./FloorParts";
import { MoStatusTag, useCan } from "./shared";
import { WorkerPicker } from "./WorkerPicker";

const SCAN_ID = "bundle-scan";
/** Ready for the next scan: focus the box and select its text, so the scanner's input replaces it. */
const readyForScan = () => {
  const el = document.getElementById(SCAN_ID) as HTMLInputElement | null;
  el?.focus();
  el?.select();
};

const whole = (text: string) => (/^\d+$/.test(text.trim()) ? Number(text) : NaN);

function invalidateFloor(qc: ReturnType<typeof useQueryClient>) {
  for (const key of ["mfg-wip", "mfg-order", "mfg-orders", "mfg-floor", "mfg-overview"]) void qc.invalidateQueries({ queryKey: [key] });
}

/**
 * The floor's scan screen. A barcode scanner types the bundle code and
 * Enter; the screen shows where the bundle is and what can be done with it:
 * take it in at a step, record it there, or decide a rework/held bundle.
 * After each action the box is ready for the next scan.
 */
export function ScanPage() {
  const t = useT();
  const { showToast } = useToast();
  const [params, setParams] = useSearchParams();
  const [code, setCode] = useState(params.get("code") ?? "");
  const [view, setView] = useState<BundleView | null>(null);
  const find = useMutation({
    mutationFn: (value: string) => findBundle(value),
    onSuccess: (v) => {
      setView(v);
      setParams({ code: v.bundle.code }, { replace: true });
      readyForScan();
    },
    onError: (e) => {
      setView(null);
      showToast("error", problemMessage(e, t("mfg.scan.notFound")));
      readyForScan();
    },
  });
  // Arriving with ?code= (a link from a board or a child bundle) looks it up.
  const linked = params.get("code");
  useEffect(() => {
    if (linked && linked !== view?.bundle.code) {
      setCode(linked);
      find.mutate(linked);
    }
  }, [linked]);

  const onDone = (v: BundleView) => {
    setView(v);
    readyForScan();
  };

  return (
    <div className="space-y-6">
      <PageHeader title={t("mfg.scan.title")} description={t("mfg.scan.description")} />
      <form
        className="flex items-end gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (code.trim()) find.mutate(code.trim());
        }}
      >
        <div className="grow" dir="ltr">
          <Input
            id={SCAN_ID}
            label={t("mfg.scan.code")}
            value={code}
            autoFocus
            autoComplete="off"
            className="font-mono"
            onChange={(e) => setCode(e.target.value)}
          />
        </div>
        <Button type="submit" disabled={!code.trim() || find.isPending}>{t("mfg.scan.find")}</Button>
      </form>
      {view ? <BundleCard key={`${view.bundle.id}:${view.history.length}`} view={view} onDone={onDone} /> : null}
    </div>
  );
}

function BundleCard({ view, onDone }: { view: BundleView; onDone: (v: BundleView) => void }) {
  const t = useT();
  const canWork = useCan("manufacturing:execute");
  const { bundle, order, steps } = view;
  const moving = bundle.status === "cut" || bundle.status === "in_progress";
  const waiting = bundle.status === "rework" || bundle.status === "hold";
  const running = order.status === "released" || order.status === "in_progress";
  const next = steps.filter((s) => s.next);
  const holder = steps.find((s) => s.jobId === bundle.holderJobId);
  return (
    <div className="space-y-4">
      <Card className="space-y-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="font-mono text-lg font-semibold" dir="ltr">{bundle.code}</p>
            <p className="text-body-sm">
              {bundle.productName} · {bundle.variantTitle} <bdi className="font-mono text-caption text-ink-500">{bundle.sku}</bdi>
            </p>
            <p className="text-caption text-ink-600">
              <Link className="text-primary hover:underline" to={`/manufacturing/orders/${order.id}`}><bdi>{order.number}</bdi></Link>
              {bundle.rollCode ? <> · {t("mfg.roll.roll")} <bdi>{bundle.rollCode}</bdi></> : null}
              {bundle.dyeLot ? <> · <bdi>{t("mfg.roll.dyeLotShort", { lot: bundle.dyeLot })}</bdi></> : null}
              {bundle.shade ? <> · <bdi>{bundle.shade}</bdi></> : null}
              {bundle.parentCode ? <> · {t("mfg.bundle.from")} <Link className="font-mono text-primary hover:underline" to={scanLink(bundle.parentCode)}><bdi>{bundle.parentCode}</bdi></Link></> : null}
            </p>
          </div>
          <div className="text-end">
            <p className="text-2xl font-bold">× {formatNumber(bundle.pieces)}</p>
            <BundleStatusTag status={bundle.status} />
            {bundle.pieces !== bundle.quantity ? (
              <p className="text-caption text-ink-500">{t("mfg.bundle.startedWith", { qty: formatNumber(bundle.quantity) })}</p>
            ) : null}
          </div>
        </div>
        {holder ? (
          <p className="text-caption text-ink-600">
            {t("mfg.bundle.heldAt", { step: holder.name })}
            {bundle.receivedByName ? ` · ${bundle.receivedByName}` : ""}
          </p>
        ) : null}
        {!running ? (
          <p className="rounded-md bg-warning-light p-3 text-body-sm">
            <MoStatusTag status={order.status} />{" "}
            {order.status === "on_hold" ? t("mfg.hold.banner", { reason: order.holdReason ?? "" }) : t("mfg.scan.notRunning")}
          </p>
        ) : null}
        <StepTrail steps={steps} />
      </Card>

      {canWork && running && moving
        ? next.map((s) => <StepActions key={s.jobId} view={view} step={s} onDone={onDone} />)
        : null}
      {canWork && running && waiting ? <SettleCard view={view} onDone={onDone} /> : null}
      {moving && next.length === 0 && running ? <p className="text-body-sm text-ink-600">{t("mfg.scan.nothingNext")}</p> : null}

      {view.children.length > 0 ? (
        <Card className="p-4">
          <h2 className="mb-2 font-semibold">{t("mfg.bundle.children")}</h2>
          <ul className="space-y-1 text-body-sm">
            {view.children.map((ch) => (
              <li key={ch.code} className="flex items-center gap-2">
                <Link className="font-mono text-primary hover:underline" to={scanLink(ch.code)} dir="ltr">{ch.code}</Link>
                × {formatNumber(ch.pieces)} <BundleStatusTag status={ch.status} />
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      <History view={view} />
    </div>
  );
}

/** The order's steps, with what this bundle has been through and where it can go. */
function StepTrail({ steps }: { steps: BundleStep[] }) {
  const t = useT();
  return (
    <ol className="flex flex-wrap gap-2" aria-label={t("mfg.bundle.steps")}>
      {steps.map((s) => (
        <li
          key={s.jobId}
          className={`rounded-full border px-3 py-1 text-caption ${
            s.passed
              ? "border-success bg-success-light text-success"
              : s.next
                ? "border-primary font-semibold text-primary"
                : s.jobStatus === "skipped"
                  ? "border-ink-200 text-ink-400 line-through"
                  : "border-ink-200 text-ink-600"
          }`}
        >
          {s.passed ? "✓ " : ""}
          {s.name}
        </li>
      ))}
    </ol>
  );
}

/** Take the bundle in at a step, or record it there (every piece good, rework, scrap or held). */
function StepActions({ view, step, onDone }: { view: BundleView; step: BundleStep; onDone: (v: BundleView) => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const { bundle } = view;
  const [receiveKey] = useState(() => crypto.randomUUID());
  const [recordKey] = useState(() => crypto.randomUUID());
  const [good, setGood] = useState(String(bundle.pieces));
  const [rework, setRework] = useState("0");
  const [scrap, setScrap] = useState("0");
  const [hold, setHold] = useState("0");
  const [notes, setNotes] = useState("");
  const [workerIds, setWorkerIds] = useState<string[]>([]);
  const onError = (e: unknown) => showToast("error", problemMessage(e, t("mfg.error")));
  const receive = useMutation({
    mutationFn: () => receiveBundle(bundle.id, step.jobId, receiveKey),
    onSuccess: (v) => {
      invalidateFloor(qc);
      onDone(v);
    },
    onError,
  });
  const counts = { good: whole(good), rework: whole(rework), scrap: whole(scrap), hold: whole(hold) };
  const total = counts.good + counts.rework + counts.scrap + counts.hold;
  const valid = Object.values(counts).every((n) => Number.isInteger(n) && n >= 0) && total === bundle.pieces;
  const record = useMutation({
    mutationFn: () => recordBundle(bundle.id, { jobId: step.jobId, ...counts, workstation: null, notes: notes.trim() || null, workerIds }, recordKey),
    onSuccess: (v) => {
      invalidateFloor(qc);
      onDone(v);
    },
    onError,
  });
  const here = bundle.holderJobId === step.jobId;
  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{t("mfg.scan.atStep", { step: step.name })}</h2>
        {here ? (
          <span className="text-caption text-success">{t("mfg.scan.takenIn")}</span>
        ) : (
          <Button size="sm" variant="ghost" disabled={receive.isPending} onClick={() => receive.mutate()}>
            {t("mfg.scan.takeIn")}
          </Button>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Input label={t("mfg.qty.good")} type="number" min={0} step="1" value={good} onChange={(e) => setGood(e.target.value)} />
        <Input label={t("mfg.qty.rework")} type="number" min={0} step="1" value={rework} onChange={(e) => setRework(e.target.value)} />
        <Input label={t("mfg.qty.scrap")} type="number" min={0} step="1" value={scrap} onChange={(e) => setScrap(e.target.value)} />
        <Input label={t("mfg.qty.hold")} type="number" min={0} step="1" value={hold} onChange={(e) => setHold(e.target.value)} />
      </div>
      <Input label={t("mfg.notes")} value={notes} onChange={(e) => setNotes(e.target.value)} />
      <WorkerPicker value={workerIds} onChange={setWorkerIds} lineId={step.lineId} operationId={step.operationId} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className={`text-caption ${valid ? "text-ink-600" : "text-alert"}`}>
          {t("mfg.scan.accountFor", { total: Number.isNaN(total) ? "—" : formatNumber(total), pieces: formatNumber(bundle.pieces) })}
        </p>
        <Button disabled={!valid || record.isPending} onClick={() => record.mutate()}>{t("mfg.scan.record")}</Button>
      </div>
      {counts.rework + counts.hold > 0 && valid ? <p className="text-caption text-ink-600">{t("mfg.scan.splitHint")}</p> : null}
    </Card>
  );
}

/** A rework or held bundle decided: its pieces to good (it carries on) or to scrap. */
function SettleCard({ view, onDone }: { view: BundleView; onDone: (v: BundleView) => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const { bundle } = view;
  const step = view.steps.find((s) => s.jobId === bundle.originJobId);
  const [good, setGood] = useState(String(bundle.pieces));
  const [scrap, setScrap] = useState("0");
  const [reason, setReason] = useState("");
  const g = whole(good);
  const s = whole(scrap);
  const valid = Number.isInteger(g) && Number.isInteger(s) && g + s === bundle.pieces;
  const settle = useMutation({
    mutationFn: () => settleBundle(bundle.id, { toGood: g, toScrap: s, reason: reason.trim() || null }),
    onSuccess: (v) => {
      invalidateFloor(qc);
      onDone(v);
    },
    onError: (e) => showToast("error", problemMessage(e, t("mfg.error"))),
  });
  return (
    <Card className="space-y-3 p-4">
      <h2 className="font-semibold">{t(bundle.status === "rework" ? "mfg.scan.decideRework" : "mfg.scan.decideHold", { step: step?.name ?? "" })}</h2>
      <div className="grid grid-cols-2 gap-2">
        <Input label={t("mfg.qty.good")} type="number" min={0} step="1" value={good} onChange={(e) => setGood(e.target.value)} />
        <Input label={t("mfg.qty.scrap")} type="number" min={0} step="1" value={scrap} onChange={(e) => setScrap(e.target.value)} />
      </div>
      <Input label={t("mfg.settle.reason")} value={reason} onChange={(e) => setReason(e.target.value)} />
      <div className="flex items-center justify-between gap-2">
        <p className={`text-caption ${valid ? "text-ink-600" : "text-alert"}`}>{t("mfg.scan.decideAll", { pieces: formatNumber(bundle.pieces) })}</p>
        <Button disabled={!valid || settle.isPending} onClick={() => settle.mutate()}>{t("mfg.scan.decide")}</Button>
      </div>
    </Card>
  );
}

function History({ view }: { view: BundleView }) {
  const t = useT();
  if (view.history.length === 0) return null;
  const counts = (e: BundleView["history"][number]) =>
    (["good", "rework", "scrap", "hold"] as const)
      .filter((k) => e[k] > 0)
      .map((k) => `${t(`mfg.qty.${k}`)} ${formatNumber(e[k])}`)
      .join(" · ");
  return (
    <Card className="p-0">
      <h2 className="px-4 pt-4 font-semibold">{t("mfg.bundle.history")}</h2>
      <Table ariaLabel={t("mfg.bundle.history")}>
        <THead>
          <TR>
            <TH>{t("mfg.col.when")}</TH>
            <TH>{t("mfg.step")}</TH>
            <TH>{t("mfg.bundle.event")}</TH>
            <TH>{t("mfg.col.who")}</TH>
          </TR>
        </THead>
        <tbody>
          {view.history.map((e) => {
            const { date, time } = formatDayAndTime(e.createdAt);
            return (
              <TR key={e.id}>
                <TD className="whitespace-nowrap">{date} <span className="text-caption text-ink-500">{time}</span></TD>
                <TD>{e.stepName}</TD>
                <TD>
                  {t(`mfg.bundle.event.${e.kind}`)}
                  {counts(e) ? <span className="text-caption text-ink-600"> · {counts(e)}</span> : null}
                  {e.childCode ? <> → <Link className="font-mono text-primary hover:underline" to={scanLink(e.childCode)}><bdi>{e.childCode}</bdi></Link></> : null}
                  {e.notes ? <div className="text-caption text-ink-500">{e.notes}</div> : null}
                </TD>
                <TD>{e.byName ?? "—"}</TD>
              </TR>
            );
          })}
        </tbody>
      </Table>
    </Card>
  );
}
