import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";

import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  Input,
  Modal,
  PageHeader,
  ProgressBar,
  Select,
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
  DOWNTIME_REASONS,
  addHandover,
  endDowntime,
  getLineBoard,
  listShifts,
  setLineTarget,
  startDowntime,
  type DowntimeReason,
  type LineBoard,
  type LineDay,
} from "../../lib/api/manufacturing";
import { formatDayAndTime, formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { cairoToday } from "./PeoplePage";
import { useCan } from "./shared";

const time = (iso: string) => formatDayAndTime(iso).time;

/** Minutes as "1h 05m" / "45m" (digits stay Latin-safe for both languages via formatNumber). */
function useMinutes() {
  const t = useT();
  return (m: number) => {
    const h = Math.floor(m / 60);
    const rest = m % 60;
    return h > 0 ? t("mfg.lines.hoursMinutes", { h: formatNumber(h), m: formatNumber(rest) }) : t("mfg.lines.minutes", { m: formatNumber(rest) });
  };
}

function invalidate(qc: ReturnType<typeof useQueryClient>) {
  void qc.invalidateQueries({ queryKey: ["mfg-line-board"] });
}

/**
 * The lines' day: target against good pieces, rework and scrap, who worked,
 * stoppages (start and end them here) and the shift handover notes.
 */
export function LineBoardPage() {
  const t = useT();
  const today = cairoToday();
  const [day, setDay] = useState(today);
  const canPlan = useCan("manufacturing:write");
  const canExecute = useCan("manufacturing:execute");
  const [note, setNote] = useState(false);
  const isToday = day === today;
  const q = useQuery({
    queryKey: ["mfg-line-board", day],
    queryFn: () => getLineBoard(day),
    refetchInterval: isToday ? 30_000 : false,
  });
  const minutes = useMinutes();

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("mfg.lines.title")}
        description={t("mfg.lines.description")}
        actions={canExecute ? <Button variant="ghost" onClick={() => setNote(true)}>{t("mfg.lines.addHandover")}</Button> : undefined}
      />
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-44">
          <Input label={t("mfg.lines.day")} type="date" value={day} max={today} onChange={(e) => setDay(e.target.value || today)} />
        </div>
        {q.data?.currentShift ? (
          <Tag tone="info">
            {t("mfg.lines.currentShift", { name: q.data.currentShift.name })} <span dir="ltr">{q.data.currentShift.startsAt}–{q.data.currentShift.endsAt}</span>
          </Tag>
        ) : null}
      </div>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !q.data ? (
        <Skeleton className="h-48" />
      ) : q.data.lines.length === 0 ? (
        <EmptyState
          title={t("mfg.lines.noLines")}
          description={t("mfg.lines.noLinesHint")}
          action={<Link className="text-primary underline" to="/manufacturing/people">{t("mfg.lines.goPeople")}</Link>}
        />
      ) : (
        <>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {q.data.lines.map((l) => (
              <LineCard key={l.line.id} day={q.data.day} row={l} isToday={isToday} canPlan={canPlan} canExecute={canExecute} />
            ))}
          </div>
          <Stoppages board={q.data} minutes={minutes} canExecute={canExecute && isToday} />
          <Handovers board={q.data} />
        </>
      )}
      {note && q.data ? <HandoverModal board={q.data} onClose={() => setNote(false)} /> : null}
    </div>
  );
}

function LineCard({ day, row, isToday, canPlan, canExecute }: { day: string; row: LineDay; isToday: boolean; canPlan: boolean; canExecute: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const minutes = useMinutes();
  const [targetOpen, setTargetOpen] = useState(false);
  const [stopOpen, setStopOpen] = useState(false);
  const end = useMutation({
    mutationFn: (id: string) => endDowntime(id),
    onSuccess: () => invalidate(qc),
    onError: (e) => showToast("error", problemMessage(e, t("mfg.error"))),
  });
  const pct = row.target ? Math.round((row.good / row.target) * 100) : 0;
  const stopped = row.openDowntime;
  return (
    <Card className={`space-y-3 p-4 ${stopped ? "border-alert" : ""}`}>
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold">{row.line.name}</h2>
          <div className="text-caption text-ink-600">
            <span className="font-mono">{row.line.code}</span> · {t(`mfg.dept.${row.line.department}`)}
          </div>
        </div>
        {stopped ? <Tag tone="alert">{t("mfg.lines.stopped")}</Tag> : row.runs > 0 ? <Tag tone="success">{t("mfg.lines.working")}</Tag> : null}
      </div>

      <div>
        <div className="flex items-baseline justify-between">
          <span className="text-h3 font-semibold">{formatNumber(row.good)}</span>
          <span className="text-body-sm text-ink-600">
            {row.target ? t("mfg.lines.ofTarget", { target: formatNumber(row.target), pct: formatNumber(pct) }) : t("mfg.lines.noTarget")}
          </span>
        </div>
        {row.target ? <ProgressBar value={pct} label={t("mfg.lines.progress")} className="mt-1" /> : null}
        {canPlan ? (
          <Button size="sm" variant="text" onClick={() => setTargetOpen(true)}>{row.target ? t("mfg.lines.changeTarget") : t("mfg.lines.setTarget")}</Button>
        ) : null}
      </div>

      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-body-sm">
        <dt className="text-ink-600">{t("mfg.qty.rework")}</dt><dd>{formatNumber(row.rework)}</dd>
        <dt className="text-ink-600">{t("mfg.qty.scrap")}</dt><dd>{formatNumber(row.scrap)}</dd>
        <dt className="text-ink-600">{t("mfg.lines.runs")}</dt><dd>{formatNumber(row.runs)}</dd>
        <dt className="text-ink-600">{t("mfg.lines.people")}</dt>
        <dd>{t("mfg.lines.peopleOf", { worked: formatNumber(row.activeWorkers), on: formatNumber(row.line.workerCount) })}</dd>
        <dt className="text-ink-600">{t("mfg.lines.downtime")}</dt>
        <dd className={row.downtimeMinutes > 0 ? "text-alert" : ""}>{minutes(row.downtimeMinutes)}</dd>
      </dl>

      {stopped ? (
        <div className="rounded-sm bg-alert-light/30 p-3 text-body-sm">
          <div className="font-semibold">{t(`mfg.downtime.${stopped.reason}`)}</div>
          <div className="text-ink-700">
            {t("mfg.lines.since", { time: time(stopped.startedAt) })}
            {stopped.notes ? ` · ${stopped.notes}` : ""}
          </div>
          {canExecute ? (
            <Button size="sm" className="mt-2" disabled={end.isPending} onClick={() => end.mutate(stopped.id)}>{t("mfg.lines.restart")}</Button>
          ) : null}
        </div>
      ) : canExecute && isToday ? (
        <Button size="sm" variant="ghost" onClick={() => setStopOpen(true)}>{t("mfg.lines.reportStop")}</Button>
      ) : null}

      {targetOpen ? <TargetModal day={day} row={row} onClose={() => setTargetOpen(false)} /> : null}
      {stopOpen ? <StopModal row={row} onClose={() => setStopOpen(false)} /> : null}
    </Card>
  );
}

function Stoppages({ board, minutes, canExecute }: { board: LineBoard; minutes: (m: number) => string; canExecute: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const end = useMutation({
    mutationFn: (id: string) => endDowntime(id),
    onSuccess: () => invalidate(qc),
    onError: (e) => showToast("error", problemMessage(e, t("mfg.error"))),
  });
  const total = board.downtime.reduce((a, d) => a + d.minutes, 0);
  return (
    <Card className="p-0">
      <div className="flex items-baseline justify-between p-4">
        <h2 className="font-semibold">{t("mfg.lines.stoppages")}</h2>
        <span className="text-body-sm text-ink-600">{t("mfg.lines.totalDown", { time: minutes(total) })}</span>
      </div>
      {board.downtime.length === 0 ? (
        <p className="px-4 pb-4 text-body-sm text-ink-600">{t("mfg.lines.noStoppages")}</p>
      ) : (
        <Table ariaLabel={t("mfg.lines.stoppages")}>
          <THead>
            <TR>
              <TH>{t("mfg.people.line")}</TH>
              <TH>{t("mfg.lines.reason")}</TH>
              <TH>{t("mfg.lines.from")}</TH>
              <TH>{t("mfg.lines.to")}</TH>
              <TH>{t("mfg.lines.downtime")}</TH>
              <TH>{t("mfg.col.who")}</TH>
            </TR>
          </THead>
          <tbody>
            {board.downtime.map((d) => (
              <TR key={d.id}>
                <TD>{d.lineName ?? "—"}</TD>
                <TD>
                  {t(`mfg.downtime.${d.reason}`)}
                  {d.notes ? <div className="text-caption text-ink-600">{d.notes}</div> : null}
                </TD>
                <TD className="whitespace-nowrap">{time(d.startedAt)}</TD>
                <TD className="whitespace-nowrap">
                  {d.endedAt ? (
                    time(d.endedAt)
                  ) : canExecute ? (
                    <Button size="sm" variant="text" disabled={end.isPending} onClick={() => end.mutate(d.id)}>{t("mfg.lines.restart")}</Button>
                  ) : (
                    <Tag tone="alert">{t("mfg.lines.stillDown")}</Tag>
                  )}
                </TD>
                <TD>{minutes(d.minutes)}</TD>
                <TD>{d.createdByName ?? "—"}</TD>
              </TR>
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

function Handovers({ board }: { board: LineBoard }) {
  const t = useT();
  return (
    <Card className="space-y-3 p-4">
      <h2 className="font-semibold">{t("mfg.lines.handovers")}</h2>
      {board.handovers.length === 0 ? (
        <p className="text-body-sm text-ink-600">{t("mfg.lines.noHandovers")}</p>
      ) : (
        <ul className="space-y-3">
          {board.handovers.map((h) => (
            <li key={h.id} className="rounded-sm border border-ink-200 p-3">
              <div className="text-caption text-ink-600">
                {time(h.createdAt)} · {h.createdByName ?? "—"}
                {h.shiftName ? ` · ${h.shiftName}` : ""}
                {h.lineName ? ` · ${h.lineName}` : ""}
              </div>
              <p className="whitespace-pre-line text-body-sm">{h.notes}</p>
              {h.openIssues ? (
                <p className="mt-1 whitespace-pre-line text-body-sm text-warning-dark">
                  <span className="font-semibold">{t("mfg.lines.openIssues")}: </span>
                  {h.openIssues}
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function TargetModal({ day, row, onClose }: { day: string; row: LineDay; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [pieces, setPieces] = useState(row.target ? String(row.target) : "");
  const n = Number(pieces);
  const valid = Number.isInteger(n) && n > 0;
  const save = useMutation({
    mutationFn: () => setLineTarget(row.line.id, day, n),
    onSuccess: () => {
      invalidate(qc);
      onClose();
    },
    onError: (e) => showToast("error", problemMessage(e, t("mfg.error"))),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={t("mfg.lines.targetFor", { line: row.line.name })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("mfg.cancel")}</Button>
          <Button disabled={!valid || save.isPending} onClick={() => save.mutate()}>{t("mfg.save")}</Button>
        </>
      }
    >
      <Input label={t("mfg.lines.targetPieces")} hint={t("mfg.lines.targetHint", { day })} type="number" min={1} step="1" value={pieces} onChange={(e) => setPieces(e.target.value)} />
    </Modal>
  );
}

function StopModal({ row, onClose }: { row: LineDay; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [reason, setReason] = useState<DowntimeReason>("machine");
  const [notes, setNotes] = useState("");
  const save = useMutation({
    mutationFn: () => startDowntime({ lineId: row.line.id, reason, notes: notes.trim() || null }),
    onSuccess: () => {
      invalidate(qc);
      onClose();
    },
    onError: (e) => showToast("error", problemMessage(e, t("mfg.error"))),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={t("mfg.lines.stopTitle", { line: row.line.name })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("mfg.cancel")}</Button>
          <Button disabled={save.isPending} onClick={() => save.mutate()}>{t("mfg.lines.reportStop")}</Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-body-sm text-ink-700">{t("mfg.lines.stopHint")}</p>
        <Select
          label={t("mfg.lines.reason")}
          value={reason}
          onChange={(e) => setReason(e.target.value as DowntimeReason)}
          options={DOWNTIME_REASONS.map((r) => ({ value: r, label: t(`mfg.downtime.${r}`) }))}
        />
        <Input label={t("mfg.notes")} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
    </Modal>
  );
}

function HandoverModal({ board, onClose }: { board: LineBoard; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const shifts = useQuery({ queryKey: ["mfg-shifts"], queryFn: listShifts });
  const [shiftId, setShiftId] = useState(board.currentShift?.id ?? "");
  const [lineId, setLineId] = useState("");
  const [notes, setNotes] = useState("");
  const [issues, setIssues] = useState("");
  const save = useMutation({
    mutationFn: () =>
      addHandover({ day: board.day, shiftId: shiftId || null, lineId: lineId || null, notes: notes.trim(), openIssues: issues.trim() || null }),
    onSuccess: () => {
      invalidate(qc);
      onClose();
    },
    onError: (e) => showToast("error", problemMessage(e, t("mfg.error"))),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={t("mfg.lines.addHandover")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("mfg.cancel")}</Button>
          <Button disabled={!notes.trim() || save.isPending} onClick={() => save.mutate()}>{t("mfg.save")}</Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <Select
            label={t("mfg.lines.shift")}
            value={shiftId}
            onChange={(e) => setShiftId(e.target.value)}
            options={[{ value: "", label: "—" }, ...(shifts.data?.items ?? []).filter((s) => s.active).map((s) => ({ value: s.id, label: s.name }))]}
          />
          <Select
            label={t("mfg.people.line")}
            value={lineId}
            onChange={(e) => setLineId(e.target.value)}
            options={[{ value: "", label: t("mfg.lines.allLines") }, ...board.lines.map((l) => ({ value: l.line.id, label: l.line.name }))]}
          />
        </div>
        <label className="flex flex-col gap-1">
          <span className="text-body-sm font-semibold text-ink-800">{t("mfg.lines.handoverNotes")}</span>
          <textarea
            className="min-h-[6rem] rounded-sm border border-ink-300 bg-surface px-3 py-2 text-body1 text-ink-900 focus:border-primary"
            value={notes}
            maxLength={4000}
            onChange={(e) => setNotes(e.target.value)}
          />
        </label>
        <Input label={t("mfg.lines.openIssues")} hint={t("mfg.lines.openIssuesHint")} value={issues} onChange={(e) => setIssues(e.target.value)} />
      </div>
    </Modal>
  );
}
