import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Button, Checkbox, Input, Modal, SearchBar, Select, Tag, type TagTone, useToast } from "../../components/ui";
import { code128Bars, canEncode } from "../../lib/barcode/code128";
import { problemMessage } from "../../lib/api/problem-message";
import {
  cutLay,
  getProductEngineering,
  listEngineeringProducts,
  listHeldRolls,
  listMarkers,
  listMaterials,
  planLay,
  saveMarker,
  type Lay,
  type LayStatus,
  type Marker,
} from "../../lib/api/manufacturing";
import { formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";

/** A length with up to 4 decimals (0 allowed), as the API takes it. */
const validLength = (text: string) => /^\d+(\.\d{1,4})?$/.test(text.trim());
const wholePositive = (text: string) => /^\d+$/.test(text.trim()) && Number(text) > 0;

export function invalidateCutting(qc: ReturnType<typeof useQueryClient>) {
  for (const key of ["mfg-lays", "mfg-lay", "mfg-held-rolls", "mfg-order", "mfg-material-issues", "mfg-rolls", "mfg-order-bundles"]) {
    void qc.invalidateQueries({ queryKey: [key] });
  }
}

const LAY_TONES: Record<LayStatus, TagTone> = { planned: "info", cut: "success", cancelled: "neutral" };

export function LayStatusTag({ status }: { status: LayStatus }) {
  const t = useT();
  return <Tag tone={LAY_TONES[status]}>{t(`mfg.lay.status.${status}`)}</Tag>;
}

/** "M × 2 · L × 1" */
export function RatioText({ ratios }: { ratios: { title: string; pieces: number }[] }) {
  return <span>{ratios.map((r) => `${r.title} × ${r.pieces}`).join(" · ")}</span>;
}

/** A Code 128 barcode as SVG bars (bundle tickets). */
export function Barcode({ value, height = 48 }: { value: string; height?: number }) {
  if (!canEncode(value)) return null;
  const { bars, width } = code128Bars(value);
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={height} preserveAspectRatio="none" role="img" aria-label={value}>
      <rect width={width} height={height} fill="#fff" />
      {bars.map((b) => (
        <rect key={b.x} x={b.x} width={b.w} height={height} fill="#000" />
      ))}
    </svg>
  );
}

// ---- Markers -------------------------------------------------------------------

/**
 * A marker: how a product's pieces are laid out on a fabric. One ply of the
 * marker yields the ratio (e.g. M × 2, L × 1) and takes the ply length.
 */
export function MarkerModal({ marker, onClose }: { marker: Marker | null; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [search, setSearch] = useState("");
  const [productId, setProductId] = useState(marker?.productId ?? "");
  const [productName, setProductName] = useState(marker?.productName ?? "");
  const [code, setCode] = useState(marker?.code ?? "");
  const [name, setName] = useState(marker?.name ?? "");
  const [materialId, setMaterialId] = useState(marker?.materialId ?? "");
  const [plyLength, setPlyLength] = useState(marker ? String(marker.plyLength) : "");
  const [width, setWidth] = useState(marker?.widthCm ? String(marker.widthCm) : "");
  const [efficiency, setEfficiency] = useState(marker?.efficiencyPct ? String(marker.efficiencyPct) : "");
  const [notes, setNotes] = useState(marker?.notes ?? "");
  const [active, setActive] = useState(marker?.active ?? true);
  const [ratios, setRatios] = useState<Record<string, string>>(
    Object.fromEntries((marker?.ratios ?? []).map((r) => [r.variantId, String(r.pieces)])),
  );

  const products = useQuery({
    queryKey: ["mfg-eng-products", search],
    queryFn: () => listEngineeringProducts(search),
    enabled: !productId,
  });
  const product = useQuery({
    queryKey: ["mfg-product-eng", productId],
    queryFn: () => getProductEngineering(productId),
    enabled: !!productId,
  });
  const materials = useQuery({ queryKey: ["mfg-materials"], queryFn: listMaterials });
  const materialChoices = useMemo(
    () =>
      (materials.data?.materials ?? [])
        .filter((m) => m.active || m.id === materialId)
        .sort((a, b) => Number(b.category === "fabric") - Number(a.category === "fabric") || a.code.localeCompare(b.code)),
    [materials.data, materialId],
  );
  const material = materialChoices.find((m) => m.id === materialId) ?? materialChoices[0];
  const variants = product.data?.variants ?? [];
  const ratioList = variants
    .map((v) => ({ variantId: v.id, pieces: Number(ratios[v.id] ?? "0") }))
    .filter((r) => Number.isInteger(r.pieces) && r.pieces > 0);
  const badRatio = Object.values(ratios).some((v) => v.trim() !== "" && !/^\d+$/.test(v.trim()));

  const save = useMutation({
    mutationFn: () =>
      saveMarker(
        {
          code: code.trim(),
          name: name.trim(),
          productId,
          materialId: material?.id ?? "",
          plyLength: plyLength.trim(),
          widthCm: width.trim() ? Number(width) : null,
          efficiencyPct: efficiency.trim() ? Number(efficiency) : null,
          ratios: ratioList,
          notes: notes.trim() || null,
          active,
        },
        marker?.id,
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["mfg-markers"] });
      onClose();
    },
    onError: (e) => showToast("error", problemMessage(e, t("mfg.error"))),
  });
  const invalid =
    !productId || !code.trim() || !name.trim() || !material || !validLength(plyLength) || Number(plyLength) <= 0 ||
    ratioList.length === 0 || badRatio;
  const unit = material ? t(`mfg.unit.${material.unit}`) : "";

  return (
    <Modal
      open
      onClose={onClose}
      title={marker ? t("mfg.marker.editTitle", { code: marker.code }) : t("mfg.marker.newTitle")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("mfg.cancel")}</Button>
          <Button disabled={invalid || save.isPending} onClick={() => save.mutate()}>{t("mfg.save")}</Button>
        </>
      }
    >
      <div className="space-y-3">
        {productId ? (
          <div className="flex items-center justify-between gap-2">
            <p className="font-medium">{productName}</p>
            {!marker ? (
              <Button variant="ghost" size="sm" onClick={() => { setProductId(""); setRatios({}); }}>
                {t("mfg.marker.changeProduct")}
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="space-y-2">
            <SearchBar value={search} onChange={setSearch} placeholder={t("mfg.marker.findProduct")} />
            <ul className="max-h-48 overflow-y-auto rounded border border-ink-200">
              {(products.data?.products ?? []).slice(0, 30).map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    className="w-full px-3 py-2 text-start hover:bg-ink-100"
                    onClick={() => { setProductId(p.id); setProductName(p.name); }}
                  >
                    {p.name} <span className="text-caption text-ink-500">({formatNumber(p.variantCount)})</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Input label={t("mfg.code")} value={code} onChange={(e) => setCode(e.target.value)} />
          <Input label={t("mfg.name")} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <Select
          label={t("mfg.marker.fabric")}
          value={material?.id ?? ""}
          onChange={(e) => setMaterialId(e.target.value)}
          options={materialChoices.map((m) => ({ value: m.id, label: `${m.code} — ${m.name}` }))}
        />
        <div className="grid grid-cols-3 gap-3">
          <Input
            label={t("mfg.marker.plyLength", { unit })}
            type="number"
            min={0}
            step="0.0001"
            value={plyLength}
            onChange={(e) => setPlyLength(e.target.value)}
          />
          <Input label={t("mfg.marker.width")} type="number" min={0} value={width} onChange={(e) => setWidth(e.target.value)} />
          <Input label={t("mfg.marker.efficiency")} type="number" min={0} max={100} value={efficiency} onChange={(e) => setEfficiency(e.target.value)} />
        </div>
        {productId ? (
          <div>
            <p className="mb-1 text-body-sm font-medium">{t("mfg.marker.ratio")}</p>
            <p className="mb-2 text-caption text-ink-600">{t("mfg.marker.ratioHint")}</p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {variants.map((v) => (
                <Input
                  key={v.id}
                  label={v.title}
                  type="number"
                  min={0}
                  step="1"
                  value={ratios[v.id] ?? ""}
                  onChange={(e) => setRatios((r) => ({ ...r, [v.id]: e.target.value }))}
                />
              ))}
            </div>
            <p className="mt-2 text-caption text-ink-600">
              {t("mfg.marker.perPly", { pieces: formatNumber(ratioList.reduce((s, r) => s + r.pieces, 0)) })}
            </p>
          </div>
        ) : null}
        <Input label={t("mfg.notes")} value={notes} onChange={(e) => setNotes(e.target.value)} />
        <Checkbox label={t("mfg.active")} checked={active} onChange={(checked) => setActive(checked)} />
      </div>
    </Modal>
  );
}

// ---- Lays ----------------------------------------------------------------------

/** Plans a lay for an order: a marker of its product, how many plies, bundle size. */
export function PlanLayModal({ mo, onClose }: { mo: { id: string; number: string; productId: string }; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const markers = useQuery({ queryKey: ["mfg-markers", mo.productId], queryFn: () => listMarkers(mo.productId) });
  const choices = (markers.data?.markers ?? []).filter((m) => m.active);
  const [markerId, setMarkerId] = useState("");
  const marker = choices.find((m) => m.id === markerId) ?? choices[0];
  const [plies, setPlies] = useState("");
  const [bundleSize, setBundleSize] = useState("20");
  const [notes, setNotes] = useState("");
  const save = useMutation({
    mutationFn: () =>
      planLay(mo.id, { markerId: marker!.id, plannedPlies: Number(plies), bundleSize: Number(bundleSize), notes: notes.trim() || null }),
    onSuccess: () => {
      invalidateCutting(qc);
      onClose();
    },
    onError: (e) => showToast("error", problemMessage(e, t("mfg.error"))),
  });
  const invalid = !marker || !wholePositive(plies) || !wholePositive(bundleSize);
  const n = wholePositive(plies) ? Number(plies) : 0;
  return (
    <Modal
      open
      onClose={onClose}
      title={t("mfg.lay.planTitle", { number: mo.number })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("mfg.cancel")}</Button>
          <Button disabled={invalid || save.isPending} onClick={() => save.mutate()}>{t("mfg.lay.plan")}</Button>
        </>
      }
    >
      <div className="space-y-3">
        {markers.isSuccess && choices.length === 0 ? (
          <p className="text-body-sm text-alert">{t("mfg.lay.noMarkers")}</p>
        ) : (
          <Select
            label={t("mfg.marker.marker")}
            value={marker?.id ?? ""}
            onChange={(e) => setMarkerId(e.target.value)}
            options={choices.map((m) => ({ value: m.id, label: `${m.code} — ${m.name}` }))}
          />
        )}
        {marker ? (
          <p className="text-body-sm text-ink-600">
            <RatioText ratios={marker.ratios} /> · {t("mfg.marker.plyShort", { length: formatNumber(marker.plyLength), unit: t(`mfg.unit.${marker.unit}`) })}
          </p>
        ) : null}
        <div className="grid grid-cols-2 gap-3">
          <Input label={t("mfg.lay.plies")} type="number" min={1} step="1" value={plies} onChange={(e) => setPlies(e.target.value)} />
          <Input label={t("mfg.lay.bundleSize")} type="number" min={1} step="1" value={bundleSize} onChange={(e) => setBundleSize(e.target.value)} />
        </div>
        {marker && n > 0 ? (
          <p className="text-body-sm">
            {t("mfg.lay.planSummary", {
              pieces: formatNumber(marker.piecesPerPly * n),
              fabric: formatNumber(marker.plyLength * n),
              unit: t(`mfg.unit.${marker.unit}`),
            })}
          </p>
        ) : null}
        <Input label={t("mfg.notes")} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
    </Modal>
  );
}

interface CutRow {
  use: boolean;
  plies: string;
  endBit: string;
  remnant: string;
}

/**
 * Records a cut. Lists the rolls this order holds fabric from; for each roll
 * used: plies spread, the end bit lost and any reusable remnant (back to the
 * store as its own roll). Bundles are made per roll, so no bundle mixes shades.
 */
export function CutLayModal({ lay, canReturn, onClose }: { lay: Lay; canReturn: boolean; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const held = useQuery({
    queryKey: ["mfg-held-rolls", lay.moId, lay.materialId],
    queryFn: () => listHeldRolls(lay.moId, lay.materialId),
  });
  const rolls = held.data?.rolls ?? [];
  const [rows, setRows] = useState<Record<string, CutRow>>({});
  const [bundleSize, setBundleSize] = useState(String(lay.bundleSize));
  const unit = t(`mfg.unit.${lay.unit}`);
  const row = (id: string): CutRow => rows[id] ?? { use: false, plies: "", endBit: "0", remnant: "0" };
  const setRow = (id: string, change: Partial<CutRow>) => setRows((r) => ({ ...r, [id]: { ...row(id), ...change } }));

  const used = rolls.filter((r) => row(r.rollId).use);
  const problems = used.map((r) => {
    const x = row(r.rollId);
    if (!wholePositive(x.plies) || !validLength(x.endBit) || !validLength(x.remnant)) return "invalid";
    const take = Number(x.plies) * lay.plyLength + Number(x.endBit) + Number(x.remnant);
    return take > r.held + 1e-9 ? "over" : null;
  });
  const totalPlies = used.reduce((s, r) => s + (wholePositive(row(r.rollId).plies) ? Number(row(r.rollId).plies) : 0), 0);
  const piecesPerPly = lay.ratios.reduce((s, r) => s + r.pieces, 0);

  const save = useMutation({
    mutationFn: () =>
      cutLay(lay.id, {
        rolls: used.map((r) => ({
          rollId: r.rollId,
          plies: Number(row(r.rollId).plies),
          endBit: row(r.rollId).endBit.trim() || "0",
          remnant: canReturn ? row(r.rollId).remnant.trim() || "0" : "0",
        })),
        bundleSize: Number(bundleSize),
      }),
    onSuccess: () => {
      invalidateCutting(qc);
      onClose();
    },
    onError: (e) => showToast("error", problemMessage(e, t("mfg.error"))),
  });
  const invalid = used.length === 0 || problems.some(Boolean) || !wholePositive(bundleSize);

  return (
    <Modal
      open
      onClose={onClose}
      title={t("mfg.lay.cutTitle", { number: lay.number })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("mfg.cancel")}</Button>
          <Button disabled={invalid || save.isPending} onClick={() => save.mutate()}>{t("mfg.lay.cut")}</Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-body-sm text-ink-600">
          {t("mfg.lay.cutHint", { plies: formatNumber(lay.plannedPlies), length: formatNumber(lay.plyLength), unit })}
        </p>
        {held.isSuccess && rolls.length === 0 ? <p className="text-body-sm text-alert">{t("mfg.lay.noHeldRolls")}</p> : null}
        {rolls.map((r, i) => {
          const x = row(r.rollId);
          const problem = x.use ? problems[used.indexOf(r)] : null;
          return (
            <div key={r.rollId} className="rounded border border-ink-200 p-3">
              <Checkbox
                label={`${r.rollCode} — ${t("mfg.lay.held", { qty: formatNumber(r.held), unit })}${[r.dyeLot, r.shade].filter(Boolean).length ? ` (${[r.dyeLot, r.shade].filter(Boolean).join(" · ")})` : ""}`}
                checked={x.use}
                onChange={(checked) => setRow(r.rollId, { use: checked })}
              />
              {x.use ? (
                <div className="mt-2 grid grid-cols-3 gap-2">
                  <Input
                    label={t("mfg.lay.plies")}
                    type="number"
                    min={1}
                    step="1"
                    value={x.plies}
                    onChange={(e) => setRow(r.rollId, { plies: e.target.value })}
                    autoFocus={i === 0}
                  />
                  <Input
                    label={t("mfg.lay.endBit", { unit })}
                    type="number"
                    min={0}
                    step="0.0001"
                    value={x.endBit}
                    onChange={(e) => setRow(r.rollId, { endBit: e.target.value })}
                  />
                  <Input
                    label={t("mfg.lay.remnant", { unit })}
                    type="number"
                    min={0}
                    step="0.0001"
                    value={canReturn ? x.remnant : "0"}
                    disabled={!canReturn}
                    onChange={(e) => setRow(r.rollId, { remnant: e.target.value })}
                  />
                </div>
              ) : null}
              {problem === "over" ? <p className="mt-1 text-caption text-alert">{t("mfg.lay.overHeld")}</p> : null}
            </div>
          );
        })}
        {!canReturn ? <p className="text-caption text-ink-600">{t("mfg.lay.remnantNeedsStore")}</p> : null}
        <Input label={t("mfg.lay.bundleSize")} type="number" min={1} step="1" value={bundleSize} onChange={(e) => setBundleSize(e.target.value)} />
        {totalPlies > 0 ? (
          <p className="text-body-sm">
            {t("mfg.lay.cutSummary", { plies: formatNumber(totalPlies), pieces: formatNumber(totalPlies * piecesPerPly) })}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}
