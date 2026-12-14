import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Button, Input, Modal, Select, Tag, type TagTone, useToast } from "../../components/ui";
import { problemMessage } from "../../lib/api/problem-message";
import {
  listRolls,
  listStoreLocations,
  moveMaterial,
  receiveMaterial,
  updateRoll,
  type FabricRoll,
  type Material,
  type RollStatus,
  type Unit,
} from "../../lib/api/manufacturing";
import { formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";

/** A positive amount with up to 4 decimals, as the API takes it. */
const validAmount = (text: string) => /^\d+(\.\d{1,4})?$/.test(text.trim()) && Number(text) > 0;

function invalidateMaterials(qc: ReturnType<typeof useQueryClient>) {
  for (const key of ["mfg-order", "mfg-material-issues", "mfg-materials", "mfg-rolls", "mfg-material-stock"]) {
    void qc.invalidateQueries({ queryKey: [key] });
  }
}

const ROLL_TONES: Record<RollStatus, TagTone> = { available: "success", quarantined: "warning", finished: "neutral" };

export function RollStatusTag({ status }: { status: RollStatus }) {
  const t = useT();
  return <Tag tone={ROLL_TONES[status]}>{t(`mfg.roll.status.${status}`)}</Tag>;
}

/** Store locations for a select; materials are never kept at a Shopify location (the API leaves those out). */
function useStoreLocations() {
  return useQuery({ queryKey: ["mfg-store-locations"], queryFn: listStoreLocations, staleTime: 60_000 });
}

function rollLabel(t: ReturnType<typeof useT>, r: FabricRoll) {
  const extra = [r.dyeLot ? t("mfg.roll.dyeLotShort", { lot: r.dyeLot }) : null, r.shade].filter(Boolean).join(" · ");
  return `${r.rollCode} — ${formatNumber(r.balance)} ${t(`mfg.unit.${r.unit}`)}${extra ? ` (${extra})` : ""}`;
}

/**
 * Issues a material to a manufacturing order, or returns what was not used.
 * Fabric kept as rolls names the roll. The request key is made when the
 * dialog opens, so a double tap records once.
 */
export function MaterialMoveModal({
  moId,
  material,
  kind,
  onClose,
}: {
  moId: string;
  material: { materialId: string; code: string; name: string; unit: Unit; outstanding: number; issued: number; returned: number; tracksRolls: boolean };
  kind: "issue" | "return";
  onClose: () => void;
}) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [requestKey] = useState(() => crypto.randomUUID());
  const locations = useStoreLocations();
  const [locationId, setLocationId] = useState("");
  const location = locationId || locations.data?.locations[0]?.id || "";
  const rolls = useQuery({
    queryKey: ["mfg-rolls", material.materialId, "open"],
    queryFn: () => listRolls({ materialId: material.materialId, status: "open" }),
    enabled: material.tracksRolls,
  });
  // Issue from an available roll; return onto any open roll at that location.
  const rollChoices = (rolls.data?.rolls ?? []).filter(
    (r) => r.locationId === location && (kind === "return" || r.status === "available"),
  );
  const [rollId, setRollId] = useState("");
  const roll = rollChoices.find((r) => r.id === rollId) ?? rollChoices[0];
  const out = Math.max(0, material.issued - material.returned);
  // An issue starts at what is still to issue; a return starts empty (only the leftover goes back).
  const [quantity, setQuantity] = useState(kind === "issue" && material.outstanding > 0 ? String(material.outstanding) : "");
  const [notes, setNotes] = useState("");
  const save = useMutation({
    mutationFn: () =>
      moveMaterial(
        moId,
        {
          materialId: material.materialId,
          locationId: location,
          kind,
          quantity: quantity.trim(),
          ...(material.tracksRolls && roll ? { rollId: roll.id } : {}),
          notes: notes.trim() || null,
        },
        requestKey,
      ),
    onSuccess: () => {
      invalidateMaterials(qc);
      onClose();
    },
    onError: (e) => showToast("error", problemMessage(e, t("mfg.error"))),
  });
  const noLocations = locations.isSuccess && locations.data.locations.length === 0;
  const invalid = !location || !validAmount(quantity) || (material.tracksRolls && !roll);
  return (
    <Modal
      open
      onClose={onClose}
      title={t(kind === "issue" ? "mfg.issue.issueTitle" : "mfg.issue.returnTitle", { material: material.name })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("mfg.cancel")}</Button>
          <Button disabled={invalid || save.isPending} onClick={() => save.mutate()}>
            {t(kind === "issue" ? "mfg.issue.issue" : "mfg.issue.return")}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-body-sm text-ink-600">
          {kind === "issue"
            ? t("mfg.issue.outstandingHint", { qty: formatNumber(material.outstanding), unit: t(`mfg.unit.${material.unit}`) })
            : t("mfg.issue.outHint", { qty: formatNumber(out), unit: t(`mfg.unit.${material.unit}`) })}
        </p>
        {noLocations ? <p className="text-body-sm text-alert">{t("mfg.store.noLocations")}</p> : null}
        <Select
          label={t("mfg.store.location")}
          value={location}
          onChange={(e) => {
            setLocationId(e.target.value);
            setRollId("");
          }}
          options={(locations.data?.locations ?? []).map((l) => ({ value: l.id, label: l.name }))}
        />
        {material.tracksRolls ? (
          rollChoices.length === 0 ? (
            <p className="text-body-sm text-alert">{t("mfg.issue.noRolls")}</p>
          ) : (
            <Select
              label={t("mfg.roll.roll")}
              value={roll?.id ?? ""}
              onChange={(e) => setRollId(e.target.value)}
              options={rollChoices.map((r) => ({ value: r.id, label: rollLabel(t, r) }))}
            />
          )
        ) : null}
        <Input
          label={t("mfg.issue.quantity", { unit: t(`mfg.unit.${material.unit}`) })}
          type="number"
          min={0}
          step="0.0001"
          value={quantity}
          onChange={(e) => setQuantity(e.target.value)}
        />
        <Input label={t("mfg.notes")} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
    </Modal>
  );
}

/**
 * Material arriving at a store location. A material kept as rolls is
 * received one roll at a time, with the roll's code, dye lot and shade.
 */
export function ReceiveMaterialModal({ material, onClose }: { material: Material; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [requestKey] = useState(() => crypto.randomUUID());
  const locations = useStoreLocations();
  const [locationId, setLocationId] = useState("");
  const location = locationId || locations.data?.locations[0]?.id || "";
  const [quantity, setQuantity] = useState("");
  const [rollCode, setRollCode] = useState("");
  const [dyeLot, setDyeLot] = useState("");
  const [shade, setShade] = useState("");
  const [lot, setLot] = useState("");
  const [width, setWidth] = useState("");
  const [gsm, setGsm] = useState("");
  const [grade, setGrade] = useState("");
  const [supplierRef, setSupplierRef] = useState("");
  const [notes, setNotes] = useState("");
  const opt = (v: string) => v.trim() || null;
  const widthCm = width.trim() ? Number(width) : null;
  const gsmValue = gsm.trim() ? Number(gsm) : null;
  const save = useMutation({
    mutationFn: () =>
      receiveMaterial(
        material.id,
        {
          locationId: location,
          quantity: quantity.trim(),
          notes: opt(notes),
          ...(material.tracksRolls
            ? {
                roll: {
                  rollCode: rollCode.trim(),
                  dyeLot: opt(dyeLot),
                  shade: opt(shade),
                  lot: opt(lot),
                  widthCm,
                  gsm: gsmValue,
                  grade: opt(grade),
                  supplierRef: opt(supplierRef),
                },
              }
            : {}),
        },
        requestKey,
      ),
    onSuccess: () => {
      invalidateMaterials(qc);
      onClose();
    },
    onError: (e) => showToast("error", problemMessage(e, t("mfg.error"))),
  });
  const badNumber =
    (widthCm !== null && !(widthCm > 0)) || (gsmValue !== null && !(Number.isInteger(gsmValue) && gsmValue > 0));
  const invalid = !location || !validAmount(quantity) || (material.tracksRolls && !rollCode.trim()) || badNumber;
  const noLocations = locations.isSuccess && locations.data.locations.length === 0;
  return (
    <Modal
      open
      onClose={onClose}
      title={t("mfg.store.receiveTitle", { material: material.name })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("mfg.cancel")}</Button>
          <Button disabled={invalid || save.isPending} onClick={() => save.mutate()}>{t("mfg.store.receive")}</Button>
        </>
      }
    >
      <div className="grid grid-cols-2 gap-3">
        {noLocations ? <p className="col-span-2 text-body-sm text-alert">{t("mfg.store.noLocations")}</p> : null}
        <Select
          label={t("mfg.store.location")}
          value={location}
          onChange={(e) => setLocationId(e.target.value)}
          options={(locations.data?.locations ?? []).map((l) => ({ value: l.id, label: l.name }))}
        />
        <Input
          label={t("mfg.issue.quantity", { unit: t(`mfg.unit.${material.unit}`) })}
          type="number"
          min={0}
          step="0.0001"
          value={quantity}
          onChange={(e) => setQuantity(e.target.value)}
        />
        {material.tracksRolls ? (
          <>
            <Input label={t("mfg.roll.code")} placeholder="R-0001" value={rollCode} onChange={(e) => setRollCode(e.target.value)} />
            <Input label={t("mfg.roll.dyeLot")} value={dyeLot} onChange={(e) => setDyeLot(e.target.value)} />
            <Input label={t("mfg.roll.shade")} value={shade} onChange={(e) => setShade(e.target.value)} />
            <Input label={t("mfg.roll.lot")} value={lot} onChange={(e) => setLot(e.target.value)} />
            <Input label={t("mfg.roll.width")} type="number" min={0} value={width} onChange={(e) => setWidth(e.target.value)} />
            <Input label={t("mfg.roll.gsm")} type="number" min={0} value={gsm} onChange={(e) => setGsm(e.target.value)} />
            <Input label={t("mfg.roll.grade")} value={grade} onChange={(e) => setGrade(e.target.value)} />
            <Input label={t("mfg.roll.supplierRef")} value={supplierRef} onChange={(e) => setSupplierRef(e.target.value)} />
          </>
        ) : null}
        <div className="col-span-2">
          <Input label={t("mfg.notes")} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </div>
      </div>
    </Modal>
  );
}

/** Hold a roll back or release it, or correct its length after a re-measure. */
export function RollModal({ roll, mode, onClose }: { roll: FabricRoll; mode: "hold" | "release" | "measure"; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [measured, setMeasured] = useState(String(roll.balance));
  const [reason, setReason] = useState("");
  const save = useMutation({
    mutationFn: () =>
      updateRoll(
        roll.id,
        mode === "measure"
          ? { measuredQuantity: measured.trim(), reason: reason.trim() }
          : { status: mode === "hold" ? "quarantined" : "available", ...(reason.trim() ? { reason: reason.trim() } : {}) },
      ),
    onSuccess: () => {
      invalidateMaterials(qc);
      onClose();
    },
    onError: (e) => showToast("error", problemMessage(e, t("mfg.error"))),
  });
  const measuredOk = /^\d+(\.\d{1,4})?$/.test(measured.trim());
  const invalid = mode === "measure" ? !measuredOk || !reason.trim() : mode === "hold" && !reason.trim();
  return (
    <Modal
      open
      onClose={onClose}
      title={t(`mfg.roll.${mode}Title`, { roll: roll.rollCode })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{t("mfg.cancel")}</Button>
          <Button disabled={invalid || save.isPending} onClick={() => save.mutate()}>{t(`mfg.roll.${mode}`)}</Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-body-sm text-ink-600">{t(`mfg.roll.${mode}Hint`)}</p>
        {mode === "measure" ? (
          <Input
            label={t("mfg.roll.measured", { unit: t(`mfg.unit.${roll.unit}`) })}
            type="number"
            min={0}
            step="0.0001"
            value={measured}
            onChange={(e) => setMeasured(e.target.value)}
          />
        ) : null}
        {mode !== "release" ? <Input label={t("mfg.roll.reason")} value={reason} onChange={(e) => setReason(e.target.value)} /> : null}
      </div>
    </Modal>
  );
}
