import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { listLocations } from "../../lib/api/inventory";
import { problemMessage } from "../../lib/api/problem-message";
import { DAMAGE_CAUSES, getReturn, INSPECTION_OUTCOMES, inspectReturn, type DamageCause, type InspectionOutcome } from "../../lib/api/returns";
import { formatNumber } from "../../lib/format";
import { useLocale, useT } from "../../lib/i18n";
import { Button, ErrorState, Modal, Select, Skeleton, useToast } from "../../components/ui";
import { openUnits } from "./inspection";

/**
 * What was found in a returned parcel, unit by unit. Only sellable units go
 * back to stock; every unit must be decided before saving.
 */
export function InspectReturnDialog({ returnId, orderNumber, onClose }: { returnId: string; orderNumber: string; onClose: () => void }) {
  const t = useT();
  const { locale } = useLocale();
  const toast = useToast();
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: ["return", returnId], queryFn: () => getReturn(returnId) });
  const locations = useQuery({ queryKey: ["locations"], queryFn: listLocations });
  const [counts, setCounts] = useState<Record<string, Partial<Record<InspectionOutcome, number>>>>({});
  // Who caused it, per line and outcome. Nothing is chosen beforehand: a default would make the figures wrong.
  const [causes, setCauses] = useState<Record<string, DamageCause | "">>({});
  const [chosen, setChosen] = useState("");
  const [note, setNote] = useState("");
  const [notRestocked, setNotRestocked] = useState(false);

  const places = locations.data?.locations ?? [];
  const locationId = chosen || (places.length === 1 ? places[0]!.id : "");
  const place = places.find((l) => l.id === locationId);
  const { lines, afterRepair } = query.data ? openUnits(query.data) : { lines: [], afterRepair: false };
  const outcomes = INSPECTION_OUTCOMES.filter((o) => !(afterRepair && o === "needs_repair"));

  const given = (lineId: string) => outcomes.reduce((sum, o) => sum + (counts[lineId]?.[o] ?? 0), 0);
  const results = lines.flatMap((l) =>
    outcomes
      .map((outcome) => ({ orderLineId: l.orderLineId, outcome, quantity: counts[l.orderLineId]?.[outcome] ?? 0 }))
      .filter((r) => r.quantity > 0)
      .map((r) => ({ ...r, locationId: r.outcome === "sellable" ? locationId : null, note: note.trim() || null, cause: causes[`${r.orderLineId}:${r.outcome}`] || null })),
  );
  const sellable = results.filter((r) => r.outcome === "sellable").reduce((s, r) => s + r.quantity, 0);
  const causeMissing = results.some((r) => (r.outcome === "damaged" || r.outcome === "rejected") && r.cause === null);
  const mustConfirm = sellable > 0 && query.data?.refundedInShopify === true;
  const complete = lines.length > 0 && lines.every((l) => given(l.orderLineId) === l.open);

  const save = useMutation({
    mutationFn: () => inspectReturn(returnId, results),
    onSuccess: (r) => {
      toast.showToast("success", t("inspect.saved", { n: formatNumber(r.restocked) }));
      void queryClient.invalidateQueries({ queryKey: ["returns"] });
      void queryClient.invalidateQueries({ queryKey: ["claims"] });
      void queryClient.invalidateQueries({ queryKey: ["return", returnId] });
      onClose();
    },
    onError: (error) => {
      toast.showToast("error", problemMessage(error, t("inspect.error")));
      void query.refetch();
    },
  });

  return (
    <Modal
      open
      onClose={onClose}
      title={t("inspect.title", { order: orderNumber })}
      footer={
        <Button loading={save.isPending} disabled={!complete || causeMissing || (sellable > 0 && !locationId) || (mustConfirm && !notRestocked)} onClick={() => save.mutate()}>
          {t("inspect.save")}
        </Button>
      }
    >
      {query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : query.isLoading ? (
        <Skeleton className="h-40" />
      ) : (
        <div className="flex flex-col gap-4">
          {afterRepair ? <p className="text-body2 text-ink-700">{t("inspect.afterRepair")}</p> : null}
          {lines.map((l) => {
            const left = l.open - given(l.orderLineId);
            const name = (locale === "ar" ? l.nameAr : l.nameEn) ?? l.sku ?? "—";
            return (
              <fieldset key={l.orderLineId} className="rounded-lg border border-ink-200 p-3">
                <legend className="px-1 text-body2 font-semibold text-ink-900">
                  {name} <span className="font-mono text-caption text-ink-600" dir="ltr">{l.sku}</span>
                </legend>
                <div className="grid grid-cols-2 gap-3">
                  {outcomes.map((o) => (
                    <label key={o} className="flex items-center justify-between gap-2 text-body2 text-ink-800">
                      {t(`inspect.${o}`)}
                      <input
                        type="number"
                        inputMode="numeric"
                        min={0}
                        max={l.open}
                        value={counts[l.orderLineId]?.[o] ?? ""}
                        onChange={(e) => {
                          const n = Math.max(0, Math.floor(Number(e.target.value) || 0));
                          setCounts((c) => ({ ...c, [l.orderLineId]: { ...c[l.orderLineId], [o]: n } }));
                        }}
                        className="h-9 w-16 rounded border border-ink-300 bg-surface px-2 text-center"
                      />
                    </label>
                  ))}
                </div>
                {(["damaged", "rejected"] as const).filter((o) => (counts[l.orderLineId]?.[o] ?? 0) > 0).map((o) => (
                  <div key={o} className="mt-3">
                    <Select
                      label={t("inspect.causeOf", { what: t(`inspect.${o}`) })}
                      value={causes[`${l.orderLineId}:${o}`] ?? ""}
                      onChange={(e) => setCauses((c) => ({ ...c, [`${l.orderLineId}:${o}`]: e.target.value as DamageCause | "" }))}
                      options={[{ value: "", label: t("inspect.chooseCause") }, ...DAMAGE_CAUSES.map((c) => ({ value: c, label: t(`inspect.cause.${c}`) }))]}
                    />
                  </div>
                ))}
                <p role="status" className={`mt-2 text-caption ${left < 0 ? "text-alert" : "text-ink-600"}`}>
                  {left < 0 ? t("inspect.tooMany", { n: formatNumber(-left) }) : t("inspect.left", { n: formatNumber(left) })}
                </p>
              </fieldset>
            );
          })}
          {sellable > 0 ? (
            <>
              <Select
                label={t("inspect.location")}
                value={locationId}
                onChange={(e) => setChosen(e.target.value)}
                options={[{ value: "", label: t("inspect.chooseLocation") }, ...places.map((l) => ({ value: l.id, label: l.name }))]}
              />
              {locations.isSuccess && places.length === 0 ? <p role="alert" className="text-caption text-alert">{t("inspect.noLocation")}</p> : null}
              {place?.code?.startsWith("SHOPIFY-") ? <p className="text-caption text-ink-600">{t("inspect.shopify")}</p> : null}
            </>
          ) : null}
          {mustConfirm ? (
            <label className="flex items-start gap-2 rounded-lg border border-alert p-3 text-body2 text-ink-900">
              <input type="checkbox" className="mt-1" checked={notRestocked} onChange={(e) => setNotRestocked(e.target.checked)} />
              {t("inspect.refunded")}
            </label>
          ) : null}
          <label className="flex flex-col gap-1 text-body2 text-ink-800">
            {t("inspect.note")}
            <textarea rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)}
              className="rounded-sm border border-ink-300 bg-surface px-3 py-2 text-body2 text-ink-900" />
          </label>
          {complete ? (
            <p className="text-body2 font-medium text-ink-900">
              {sellable > 0 ? t("inspect.summary", { n: formatNumber(sellable) }) : t("inspect.summaryNone")}
            </p>
          ) : null}
        </div>
      )}
    </Modal>
  );
}
