import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  Button,
  Card,
  Checkbox,
  EmptyState,
  ErrorState,
  Input,
  Modal,
  PageHeader,
  Select,
  Skeleton,
  Table,
  Tabs,
  TD,
  TH,
  THead,
  TR,
  Tag,
  useToast,
} from "../../components/ui";
import { problemMessage } from "../../lib/api/problem-message";
import {
  DEPARTMENTS,
  SKILL_LEVELS,
  getWorkerOutput,
  listLines,
  listOperations,
  listShifts,
  listWorkers,
  saveLine,
  saveShift,
  saveWorker,
  setWorkerSkills,
  type Department,
  type Line,
  type Operation,
  type Shift,
  type SkillLevel,
  type Worker,
} from "../../lib/api/manufacturing";
import { formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { useCan } from "./shared";

type TabId = "workers" | "lines" | "shifts" | "output";

/** Today's date in Cairo as YYYY-MM-DD. */
export function cairoToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(new Date());
}

function daysBefore(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

/** Floor people: workers and their skills, production lines, shifts, and output per worker. */
export function PeoplePage() {
  const t = useT();
  const canEdit = useCan("manufacturing:write");
  const [tab, setTab] = useState<TabId>("workers");
  const [editing, setEditing] = useState<{ tab: TabId; row: unknown } | null>(null);
  const [skillsFor, setSkillsFor] = useState<Worker | null>(null);
  const workers = useQuery({ queryKey: ["mfg-workers"], queryFn: listWorkers });
  const lines = useQuery({ queryKey: ["mfg-lines"], queryFn: listLines });
  const shifts = useQuery({ queryKey: ["mfg-shifts"], queryFn: listShifts, enabled: tab === "shifts" });
  const operations = useQuery({ queryKey: ["mfg-operations"], queryFn: listOperations });
  const opName = (id: string) => operations.data?.operations.find((o) => o.id === id)?.name ?? "…";
  const inactive = (on: boolean) => (on ? null : <Tag tone="neutral">{t("mfg.inactive")}</Tag>);
  const editButton = (row: unknown) =>
    canEdit ? <Button size="sm" variant="text" onClick={() => setEditing({ tab, row })}>{t("mfg.edit")}</Button> : null;

  const body = (): ReactNode => {
    if (tab === "output") return <OutputTable />;
    const q = tab === "workers" ? workers : tab === "lines" ? lines : shifts;
    if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
    if (q.isLoading || !q.data) return <Skeleton className="h-40" />;
    if (tab === "workers") {
      const rows = workers.data!.items;
      if (rows.length === 0) return <EmptyState title={t("mfg.people.noWorkers")} description={t("mfg.people.workersHint")} />;
      return (
        <Table ariaLabel={t("mfg.people.workers")}>
          <THead>
            <TR>
              <TH>{t("mfg.people.badge")}</TH>
              <TH>{t("mfg.name")}</TH>
              <TH>{t("mfg.people.line")}</TH>
              <TH>{t("mfg.people.skills")}</TH>
              <TH />
            </TR>
          </THead>
          <tbody>
            {rows.map((w) => (
              <TR key={w.id}>
                <TD className="font-mono">{w.code}</TD>
                <TD>
                  {w.name} {inactive(w.active)}
                  {w.department ? <div className="text-caption text-ink-600">{t(`mfg.dept.${w.department}`)}</div> : null}
                </TD>
                <TD>{w.lineName ?? "—"}</TD>
                <TD>
                  {w.skills.length === 0 ? (
                    <span className="text-caption text-ink-500">{t("mfg.people.noSkills")}</span>
                  ) : (
                    <div className="flex flex-wrap gap-1">
                      {w.skills.map((s) => (
                        <Tag key={s.operationId} tone={s.level === "learning" ? "neutral" : "info"}>
                          {opName(s.operationId)} · {t(`mfg.skill.${s.level}`)}
                        </Tag>
                      ))}
                    </div>
                  )}
                </TD>
                <TD className="whitespace-nowrap">
                  {editButton(w)}
                  {canEdit ? <Button size="sm" variant="text" onClick={() => setSkillsFor(w)}>{t("mfg.people.editSkills")}</Button> : null}
                </TD>
              </TR>
            ))}
          </tbody>
        </Table>
      );
    }
    if (tab === "lines") {
      const rows = lines.data!.items;
      if (rows.length === 0) return <EmptyState title={t("mfg.people.noLines")} description={t("mfg.people.linesHint")} />;
      return (
        <Table ariaLabel={t("mfg.people.lines")}>
          <THead>
            <TR>
              <TH>{t("mfg.code")}</TH>
              <TH>{t("mfg.name")}</TH>
              <TH>{t("mfg.department")}</TH>
              <TH>{t("mfg.people.workers")}</TH>
              <TH />
            </TR>
          </THead>
          <tbody>
            {rows.map((l) => (
              <TR key={l.id}>
                <TD className="font-mono">{l.code}</TD>
                <TD>{l.name} {inactive(l.active)}</TD>
                <TD>{t(`mfg.dept.${l.department}`)}</TD>
                <TD>{formatNumber(l.workerCount)}</TD>
                <TD>{editButton(l)}</TD>
              </TR>
            ))}
          </tbody>
        </Table>
      );
    }
    const rows = shifts.data!.items;
    if (rows.length === 0) return <EmptyState title={t("mfg.people.noShifts")} description={t("mfg.people.shiftsHint")} />;
    return (
      <Table ariaLabel={t("mfg.people.shifts")}>
        <THead>
          <TR>
            <TH>{t("mfg.code")}</TH>
            <TH>{t("mfg.name")}</TH>
            <TH>{t("mfg.people.hours")}</TH>
            <TH />
          </TR>
        </THead>
        <tbody>
          {rows.map((s) => (
            <TR key={s.id}>
              <TD className="font-mono">{s.code}</TD>
              <TD>{s.name} {inactive(s.active)}</TD>
              <TD>
                <span dir="ltr">{s.startsAt} – {s.endsAt}</span>
                {s.endsAt < s.startsAt ? <span className="text-caption text-ink-600"> · {t("mfg.people.overnight")}</span> : null}
              </TD>
              <TD>{editButton(s)}</TD>
            </TR>
          ))}
        </tbody>
      </Table>
    );
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("mfg.people.title")}
        description={t("mfg.people.description")}
        actions={canEdit && tab !== "output" ? <Button onClick={() => setEditing({ tab, row: null })}>{t(`mfg.people.add.${tab}`)}</Button> : undefined}
      />
      <Tabs
        value={tab}
        onChange={(v) => setTab(v as TabId)}
        items={[
          { id: "workers", label: t("mfg.people.workers") },
          { id: "lines", label: t("mfg.people.lines") },
          { id: "shifts", label: t("mfg.people.shifts") },
          { id: "output", label: t("mfg.people.output") },
        ]}
      />
      <Card className="p-0">{body()}</Card>
      {editing?.tab === "workers" ? (
        <WorkerModal row={editing.row as Worker | null} lines={lines.data?.items ?? []} onClose={() => setEditing(null)} />
      ) : null}
      {editing?.tab === "lines" ? <LineModal row={editing.row as Line | null} onClose={() => setEditing(null)} /> : null}
      {editing?.tab === "shifts" ? <ShiftModal row={editing.row as Shift | null} onClose={() => setEditing(null)} /> : null}
      {skillsFor ? (
        <SkillsModal worker={skillsFor} operations={operations.data?.operations ?? []} onClose={() => setSkillsFor(null)} />
      ) : null}
    </div>
  );
}

function OutputTable() {
  const t = useT();
  const today = cairoToday();
  const [from, setFrom] = useState(daysBefore(today, 6));
  const [to, setTo] = useState(today);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && from <= to;
  const q = useQuery({ queryKey: ["mfg-worker-output", from, to], queryFn: () => getWorkerOutput(from, to), enabled: valid });
  return (
    <div>
      <div className="flex flex-wrap items-end gap-3 p-4">
        <div className="w-44"><Input label={t("mfg.people.from")} type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></div>
        <div className="w-44"><Input label={t("mfg.people.to")} type="date" value={to} min={from} max={today} onChange={(e) => setTo(e.target.value)} /></div>
        <p className="text-caption text-ink-600">{t("mfg.people.outputHint")}</p>
      </div>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !q.data ? (
        <Skeleton className="h-32" />
      ) : q.data.items.length === 0 ? (
        <EmptyState title={t("mfg.people.noOutput")} description={t("mfg.people.noOutputHint")} />
      ) : (
        <Table ariaLabel={t("mfg.people.output")}>
          <THead>
            <TR>
              <TH>{t("mfg.people.badge")}</TH>
              <TH>{t("mfg.name")}</TH>
              <TH>{t("mfg.people.line")}</TH>
              <TH>{t("mfg.people.runs")}</TH>
              <TH>{t("mfg.people.goodShare")}</TH>
              <TH>{t("mfg.people.alone")}</TH>
            </TR>
          </THead>
          <tbody>
            {q.data.items.map((w) => (
              <TR key={w.workerId}>
                <TD className="font-mono">{w.code}</TD>
                <TD>{w.name}</TD>
                <TD>{w.lineName ?? "—"}</TD>
                <TD>{formatNumber(w.runs)}</TD>
                <TD className="font-semibold">{formatNumber(w.good)}</TD>
                <TD>{formatNumber(w.alone)}</TD>
              </TR>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}

function useSave<T>(keys: string[], fn: () => Promise<T>, onClose: () => void) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      for (const key of keys) void qc.invalidateQueries({ queryKey: [key] });
      onClose();
    },
    onError: (e) => showToast("error", problemMessage(e, t("mfg.error"))),
  });
}

function Footer({ onClose, onSave, disabled }: { onClose: () => void; onSave: () => void; disabled: boolean }) {
  const t = useT();
  return (
    <>
      <Button variant="ghost" onClick={onClose}>{t("mfg.cancel")}</Button>
      <Button disabled={disabled} onClick={onSave}>{t("mfg.save")}</Button>
    </>
  );
}

function WorkerModal({ row, lines, onClose }: { row: Worker | null; lines: Line[]; onClose: () => void }) {
  const t = useT();
  const [code, setCode] = useState(row?.code ?? "");
  const [name, setName] = useState(row?.name ?? "");
  const [department, setDepartment] = useState<string>(row?.department ?? "");
  const [lineId, setLineId] = useState(row?.lineId ?? "");
  const [isActive, setActive] = useState(row?.active ?? true);
  const save = useSave(
    ["mfg-workers", "mfg-lines"],
    () =>
      saveWorker(
        {
          code: code.trim(),
          name: name.trim(),
          department: (department || null) as Department | null,
          lineId: lineId || null,
          userId: row?.userId ?? null,
          active: isActive,
        },
        row?.id,
      ),
    onClose,
  );
  return (
    <Modal
      open
      onClose={onClose}
      title={row ? t("mfg.people.editWorker") : t("mfg.people.add.workers")}
      footer={<Footer onClose={onClose} onSave={() => save.mutate()} disabled={!code.trim() || !name.trim() || save.isPending} />}
    >
      <div className="grid grid-cols-2 gap-3">
        <Input label={t("mfg.people.badge")} hint={t("mfg.people.badgeHint")} placeholder="W-014" value={code} onChange={(e) => setCode(e.target.value)} />
        <Input label={t("mfg.name")} value={name} onChange={(e) => setName(e.target.value)} />
        <Select
          label={t("mfg.department")}
          value={department}
          onChange={(e) => setDepartment(e.target.value)}
          options={[{ value: "", label: "—" }, ...DEPARTMENTS.map((d) => ({ value: d, label: t(`mfg.dept.${d}`) }))]}
        />
        <Select
          label={t("mfg.people.line")}
          value={lineId}
          onChange={(e) => setLineId(e.target.value)}
          options={[{ value: "", label: t("mfg.people.noLine") }, ...lines.filter((l) => l.active || l.id === lineId).map((l) => ({ value: l.id, label: `${l.code} · ${l.name}` }))]}
        />
        <Checkbox label={t("mfg.active")} checked={isActive} onChange={(checked) => setActive(checked)} />
      </div>
    </Modal>
  );
}

function LineModal({ row, onClose }: { row: Line | null; onClose: () => void }) {
  const t = useT();
  const [code, setCode] = useState(row?.code ?? "");
  const [name, setName] = useState(row?.name ?? "");
  const [department, setDepartment] = useState<Department>(row?.department ?? "sewing");
  const [isActive, setActive] = useState(row?.active ?? true);
  const save = useSave(
    ["mfg-lines"],
    () => saveLine({ code: code.trim(), name: name.trim(), department, workCenterId: row?.workCenterId ?? null, active: isActive }, row?.id),
    onClose,
  );
  return (
    <Modal
      open
      onClose={onClose}
      title={row ? t("mfg.people.editLine") : t("mfg.people.add.lines")}
      footer={<Footer onClose={onClose} onSave={() => save.mutate()} disabled={!code.trim() || !name.trim() || save.isPending} />}
    >
      <div className="grid grid-cols-2 gap-3">
        <Input label={t("mfg.code")} placeholder="SEW-1" value={code} onChange={(e) => setCode(e.target.value)} />
        <Input label={t("mfg.name")} value={name} onChange={(e) => setName(e.target.value)} />
        <Select
          label={t("mfg.department")}
          value={department}
          onChange={(e) => setDepartment(e.target.value as Department)}
          options={DEPARTMENTS.map((d) => ({ value: d, label: t(`mfg.dept.${d}`) }))}
        />
        <Checkbox label={t("mfg.active")} checked={isActive} onChange={(checked) => setActive(checked)} />
      </div>
    </Modal>
  );
}

function ShiftModal({ row, onClose }: { row: Shift | null; onClose: () => void }) {
  const t = useT();
  const [code, setCode] = useState(row?.code ?? "");
  const [name, setName] = useState(row?.name ?? "");
  const [startsAt, setStartsAt] = useState(row?.startsAt ?? "08:00");
  const [endsAt, setEndsAt] = useState(row?.endsAt ?? "16:00");
  const [isActive, setActive] = useState(row?.active ?? true);
  const save = useSave(
    ["mfg-shifts"],
    () => saveShift({ code: code.trim(), name: name.trim(), startsAt, endsAt, active: isActive }, row?.id),
    onClose,
  );
  const same = startsAt === endsAt;
  return (
    <Modal
      open
      onClose={onClose}
      title={row ? t("mfg.people.editShift") : t("mfg.people.add.shifts")}
      footer={<Footer onClose={onClose} onSave={() => save.mutate()} disabled={!code.trim() || !name.trim() || same || save.isPending} />}
    >
      <div className="grid grid-cols-2 gap-3">
        <Input label={t("mfg.code")} placeholder="A" value={code} onChange={(e) => setCode(e.target.value)} />
        <Input label={t("mfg.name")} value={name} onChange={(e) => setName(e.target.value)} />
        <Input label={t("mfg.people.starts")} type="time" value={startsAt} onChange={(e) => setStartsAt(e.target.value)} />
        <Input
          label={t("mfg.people.ends")}
          type="time"
          value={endsAt}
          error={same ? t("mfg.people.sameTime") : null}
          hint={!same && endsAt < startsAt ? t("mfg.people.overnight") : undefined}
          onChange={(e) => setEndsAt(e.target.value)}
        />
        <Checkbox label={t("mfg.active")} checked={isActive} onChange={(checked) => setActive(checked)} />
      </div>
    </Modal>
  );
}

/** One level per operation the worker can do; "none" removes it. */
function SkillsModal({ worker, operations, onClose }: { worker: Worker; operations: Operation[]; onClose: () => void }) {
  const t = useT();
  const [levels, setLevels] = useState<Record<string, SkillLevel | "">>(
    Object.fromEntries(worker.skills.map((s) => [s.operationId, s.level])),
  );
  const save = useSave(
    ["mfg-workers"],
    () =>
      setWorkerSkills(
        worker.id,
        Object.entries(levels)
          .filter((e): e is [string, SkillLevel] => e[1] !== "")
          .map(([operationId, level]) => ({ operationId, level })),
      ),
    onClose,
  );
  const shown = operations.filter((o) => o.active || levels[o.id]);
  return (
    <Modal
      open
      onClose={onClose}
      title={t("mfg.people.skillsOf", { name: worker.name })}
      footer={<Footer onClose={onClose} onSave={() => save.mutate()} disabled={save.isPending} />}
    >
      {shown.length === 0 ? (
        <p className="text-body-sm text-ink-600">{t("mfg.people.noOperations")}</p>
      ) : (
        <div className="space-y-2">
          <p className="text-caption text-ink-600">{t("mfg.people.skillsHint")}</p>
          {shown.map((o) => (
            <div key={o.id} className="grid grid-cols-[1fr_11rem] items-center gap-3">
              <div>
                <div className="font-semibold">{o.name}</div>
                <div className="text-caption text-ink-600">{t(`mfg.dept.${o.department}`)}</div>
              </div>
              <Select
                label={o.name}
                hideLabel
                value={levels[o.id] ?? ""}
                onChange={(e) => setLevels({ ...levels, [o.id]: e.target.value as SkillLevel | "" })}
                options={[{ value: "", label: t("mfg.skill.none") }, ...SKILL_LEVELS.map((l) => ({ value: l, label: t(`mfg.skill.${l}`) }))]}
              />
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
