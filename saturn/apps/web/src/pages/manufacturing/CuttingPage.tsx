import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";

import { Button, Card, EmptyState, ErrorState, PageHeader, Skeleton, Table, TD, TH, THead, TR, Tabs, Tag } from "../../components/ui";
import { listLays, listMarkers, type LayStatus, type Marker } from "../../lib/api/manufacturing";
import { formatDate, formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { LayStatusTag, MarkerModal, RatioText } from "./CuttingDialogs";
import { useCan } from "./shared";

/**
 * The cutting room: lays waiting to be cut and those already cut (with their
 * bundle tickets), and the marker library (how each product is laid out).
 */
export function CuttingPage() {
  const t = useT();
  const canPlan = useCan("manufacturing:write");
  const [tab, setTab] = useState<"lays" | "markers">("lays");
  const [status, setStatus] = useState<LayStatus>("planned");
  const [editing, setEditing] = useState<Marker | "new" | null>(null);
  const lays = useQuery({ queryKey: ["mfg-lays", "all", status], queryFn: () => listLays({ status }), enabled: tab === "lays" });
  const markers = useQuery({ queryKey: ["mfg-markers", "all"], queryFn: () => listMarkers(), enabled: tab === "markers" });

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("mfg.cutting.title")}
        description={t("mfg.cutting.description")}
        actions={tab === "markers" && canPlan ? <Button onClick={() => setEditing("new")}>{t("mfg.marker.new")}</Button> : undefined}
      />
      <Tabs
        value={tab}
        onChange={(v) => setTab(v as typeof tab)}
        items={[
          { id: "lays", label: t("mfg.cutting.lays") },
          { id: "markers", label: t("mfg.cutting.markers") },
        ]}
      />
      {tab === "lays" ? (
        <>
          <Tabs
            value={status}
            onChange={(v) => setStatus(v as LayStatus)}
            items={(["planned", "cut", "cancelled"] as const).map((s) => ({ id: s, label: t(`mfg.lay.status.${s}`) }))}
          />
          {lays.isError ? (
            <ErrorState error={lays.error} onRetry={() => void lays.refetch()} />
          ) : lays.isLoading ? (
            <Skeleton className="h-40" />
          ) : (lays.data?.lays ?? []).length === 0 ? (
            <EmptyState title={t("mfg.cutting.noLays")} description={t("mfg.cutting.noLaysHint")} />
          ) : (
            <Card className="p-0">
              <Table ariaLabel={t("mfg.cutting.lays")}>
                <THead>
                  <TR>
                    <TH>{t("mfg.lay.lay")}</TH>
                    <TH>{t("mfg.marker.marker")}</TH>
                    <TH>{t("mfg.marker.ratio")}</TH>
                    <TH>{t("mfg.lay.plies")}</TH>
                    <TH>{t("mfg.lay.pieces")}</TH>
                    <TH>{t("mfg.lay.fabric")}</TH>
                    <TH>{t("mfg.col.when")}</TH>
                    <TH />
                  </TR>
                </THead>
                <tbody>
                  {(lays.data?.lays ?? []).map((l) => (
                    <TR key={l.id}>
                      <TD className="whitespace-nowrap">
                        <Link className="font-mono text-primary hover:underline" to={`/manufacturing/orders/${l.moId}`}>{l.number}</Link>
                      </TD>
                      <TD className="font-mono">{l.markerCode ?? "—"}</TD>
                      <TD className="text-caption"><RatioText ratios={l.ratios} /></TD>
                      <TD>{formatNumber(l.cutPlies ?? l.plannedPlies)}</TD>
                      <TD>{formatNumber(l.pieces ?? l.plannedPlies * l.ratios.reduce((s, r) => s + r.pieces, 0))}</TD>
                      <TD className="whitespace-nowrap">
                        {formatNumber(l.usedFabric ?? l.plannedFabric)} {t(`mfg.unit.${l.unit}`)}
                      </TD>
                      <TD>{formatDate(l.cutAt ?? l.createdAt)}</TD>
                      <TD>
                        {l.status === "cut" ? (
                          <Link className="whitespace-nowrap text-primary hover:underline" to={`/manufacturing/lays/${l.id}/tickets`}>
                            {t("mfg.lay.ticketsShort", { count: formatNumber(l.bundleCount) })}
                          </Link>
                        ) : (
                          <LayStatusTag status={l.status} />
                        )}
                      </TD>
                    </TR>
                  ))}
                </tbody>
              </Table>
            </Card>
          )}
        </>
      ) : markers.isError ? (
        <ErrorState error={markers.error} onRetry={() => void markers.refetch()} />
      ) : markers.isLoading ? (
        <Skeleton className="h-40" />
      ) : (markers.data?.markers ?? []).length === 0 ? (
        <EmptyState title={t("mfg.marker.none")} description={t("mfg.marker.noneHint")} />
      ) : (
        <Card className="p-0">
          <Table ariaLabel={t("mfg.cutting.markers")}>
            <THead>
              <TR>
                <TH>{t("mfg.code")}</TH>
                <TH>{t("mfg.product")}</TH>
                <TH>{t("mfg.marker.fabric")}</TH>
                <TH>{t("mfg.marker.ratio")}</TH>
                <TH>{t("mfg.marker.plyLengthShort")}</TH>
                <TH />
              </TR>
            </THead>
            <tbody>
              {(markers.data?.markers ?? []).map((m) => (
                <TR key={m.id}>
                  <TD className="whitespace-nowrap">
                    <span className="font-mono">{m.code}</span> {!m.active ? <Tag tone="neutral">{t("mfg.inactive")}</Tag> : null}
                    <div className="text-caption text-ink-500">{m.name}</div>
                  </TD>
                  <TD>{m.productName}</TD>
                  <TD>{m.materialName}</TD>
                  <TD className="text-caption"><RatioText ratios={m.ratios} /></TD>
                  <TD className="whitespace-nowrap">{formatNumber(m.plyLength)} {t(`mfg.unit.${m.unit}`)}</TD>
                  <TD>{canPlan ? <Button size="sm" variant="ghost" onClick={() => setEditing(m)}>{t("mfg.edit")}</Button> : null}</TD>
                </TR>
              ))}
            </tbody>
          </Table>
        </Card>
      )}
      {editing ? <MarkerModal marker={editing === "new" ? null : editing} onClose={() => setEditing(null)} /> : null}
    </div>
  );
}
