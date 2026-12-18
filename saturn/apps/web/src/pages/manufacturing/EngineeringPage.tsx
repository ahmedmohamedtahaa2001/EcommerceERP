import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";

import {
  Button,
  Card,
  Checkbox,
  EmptyState,
  ErrorState,
  IconButton,
  Input,
  PageHeader,
  SearchBar,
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
  type TagTone,
} from "../../components/ui";
import { ApiError } from "../../lib/api/client";
import { problemMessage } from "../../lib/api/problem-message";
import {
  activateBom,
  activateRouting,
  archiveBom,
  archiveRouting,
  getProductEngineering,
  listEngineeringProducts,
  listMaterials,
  listOperations,
  listWorkCenters,
  newBomVersion,
  newRoutingVersion,
  saveBom,
  saveRouting,
  type Bom,
  type ProductEngineering,
  type Routing,
  type VersionStatus,
} from "../../lib/api/manufacturing";
import { formatMoney, formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { useCan } from "./shared";

const VERSION_TONES: Record<VersionStatus, TagTone> = { draft: "warning", active: "success", archived: "neutral" };

/** An engineering error in the reader's language; routing problems get their own words. */
function useEngineeringError() {
  const t = useT();
  const { showToast } = useToast();
  return (e: unknown) => {
    const problem = e instanceof ApiError ? e.problem.params?.problem : undefined;
    showToast("error", problem ? t(`mfg.routing.problem.${problem}`) : problemMessage(e, t("mfg.error")));
  };
}

/**
 * Engineering: how each product is made. A BOM (materials per piece) and a
 * routing (the steps, in order, with steps that can run side by side), each
 * in versions. Only a draft is edited; activating it retires the previous
 * version. Manufacturing orders keep the versions they were released with.
 */
export function EngineeringPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const productId = params.get("product") ?? "";
  const [search, setSearch] = useState("");
  const [configured, setConfigured] = useState(false);
  const products = useQuery({
    queryKey: ["mfg-products", search, configured],
    queryFn: () => listEngineeringProducts(search, configured),
  });
  return (
    <div className="space-y-6">
      <PageHeader title={t("mfg.eng.title")} description={t("mfg.eng.description")} />
      <div className="grid gap-4 lg:grid-cols-[18rem_1fr]">
        <Card className="space-y-3 p-3">
          <SearchBar value={search} onChange={setSearch} placeholder={t("mfg.product.search")} />
          <Checkbox label={t("mfg.eng.onlyConfigured")} checked={configured} onChange={(checked) => setConfigured(checked)} />
          {products.isError ? (
            <ErrorState error={products.error} onRetry={() => void products.refetch()} />
          ) : products.isLoading ? (
            <Skeleton className="h-40" />
          ) : (
            <ul className="max-h-[60vh] space-y-1 overflow-y-auto">
              {(products.data?.products ?? []).map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    className={`w-full rounded-md px-2 py-2 text-start text-body-sm hover:bg-neutral-100 ${p.id === productId ? "bg-neutral-100 font-semibold" : ""}`}
                    onClick={() => setParams({ product: p.id })}
                  >
                    <div className="truncate">{p.name}</div>
                    <div className="text-caption text-ink-600">
                      {p.activeBomVersion ? t("mfg.eng.bomV", { version: formatNumber(p.activeBomVersion) }) : t("mfg.eng.noBom")} ·{" "}
                      {p.activeRoutingVersion ? t("mfg.eng.routingV", { version: formatNumber(p.activeRoutingVersion) }) : t("mfg.eng.noRouting")}
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
        {productId ? <ProductPanel productId={productId} /> : <EmptyState title={t("mfg.eng.pick")} description={t("mfg.eng.pickHint")} />}
      </div>
    </div>
  );
}

function ProductPanel({ productId }: { productId: string }) {
  const t = useT();
  const [tab, setTab] = useState<"bom" | "routing">("bom");
  const q = useQuery({ queryKey: ["mfg-product", productId], queryFn: () => getProductEngineering(productId) });
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-64" />;
  return (
    <div className="space-y-4">
      <h2 className="text-heading6 font-semibold">{q.data.product.name}</h2>
      <Tabs
        value={tab}
        onChange={(v) => setTab(v as typeof tab)}
        items={[
          { id: "bom", label: t("mfg.eng.bom") },
          { id: "routing", label: t("mfg.eng.routing") },
        ]}
      />
      {tab === "bom" ? <Versions kind="bom" data={q.data} /> : <Versions kind="routing" data={q.data} />}
    </div>
  );
}

/** The versions of a BOM or routing, newest first; the chosen one is shown or edited. */
function Versions({ kind, data }: { kind: "bom" | "routing"; data: ProductEngineering }) {
  const t = useT();
  const qc = useQueryClient();
  const onError = useEngineeringError();
  const canPlan = useCan("manufacturing:write");
  const canApprove = useCan("manufacturing:approve");
  const versions: (Bom | Routing)[] = kind === "bom" ? data.boms : data.routings;
  const [chosen, setChosen] = useState<string | null>(null);
  const current = versions.find((v) => v.id === chosen) ?? versions.find((v) => v.status === "draft") ?? versions.find((v) => v.status === "active") ?? versions[0];
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["mfg-product", data.product.id] });
    void qc.invalidateQueries({ queryKey: ["mfg-products"] });
    void qc.invalidateQueries({ queryKey: ["mfg-planning"] });
  };
  const create = useMutation({
    mutationFn: (copyFromId?: string): Promise<Bom | Routing> =>
      kind === "bom" ? newBomVersion(data.product.id, copyFromId) : newRoutingVersion(data.product.id, copyFromId),
    onSuccess: (v) => {
      setChosen(v.id);
      refresh();
    },
    onError,
  });
  const activate = useMutation({
    mutationFn: (id: string): Promise<Bom | Routing> => (kind === "bom" ? activateBom(id) : activateRouting(id)),
    onSuccess: refresh,
    onError,
  });
  const archive = useMutation({
    mutationFn: (id: string): Promise<Bom | Routing> => (kind === "bom" ? archiveBom(id) : archiveRouting(id)),
    onSuccess: refresh,
    onError,
  });
  const hasDraft = versions.some((v) => v.status === "draft");
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {versions.map((v) => (
          <button
            key={v.id}
            type="button"
            onClick={() => setChosen(v.id)}
            className={`rounded-md px-2 py-1 text-body-sm ring-1 ring-inset ${v.id === current?.id ? "ring-ink-900" : "ring-neutral-300"}`}
          >
            v{v.version} <Tag tone={VERSION_TONES[v.status]}>{t(`mfg.version.${v.status}`)}</Tag>
          </button>
        ))}
        {canPlan && !hasDraft ? (
          <Button size="sm" variant="outlined" disabled={create.isPending} onClick={() => create.mutate(current?.id)}>
            {current ? t("mfg.eng.newVersionFrom", { version: formatNumber(current.version) }) : t("mfg.eng.firstVersion")}
          </Button>
        ) : null}
      </div>
      {!current ? (
        <EmptyState title={kind === "bom" ? t("mfg.eng.noBom") : t("mfg.eng.noRouting")} description={t(`mfg.eng.${kind}Hint`)} />
      ) : (
        <>
          {kind === "bom" ? (
            <BomEditor key={current.id} bom={current as Bom} data={data} editable={canPlan && current.status === "draft"} onSaved={refresh} />
          ) : (
            <RoutingEditor key={current.id} routing={current as Routing} editable={canPlan && current.status === "draft"} onSaved={refresh} />
          )}
          {canApprove && current.status !== "archived" ? (
            <div className="flex flex-wrap gap-2">
              {current.status === "draft" ? (
                <Button disabled={activate.isPending} onClick={() => activate.mutate(current.id)}>{t("mfg.eng.activate")}</Button>
              ) : null}
              <Button variant="danger-outlined" disabled={archive.isPending} onClick={() => archive.mutate(current.id)}>
                {current.status === "draft" ? t("mfg.eng.discard") : t("mfg.eng.archive")}
              </Button>
            </div>
          ) : null}
          {current.status === "draft" ? <p className="text-caption text-ink-600">{t("mfg.eng.draftHint")}</p> : null}
        </>
      )}
    </div>
  );
}

interface BomRow {
  materialId: string;
  quantityPerPiece: string;
  wastePercent: string;
  variantId: string;
  notes: string;
}

const DECIMAL4 = /^\d+(\.\d{1,4})?$/;

function BomEditor({ bom, data, editable, onSaved }: { bom: Bom; data: ProductEngineering; editable: boolean; onSaved: () => void }) {
  const t = useT();
  const onError = useEngineeringError();
  const materials = useQuery({ queryKey: ["mfg-materials"], queryFn: listMaterials, enabled: editable });
  const [rows, setRows] = useState<BomRow[]>(() =>
    bom.lines.map((l) => ({
      materialId: l.materialId,
      quantityPerPiece: l.quantityPerPiece,
      wastePercent: l.wastePercent,
      variantId: l.variantId ?? "",
      notes: l.notes ?? "",
    })),
  );
  const [notes, setNotes] = useState(bom.notes ?? "");
  const save = useMutation({
    mutationFn: () =>
      saveBom(bom.id, {
        notes: notes.trim() || null,
        lines: rows.map((r) => ({
          materialId: r.materialId,
          quantityPerPiece: r.quantityPerPiece.trim(),
          wastePercent: r.wastePercent.trim() || "0",
          variantId: r.variantId || null,
          notes: r.notes.trim() || null,
        })),
      }),
    onSuccess: () => {
      onSaved();
    },
    onError,
  });
  const set = (i: number, patch: Partial<BomRow>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const invalid = rows.some((r) => !r.materialId || !DECIMAL4.test(r.quantityPerPiece.trim()) || !DECIMAL4.test(r.wastePercent.trim() || "0"));
  const variantName = (id: string | null) => (id ? data.variants.find((v) => v.id === id)?.title ?? "—" : t("mfg.eng.allVariants"));

  if (!editable) {
    const cost = bom.lines.reduce(
      (s, l) => s + Number(l.quantityPerPiece) * (1 + Number(l.wastePercent) / 100) * l.standardCostMinor,
      0,
    );
    return (
      <Card className="p-0">
        <Table ariaLabel={t("mfg.eng.bom")}>
          <THead>
            <TR>
              <TH>{t("mfg.material")}</TH>
              <TH>{t("mfg.eng.perPiece")}</TH>
              <TH>{t("mfg.eng.waste")}</TH>
              <TH>{t("mfg.variant")}</TH>
              <TH>{t("mfg.notes")}</TH>
            </TR>
          </THead>
          <tbody>
            {bom.lines.map((l) => (
              <TR key={l.id}>
                <TD>
                  {l.materialName} <span className="font-mono text-caption text-ink-500">{l.materialCode}</span>
                </TD>
                <TD>
                  {l.quantityPerPiece} {t(`mfg.unit.${l.unit}`)}
                </TD>
                <TD>{l.wastePercent}%</TD>
                <TD>{variantName(l.variantId)}</TD>
                <TD className="text-caption">{l.notes ?? ""}</TD>
              </TR>
            ))}
          </tbody>
        </Table>
        <p className="px-4 pb-4 text-caption text-ink-600">{t("mfg.eng.costPerPiece", { cost: formatMoney(Math.round(cost)) })}</p>
      </Card>
    );
  }

  const materialOptions = [
    { value: "", label: t("mfg.eng.chooseMaterial") },
    ...(materials.data?.materials ?? [])
      .filter((m) => m.active || rows.some((r) => r.materialId === m.id))
      .map((m) => ({ value: m.id, label: `${m.code} · ${m.name} (${t(`mfg.unit.${m.unit}`)})` })),
  ];
  const variantOptions = [{ value: "", label: t("mfg.eng.allVariants") }, ...data.variants.map((v) => ({ value: v.id, label: `${v.title} · ${v.sku}` }))];
  return (
    <Card className="space-y-3 p-4">
      {rows.length === 0 ? <p className="text-body-sm text-ink-600">{t("mfg.eng.bomHint")}</p> : null}
      {rows.map((r, i) => (
        <div key={i} className="grid items-end gap-2 md:grid-cols-[2fr_1fr_1fr_1.5fr_auto]">
          <Select label={t("mfg.material")} value={r.materialId} onChange={(e) => set(i, { materialId: e.target.value })} options={materialOptions} />
          <Input label={t("mfg.eng.perPiece")} inputMode="decimal" value={r.quantityPerPiece} onChange={(e) => set(i, { quantityPerPiece: e.target.value })} />
          <Input label={t("mfg.eng.wastePercent")} inputMode="decimal" value={r.wastePercent} onChange={(e) => set(i, { wastePercent: e.target.value })} />
          <Select label={t("mfg.variant")} value={r.variantId} onChange={(e) => set(i, { variantId: e.target.value })} options={variantOptions} />
          <IconButton aria-label={t("mfg.remove")} onClick={() => setRows(rows.filter((_, j) => j !== i))}>
            ×
          </IconButton>
        </div>
      ))}
      <Button
        variant="text"
        onClick={() => setRows([...rows, { materialId: "", quantityPerPiece: "", wastePercent: "0", variantId: "", notes: "" }])}
      >
        {t("mfg.eng.addMaterial")}
      </Button>
      <Input label={t("mfg.notes")} value={notes} onChange={(e) => setNotes(e.target.value)} />
      <Button disabled={invalid || save.isPending} onClick={() => save.mutate()}>{t("mfg.eng.saveDraft")}</Button>
    </Card>
  );
}

interface StepRow {
  /** Stable id inside the editor; links point at it, so a step's code can change freely. */
  uid: string;
  key: string;
  name: string;
  operationId: string;
  workCenterId: string;
  qcGate: boolean;
  optional: boolean;
  /** uids of the steps this one comes after. */
  after: string[];
}

const KEY = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/** "Side seams" → "side-seams"; a number keeps it unique. */
function makeKey(name: string, taken: Set<string>): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "step";
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base}-${n}`;
  return key;
}

function RoutingEditor({ routing, editable, onSaved }: { routing: Routing; editable: boolean; onSaved: () => void }) {
  const t = useT();
  const onError = useEngineeringError();
  const operations = useQuery({ queryKey: ["mfg-operations"], queryFn: listOperations, enabled: editable });
  const centers = useQuery({ queryKey: ["mfg-work-centers"], queryFn: listWorkCenters, enabled: editable });
  const [rows, setRows] = useState<StepRow[]>(() =>
    routing.steps.map((s) => ({
      uid: s.key,
      key: s.key,
      name: s.name,
      operationId: s.operationId,
      workCenterId: s.workCenterId ?? "",
      qcGate: s.qcGate,
      optional: s.optional,
      after: routing.links.filter((l) => l.to === s.key).map((l) => l.from),
    })),
  );
  const [notes, setNotes] = useState(routing.notes ?? "");
  const save = useMutation({
    mutationFn: () => {
      const keyOf = new Map(rows.map((r) => [r.uid, r.key]));
      return saveRouting(routing.id, {
        notes: notes.trim() || null,
        steps: rows.map((r) => ({
          key: r.key,
          name: r.name.trim(),
          operationId: r.operationId,
          workCenterId: r.workCenterId || null,
          qcGate: r.qcGate,
          optional: r.optional,
        })),
        links: rows.flatMap((r) =>
          r.after.filter((uid) => keyOf.has(uid)).map((uid) => ({ from: keyOf.get(uid)!, to: r.key })),
        ),
      });
    },
    onSuccess: () => {
      onSaved();
    },
    onError,
  });
  const set = (i: number, patch: Partial<StepRow>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const invalid = rows.some((r) => !r.operationId || !r.name.trim() || !KEY.test(r.key));

  if (!editable) {
    return (
      <Card className="p-0">
        <Table ariaLabel={t("mfg.eng.routing")}>
          <THead>
            <TR>
              <TH>#</TH>
              <TH>{t("mfg.step")}</TH>
              <TH>{t("mfg.department")}</TH>
              <TH>{t("mfg.setup.workCenter")}</TH>
              <TH>{t("mfg.setup.standardMinutes")}</TH>
              <TH>{t("mfg.after")}</TH>
            </TR>
          </THead>
          <tbody>
            {routing.steps.map((s, i) => (
              <TR key={s.key}>
                <TD>{i + 1}</TD>
                <TD>
                  <div className="font-semibold">{s.name}</div>
                  <div className="text-caption text-ink-600">
                    <span className="font-mono">{s.key}</span>
                    {s.executionType === "outsourced" ? ` · ${t("mfg.exec.outsourced")}` : ""}
                    {s.qcGate ? ` · ${t("mfg.qcGate")}` : ""}
                    {s.optional ? ` · ${t("mfg.optional")}` : ""}
                  </div>
                </TD>
                <TD>{t(`mfg.dept.${s.department}`)}</TD>
                <TD className="font-mono">{s.workCenterCode ?? "—"}</TD>
                <TD>{formatNumber(s.standardMinutes)}</TD>
                <TD className="text-caption">
                  {routing.links
                    .filter((l) => l.to === s.key)
                    .map((l) => routing.steps.find((x) => x.key === l.from)?.name ?? l.from)
                    .join(" + ") || t("mfg.eng.firstStep")}
                </TD>
              </TR>
            ))}
          </tbody>
        </Table>
        <p className="px-4 pb-4 text-caption text-ink-600">
          {t("mfg.eng.minutesPerPiece", { minutes: formatNumber(routing.steps.reduce((s, x) => s + x.standardMinutes, 0)) })}
        </p>
      </Card>
    );
  }

  const ops = operations.data?.operations ?? [];
  const addStep = () => {
    const prev = rows[rows.length - 1];
    setRows([...rows, { uid: crypto.randomUUID(), key: "", name: "", operationId: "", workCenterId: "", qcGate: false, optional: false, after: prev ? [prev.uid] : [] }]);
  };
  return (
    <Card className="space-y-4 p-4">
      {rows.length === 0 ? <p className="text-body-sm text-ink-600">{t("mfg.eng.routingHint")}</p> : null}
      {rows.map((r, i) => (
        <div key={r.uid} className="space-y-2 rounded-md p-3 ring-1 ring-inset ring-neutral-200">
          <div className="grid items-end gap-2 md:grid-cols-[2fr_1.5fr_1fr_1.5fr_auto]">
            <Select
              label={t("mfg.eng.operation")}
              value={r.operationId}
              onChange={(e) => {
                const op = ops.find((o) => o.id === e.target.value);
                const taken = new Set(rows.filter((_, j) => j !== i).map((x) => x.key));
                const key = r.key || (op ? makeKey(op.code, taken) : "");
                set(i, {
                  operationId: e.target.value,
                  name: r.name || op?.name || "",
                  key,
                  workCenterId: r.workCenterId || op?.defaultWorkCenterId || "",
                  qcGate: r.qcGate || (op?.qcRequired ?? false),
                });
              }}
              options={[
                { value: "", label: t("mfg.eng.chooseOperation") },
                ...ops.filter((o) => o.active || o.id === r.operationId).map((o) => ({ value: o.id, label: `${o.code} · ${o.name}` })),
              ]}
            />
            <Input label={t("mfg.name")} value={r.name} onChange={(e) => set(i, { name: e.target.value })} />
            <Input
              label={t("mfg.eng.stepKey")}
              value={r.key}
              error={r.key && !KEY.test(r.key) ? t("mfg.eng.stepKeyRule") : null}
              onChange={(e) => set(i, { key: e.target.value.toLowerCase() })}
            />
            <Select
              label={t("mfg.setup.workCenter")}
              value={r.workCenterId}
              onChange={(e) => set(i, { workCenterId: e.target.value })}
              options={[{ value: "", label: "—" }, ...(centers.data?.workCenters ?? []).map((c) => ({ value: c.id, label: `${c.code} · ${c.name}` }))]}
            />
            <IconButton
              aria-label={t("mfg.remove")}
              onClick={() => setRows(rows.filter((_, j) => j !== i).map((x) => ({ ...x, after: x.after.filter((a) => a !== r.uid) })))}
            >
              ×
            </IconButton>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <Checkbox label={t("mfg.qcGate")} checked={r.qcGate} onChange={(checked) => set(i, { qcGate: checked })} />
            <Checkbox label={t("mfg.optional")} checked={r.optional} onChange={(checked) => set(i, { optional: checked })} />
            {i > 0 ? (
              <span className="flex flex-wrap items-center gap-3 text-body-sm">
                <span className="text-ink-600">{t("mfg.eng.after")}</span>
                {rows.slice(0, i).map((p, n) => (
                  <Checkbox
                    key={p.uid}
                    label={p.name || p.key || t("mfg.eng.stepNumber", { n: formatNumber(n + 1) })}
                    checked={r.after.includes(p.uid)}
                    onChange={(checked) =>
                      set(i, { after: checked ? [...r.after, p.uid] : r.after.filter((a) => a !== p.uid) })
                    }
                  />
                ))}
              </span>
            ) : (
              <span className="text-caption text-ink-600">{t("mfg.eng.firstStep")}</span>
            )}
          </div>
        </div>
      ))}
      <Button variant="text" onClick={addStep}>{t("mfg.eng.addStep")}</Button>
      <p className="text-caption text-ink-600">{t("mfg.eng.parallelHint")}</p>
      <Input label={t("mfg.notes")} value={notes} onChange={(e) => setNotes(e.target.value)} />
      <Button disabled={invalid || save.isPending} onClick={() => save.mutate()}>{t("mfg.eng.saveDraft")}</Button>
    </Card>
  );
}
