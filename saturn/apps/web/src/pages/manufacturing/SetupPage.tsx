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
  MATERIAL_CATEGORIES,
  UNITS,
  listMaterials,
  listOperations,
  listWorkCenters,
  saveMaterial,
  saveOperation,
  saveWorkCenter,
  type Department,
  type ExecutionType,
  type Material,
  type MaterialCategory,
  type Operation,
  type Unit,
  type WorkCenter,
} from "../../lib/api/manufacturing";
import { formatMoney, formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { useCan } from "./shared";

type TabId = "workCenters" | "operations" | "materials";

/** Pounds text → piastres (minor units), or NaN. */
function toMinor(text: string): number {
  const v = Number(text);
  return Number.isFinite(v) && v >= 0 ? Math.round(v * 100) : NaN;
}

/** Factory setup: work centers, the operations the factory performs, and materials. */
export function SetupPage() {
  const t = useT();
  const canEdit = useCan("manufacturing:write");
  const [tab, setTab] = useState<TabId>("workCenters");
  const [editing, setEditing] = useState<{ tab: TabId; row: unknown } | null>(null);
  const centers = useQuery({ queryKey: ["mfg-work-centers"], queryFn: listWorkCenters });
  const operations = useQuery({ queryKey: ["mfg-operations"], queryFn: listOperations, enabled: tab === "operations" });
  const materials = useQuery({ queryKey: ["mfg-materials"], queryFn: listMaterials, enabled: tab === "materials" });
  const centerCode = (id: string | null) => centers.data?.workCenters.find((c) => c.id === id)?.code ?? "—";
  const active = (on: boolean) => (on ? null : <Tag tone="neutral">{t("mfg.inactive")}</Tag>);

  const body = (): ReactNode => {
    const q = tab === "workCenters" ? centers : tab === "operations" ? operations : materials;
    if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
    if (q.isLoading || !q.data) return <Skeleton className="h-40" />;
    if (tab === "workCenters") {
      const rows = centers.data!.workCenters;
      if (rows.length === 0) return <EmptyState title={t("mfg.setup.noWorkCenters")} description={t("mfg.setup.workCentersHint")} />;
      return (
        <Table ariaLabel={t("mfg.setup.workCenters")}>
          <THead>
            <TR>
              <TH>{t("mfg.code")}</TH>
              <TH>{t("mfg.name")}</TH>
              <TH>{t("mfg.department")}</TH>
              <TH>{t("mfg.setup.capacity")}</TH>
              <TH>{t("mfg.setup.hourlyRate")}</TH>
              <TH />
            </TR>
          </THead>
          <tbody>
            {rows.map((w) => (
              <TR key={w.id}>
                <TD className="font-mono">{w.code}</TD>
                <TD>{w.name} {active(w.active)}</TD>
                <TD>{t(`mfg.dept.${w.department}`)}</TD>
                <TD>{t("mfg.setup.minutesPerDay", { minutes: formatNumber(w.capacityMinutesPerDay) })}</TD>
                <TD>{formatMoney(w.hourlyRateMinor)}</TD>
                <TD>{canEdit ? <Button size="sm" variant="text" onClick={() => setEditing({ tab, row: w })}>{t("mfg.edit")}</Button> : null}</TD>
              </TR>
            ))}
          </tbody>
        </Table>
      );
    }
    if (tab === "operations") {
      const rows = operations.data!.operations;
      if (rows.length === 0) return <EmptyState title={t("mfg.setup.noOperations")} description={t("mfg.setup.operationsHint")} />;
      return (
        <Table ariaLabel={t("mfg.setup.operations")}>
          <THead>
            <TR>
              <TH>{t("mfg.code")}</TH>
              <TH>{t("mfg.name")}</TH>
              <TH>{t("mfg.department")}</TH>
              <TH>{t("mfg.setup.workCenter")}</TH>
              <TH>{t("mfg.setup.standardMinutes")}</TH>
              <TH>{t("mfg.setup.execution")}</TH>
              <TH />
            </TR>
          </THead>
          <tbody>
            {rows.map((o) => (
              <TR key={o.id}>
                <TD className="font-mono">{o.code}</TD>
                <TD>
                  {o.name} {o.qcRequired ? <Tag tone="info">{t("mfg.qcGate")}</Tag> : null} {active(o.active)}
                </TD>
                <TD>{t(`mfg.dept.${o.department}`)}</TD>
                <TD className="font-mono">{centerCode(o.defaultWorkCenterId)}</TD>
                <TD>{formatNumber(o.standardMinutes)}</TD>
                <TD>{t(`mfg.exec.${o.executionType}`)}</TD>
                <TD>{canEdit ? <Button size="sm" variant="text" onClick={() => setEditing({ tab, row: o })}>{t("mfg.edit")}</Button> : null}</TD>
              </TR>
            ))}
          </tbody>
        </Table>
      );
    }
    const rows = materials.data!.materials;
    if (rows.length === 0) return <EmptyState title={t("mfg.setup.noMaterials")} description={t("mfg.setup.materialsHint")} />;
    return (
      <Table ariaLabel={t("mfg.setup.materials")}>
        <THead>
          <TR>
            <TH>{t("mfg.code")}</TH>
            <TH>{t("mfg.name")}</TH>
            <TH>{t("mfg.setup.category")}</TH>
            <TH>{t("mfg.setup.unit")}</TH>
            <TH>{t("mfg.setup.standardCost")}</TH>
            <TH>{t("mfg.store.onHand")}</TH>
            <TH />
          </TR>
        </THead>
        <tbody>
          {rows.map((m) => (
            <TR key={m.id}>
              <TD className="font-mono">
                {m.code}
                {m.sku ? <div className="text-caption text-ink-500">{m.sku}</div> : null}
              </TD>
              <TD>
                {m.name} {active(m.active)}
                {m.tracksRolls ? <div className="text-caption text-ink-500">{t("mfg.store.keptAsRolls")}</div> : null}
              </TD>
              <TD>{t(`mfg.category.${m.category}`)}</TD>
              <TD>{t(`mfg.unit.${m.unit}`)}</TD>
              <TD>{formatMoney(m.standardCostMinor)}</TD>
              <TD>{formatNumber(m.onHand)}</TD>
              <TD>{canEdit ? <Button size="sm" variant="text" onClick={() => setEditing({ tab, row: m })}>{t("mfg.edit")}</Button> : null}</TD>
            </TR>
          ))}
        </tbody>
      </Table>
    );
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("mfg.setup.title")}
        description={t("mfg.setup.description")}
        actions={canEdit ? <Button onClick={() => setEditing({ tab, row: null })}>{t(`mfg.setup.add.${tab}`)}</Button> : undefined}
      />
      <Tabs
        value={tab}
        onChange={(v) => setTab(v as TabId)}
        items={[
          { id: "workCenters", label: t("mfg.setup.workCenters") },
          { id: "operations", label: t("mfg.setup.operations") },
          { id: "materials", label: t("mfg.setup.materials") },
        ]}
      />
      <Card className="p-0">{body()}</Card>
      {editing?.tab === "workCenters" ? (
        <WorkCenterModal row={editing.row as WorkCenter | null} onClose={() => setEditing(null)} />
      ) : null}
      {editing?.tab === "operations" ? (
        <OperationModal row={editing.row as Operation | null} centers={centers.data?.workCenters ?? []} onClose={() => setEditing(null)} />
      ) : null}
      {editing?.tab === "materials" ? (
        <MaterialModal row={editing.row as Material | null} onClose={() => setEditing(null)} />
      ) : null}
    </div>
  );
}

function useSave<T>(key: string, fn: () => Promise<T>, onClose: () => void) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [key] });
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

const deptOptions = (t: (k: string) => string) => DEPARTMENTS.map((d) => ({ value: d, label: t(`mfg.dept.${d}`) }));

function WorkCenterModal({ row, onClose }: { row: WorkCenter | null; onClose: () => void }) {
  const t = useT();
  const [code, setCode] = useState(row?.code ?? "");
  const [name, setName] = useState(row?.name ?? "");
  const [department, setDepartment] = useState<Department>(row?.department ?? "sewing");
  const [capacity, setCapacity] = useState(String(row?.capacityMinutesPerDay ?? 480));
  const [rate, setRate] = useState(row ? String(row.hourlyRateMinor / 100) : "0");
  const [isActive, setActive] = useState(row?.active ?? true);
  const minutes = Number(capacity);
  const minor = toMinor(rate);
  const save = useSave(
    "mfg-work-centers",
    () =>
      saveWorkCenter(
        { code: code.trim(), name: name.trim(), department, capacityMinutesPerDay: minutes, hourlyRateMinor: minor, active: isActive },
        row?.id,
      ),
    onClose,
  );
  const invalid = !code.trim() || !name.trim() || !Number.isInteger(minutes) || minutes < 0 || Number.isNaN(minor);
  return (
    <Modal open onClose={onClose} title={row ? t("mfg.setup.editWorkCenter") : t("mfg.setup.add.workCenters")} footer={<Footer onClose={onClose} onSave={() => save.mutate()} disabled={invalid || save.isPending} />}>
      <div className="grid grid-cols-2 gap-3">
        <Input label={t("mfg.code")} placeholder="SEW-L1" value={code} onChange={(e) => setCode(e.target.value)} />
        <Input label={t("mfg.name")} value={name} onChange={(e) => setName(e.target.value)} />
        <Select label={t("mfg.department")} value={department} onChange={(e) => setDepartment(e.target.value as Department)} options={deptOptions(t)} />
        <Input label={t("mfg.setup.capacity")} hint={t("mfg.setup.capacityHint")} type="number" min={0} value={capacity} onChange={(e) => setCapacity(e.target.value)} />
        <Input label={t("mfg.setup.hourlyRate")} hint={t("mfg.setup.moneyHint")} type="number" min={0} step="0.01" value={rate} onChange={(e) => setRate(e.target.value)} />
        <Checkbox label={t("mfg.active")} checked={isActive} onChange={(checked) => setActive(checked)} />
      </div>
    </Modal>
  );
}

function OperationModal({ row, centers, onClose }: { row: Operation | null; centers: WorkCenter[]; onClose: () => void }) {
  const t = useT();
  const [code, setCode] = useState(row?.code ?? "");
  const [name, setName] = useState(row?.name ?? "");
  const [department, setDepartment] = useState<Department>(row?.department ?? "sewing");
  const [center, setCenter] = useState(row?.defaultWorkCenterId ?? "");
  const [minutes, setMinutes] = useState(String(row?.standardMinutes ?? 0));
  const [execution, setExecution] = useState<ExecutionType>(row?.executionType ?? "in_house");
  const [qc, setQc] = useState(row?.qcRequired ?? false);
  const [instructions, setInstructions] = useState(row?.instructions ?? "");
  const [isActive, setActive] = useState(row?.active ?? true);
  const std = Number(minutes);
  const save = useSave(
    "mfg-operations",
    () =>
      saveOperation(
        {
          code: code.trim(),
          name: name.trim(),
          department,
          defaultWorkCenterId: center || null,
          standardMinutes: std,
          executionType: execution,
          qcRequired: qc,
          instructions: instructions.trim() || null,
          active: isActive,
        },
        row?.id,
      ),
    onClose,
  );
  const invalid = !code.trim() || !name.trim() || !Number.isFinite(std) || std < 0;
  return (
    <Modal open onClose={onClose} title={row ? t("mfg.setup.editOperation") : t("mfg.setup.add.operations")} footer={<Footer onClose={onClose} onSave={() => save.mutate()} disabled={invalid || save.isPending} />}>
      <div className="grid grid-cols-2 gap-3">
        <Input label={t("mfg.code")} placeholder="SEW-SIDE" value={code} onChange={(e) => setCode(e.target.value)} />
        <Input label={t("mfg.name")} value={name} onChange={(e) => setName(e.target.value)} />
        <Select label={t("mfg.department")} value={department} onChange={(e) => setDepartment(e.target.value as Department)} options={deptOptions(t)} />
        <Select
          label={t("mfg.setup.workCenter")}
          value={center}
          onChange={(e) => setCenter(e.target.value)}
          options={[{ value: "", label: "—" }, ...centers.filter((c) => c.active || c.id === center).map((c) => ({ value: c.id, label: `${c.code} · ${c.name}` }))]}
        />
        <Input label={t("mfg.setup.standardMinutes")} hint={t("mfg.setup.standardMinutesHint")} type="number" min={0} step="0.01" value={minutes} onChange={(e) => setMinutes(e.target.value)} />
        <Select
          label={t("mfg.setup.execution")}
          value={execution}
          onChange={(e) => setExecution(e.target.value as ExecutionType)}
          options={[
            { value: "in_house", label: t("mfg.exec.in_house") },
            { value: "outsourced", label: t("mfg.exec.outsourced") },
          ]}
        />
        <div className="col-span-2">
          <Input label={t("mfg.setup.instructions")} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
        </div>
        <Checkbox label={t("mfg.setup.qcRequired")} checked={qc} onChange={(checked) => setQc(checked)} />
        <Checkbox label={t("mfg.active")} checked={isActive} onChange={(checked) => setActive(checked)} />
      </div>
    </Modal>
  );
}

function MaterialModal({ row, onClose }: { row: Material | null; onClose: () => void }) {
  const t = useT();
  const [code, setCode] = useState(row?.code ?? "");
  const [name, setName] = useState(row?.name ?? "");
  const [category, setCategory] = useState<MaterialCategory>(row?.category ?? "fabric");
  const [unit, setUnit] = useState<Unit>(row?.unit ?? "m");
  const [cost, setCost] = useState(row ? String(row.standardCostMinor / 100) : "0");
  const [notes, setNotes] = useState(row?.notes ?? "");
  const [isActive, setActive] = useState(row?.active ?? true);
  // Fabric is kept as rolls unless the person says otherwise.
  const [rolls, setRolls] = useState<boolean | null>(row ? row.tracksRolls : null);
  const tracksRolls = rolls ?? category === "fabric";
  const minor = toMinor(cost);
  const save = useSave(
    "mfg-materials",
    () =>
      saveMaterial(
        { code: code.trim(), name: name.trim(), category, unit, standardCostMinor: minor, notes: notes.trim() || null, active: isActive, tracksRolls },
        row?.id,
      ),
    onClose,
  );
  const invalid = !code.trim() || !name.trim() || Number.isNaN(minor);
  return (
    <Modal open onClose={onClose} title={row ? t("mfg.setup.editMaterial") : t("mfg.setup.add.materials")} footer={<Footer onClose={onClose} onSave={() => save.mutate()} disabled={invalid || save.isPending} />}>
      <div className="grid grid-cols-2 gap-3">
        <Input
          label={t("mfg.code")}
          placeholder="FAB-BLK"
          hint={t("mfg.store.skuHint", { sku: `MAT-${code.trim().toUpperCase() || "…"}` })}
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
        <Input label={t("mfg.name")} value={name} onChange={(e) => setName(e.target.value)} />
        <Select
          label={t("mfg.setup.category")}
          value={category}
          onChange={(e) => setCategory(e.target.value as MaterialCategory)}
          options={MATERIAL_CATEGORIES.map((c) => ({ value: c, label: t(`mfg.category.${c}`) }))}
        />
        <Select
          label={t("mfg.setup.unit")}
          disabled={Boolean(row && row.onHand > 0)}
          value={unit}
          onChange={(e) => setUnit(e.target.value as Unit)}
          options={UNITS.map((u) => ({ value: u, label: t(`mfg.unit.${u}`) }))}
        />
        <Input label={t("mfg.setup.costPerUnit")} hint={t("mfg.setup.moneyHint")} type="number" min={0} step="0.01" value={cost} onChange={(e) => setCost(e.target.value)} />
        <Input label={t("mfg.notes")} value={notes} onChange={(e) => setNotes(e.target.value)} />
        <Checkbox label={t("mfg.store.keptAsRolls")} checked={tracksRolls} onChange={(checked) => setRolls(checked)} />
        <Checkbox label={t("mfg.active")} checked={isActive} onChange={(checked) => setActive(checked)} />
        <p className="col-span-2 text-caption text-ink-500">
          {t("mfg.store.neverShopify")}
          {row && row.onHand > 0 ? ` ${t("mfg.store.unitLocked")}` : ""}
        </p>
      </div>
    </Modal>
  );
}
