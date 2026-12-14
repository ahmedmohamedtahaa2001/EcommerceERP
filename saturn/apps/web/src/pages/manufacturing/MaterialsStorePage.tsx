import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  PageHeader,
  SearchBar,
  Skeleton,
  Table,
  TD,
  TH,
  THead,
  TR,
  Tabs,
} from "../../components/ui";
import { listMaterials, listRolls, type FabricRoll, type Material } from "../../lib/api/manufacturing";
import { formatDate, formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { ReceiveMaterialModal, RollModal, RollStatusTag } from "./MaterialDialogs";
import { useCan } from "./shared";

type RollFilter = "open" | "available" | "quarantined" | "finished";

/**
 * The materials store: what the factory has of each material, receiving
 * (fabric one roll at a time) and the rolls themselves. Materials are SATURN
 * inventory items and never part of the Shopify store.
 */
export function MaterialsStorePage() {
  const t = useT();
  const canMove = useCan("manufacturing:materials");
  const [tab, setTab] = useState<"materials" | "rolls">("materials");
  const [receiving, setReceiving] = useState<Material | null>(null);
  const [rollFilter, setRollFilter] = useState<RollFilter>("open");
  const [search, setSearch] = useState("");
  const [rollAction, setRollAction] = useState<{ roll: FabricRoll; mode: "hold" | "release" | "measure" } | null>(null);
  const materials = useQuery({ queryKey: ["mfg-materials"], queryFn: listMaterials });
  const rolls = useQuery({
    queryKey: ["mfg-rolls", "all", rollFilter, search],
    queryFn: () => listRolls({ status: rollFilter, ...(search.trim() ? { search: search.trim() } : {}) }),
    enabled: tab === "rolls",
  });
  const active = (materials.data?.materials ?? []).filter((m) => m.active);

  return (
    <div className="space-y-6">
      <PageHeader title={t("mfg.store.title")} description={t("mfg.store.description")} />
      <Tabs
        value={tab}
        onChange={(v) => setTab(v as typeof tab)}
        items={[
          { id: "materials", label: t("mfg.store.materials") },
          { id: "rolls", label: t("mfg.store.rolls") },
        ]}
      />
      {tab === "materials" ? (
        materials.isError ? (
          <ErrorState error={materials.error} onRetry={() => void materials.refetch()} />
        ) : materials.isLoading ? (
          <Skeleton className="h-40" />
        ) : active.length === 0 ? (
          <EmptyState title={t("mfg.setup.noMaterials")} description={t("mfg.store.noMaterialsHint")} />
        ) : (
          <Card className="p-0">
            <Table ariaLabel={t("mfg.store.materials")}>
              <THead>
                <TR>
                  <TH>{t("mfg.material")}</TH>
                  <TH>{t("mfg.setup.category")}</TH>
                  <TH>{t("mfg.store.onHand")}</TH>
                  <TH>{t("mfg.store.available")}</TH>
                  <TH />
                </TR>
              </THead>
              <tbody>
                {active.map((m) => (
                  <TR key={m.id}>
                    <TD>
                      {m.name} <span className="font-mono text-caption text-ink-500">{m.sku ?? m.code}</span>
                      {m.tracksRolls ? <div className="text-caption text-ink-500">{t("mfg.store.keptAsRolls")}</div> : null}
                    </TD>
                    <TD>{t(`mfg.category.${m.category}`)}</TD>
                    <TD>
                      {formatNumber(m.onHand)} {t(`mfg.unit.${m.unit}`)}
                    </TD>
                    <TD>
                      {formatNumber(m.available)} {t(`mfg.unit.${m.unit}`)}
                    </TD>
                    <TD>
                      {canMove ? (
                        <Button size="sm" variant="outlined" onClick={() => setReceiving(m)}>
                          {m.tracksRolls ? t("mfg.store.receiveRoll") : t("mfg.store.receive")}
                        </Button>
                      ) : null}
                    </TD>
                  </TR>
                ))}
              </tbody>
            </Table>
            <p className="px-4 pb-4 text-caption text-ink-600">{t("mfg.store.neverShopify")}</p>
          </Card>
        )
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            {(["open", "available", "quarantined", "finished"] as const).map((f) => (
              <Button key={f} size="sm" variant={rollFilter === f ? "primary" : "outlined"} onClick={() => setRollFilter(f)}>
                {t(`mfg.roll.filter.${f}`)}
              </Button>
            ))}
            <div className="min-w-[220px] flex-1">
              <SearchBar value={search} onChange={setSearch} placeholder={t("mfg.roll.search")} />
            </div>
          </div>
          {rolls.isError ? (
            <ErrorState error={rolls.error} onRetry={() => void rolls.refetch()} />
          ) : rolls.isLoading ? (
            <Skeleton className="h-40" />
          ) : (rolls.data?.rolls ?? []).length === 0 ? (
            <EmptyState title={t("mfg.roll.empty")} description={t("mfg.roll.emptyHint")} />
          ) : (
            <Card className="p-0">
              <Table ariaLabel={t("mfg.store.rolls")}>
                <THead>
                  <TR>
                    <TH>{t("mfg.roll.roll")}</TH>
                    <TH>{t("mfg.material")}</TH>
                    <TH>{t("mfg.roll.dyeLot")}</TH>
                    <TH>{t("mfg.roll.left")}</TH>
                    <TH>{t("mfg.store.location")}</TH>
                    <TH>{t("mfg.col.status")}</TH>
                    <TH />
                  </TR>
                </THead>
                <tbody>
                  {(rolls.data?.rolls ?? []).map((r) => (
                    <TR key={r.id}>
                      <TD className="whitespace-nowrap font-mono">
                        {r.rollCode}
                        <div className="font-sans text-caption text-ink-500">{formatDate(r.createdAt)}</div>
                      </TD>
                      <TD>{r.materialName}</TD>
                      <TD>
                        {r.dyeLot ?? "—"}
                        {r.shade || r.widthCm || r.gsm ? (
                          <div className="text-caption text-ink-500">
                            {[
                              r.shade,
                              r.widthCm ? t("mfg.roll.widthShort", { cm: formatNumber(r.widthCm) }) : null,
                              r.gsm ? t("mfg.roll.gsmShort", { gsm: formatNumber(r.gsm) }) : null,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </div>
                        ) : null}
                      </TD>
                      <TD>
                        {formatNumber(r.balance)} / {formatNumber(r.receivedQty)} {t(`mfg.unit.${r.unit}`)}
                      </TD>
                      <TD>{r.locationName ?? "—"}</TD>
                      <TD>
                        <RollStatusTag status={r.status} />
                      </TD>
                      <TD>
                        {canMove && r.status !== "finished" ? (
                          <div className="flex gap-1">
                            {r.status === "available" ? (
                              <Button size="sm" variant="text" onClick={() => setRollAction({ roll: r, mode: "hold" })}>
                                {t("mfg.roll.hold")}
                              </Button>
                            ) : (
                              <Button size="sm" variant="text" onClick={() => setRollAction({ roll: r, mode: "release" })}>
                                {t("mfg.roll.release")}
                              </Button>
                            )}
                            <Button size="sm" variant="text" onClick={() => setRollAction({ roll: r, mode: "measure" })}>
                              {t("mfg.roll.measure")}
                            </Button>
                          </div>
                        ) : null}
                      </TD>
                    </TR>
                  ))}
                </tbody>
              </Table>
            </Card>
          )}
        </div>
      )}
      {receiving ? <ReceiveMaterialModal material={receiving} onClose={() => setReceiving(null)} /> : null}
      {rollAction ? <RollModal roll={rollAction.roll} mode={rollAction.mode} onClose={() => setRollAction(null)} /> : null}
    </div>
  );
}
