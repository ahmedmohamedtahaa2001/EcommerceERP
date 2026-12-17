import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";

import { Button, Card, ErrorState, PageHeader, Skeleton, StatCard, Table, TD, TH, THead, TR } from "../../components/ui";
import { getOverview, listManufacturingOrders } from "../../lib/api/manufacturing";
import { formatDate, formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { MoStatusTag, NewOrderModal, PriorityTag, useCan } from "./shared";

/** Factory overview: what is running, today's output, and work per department. */
export function ManufacturingOverviewPage() {
  const t = useT();
  const canPlan = useCan("manufacturing:write");
  const [creating, setCreating] = useState(false);
  const overview = useQuery({ queryKey: ["mfg-overview"], queryFn: getOverview, refetchInterval: 60_000 });
  const active = useQuery({ queryKey: ["mfg-orders", "active"], queryFn: () => listManufacturingOrders("active") });
  if (overview.isError) return <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />;
  const o = overview.data;
  return (
    <div className="space-y-6">
      <PageHeader
        title={t("mfg.overview.title")}
        description={t("mfg.overview.description")}
        actions={canPlan ? <Button onClick={() => setCreating(true)}>{t("mfg.order.new")}</Button> : undefined}
      />
      {!o ? (
        <Skeleton className="h-28" />
      ) : (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <StatCard label={t("mfg.kpi.activeOrders")} value={formatNumber(o.activeOrders)} hint={t("mfg.kpi.drafts", { count: formatNumber(o.draftOrders) })} />
          <StatCard label={t("mfg.kpi.piecesInProduction")} value={formatNumber(o.piecesInProduction)} />
          <StatCard
            label={t("mfg.kpi.goodToday")}
            value={formatNumber(o.goodToday)}
            hint={t("mfg.kpi.scrapToday", { count: formatNumber(o.scrapToday) })}
          />
          <StatCard label={t("mfg.kpi.finishedToday")} value={formatNumber(o.finishedToday)} />
          <StatCard label={t("mfg.kpi.openDemand")} value={formatNumber(o.openDemand)} />
          <StatCard label={t("mfg.kpi.late")} value={formatNumber(o.lateOrders)} tone={o.lateOrders > 0 ? "alert" : undefined} />
        </div>
      )}
      {o && o.departments.length > 0 ? (
        <Card className="p-0">
          <h2 className="px-4 pt-4 font-semibold">{t("mfg.overview.departments")}</h2>
          <Table ariaLabel={t("mfg.overview.departments")}>
            <THead>
              <TR>
                <TH>{t("mfg.department")}</TH>
                <TH>{t("mfg.jobStatus.ready")}</TH>
                <TH>{t("mfg.jobStatus.in_progress")}</TH>
                <TH>{t("mfg.jobStatus.waiting")}</TH>
              </TR>
            </THead>
            <tbody>
              {o.departments.map((d) => (
                <TR key={d.department}>
                  <TD>
                    <Link className="text-primary hover:underline" to={`/manufacturing/floor?department=${d.department}`}>
                      {t(`mfg.dept.${d.department}`)}
                    </Link>
                  </TD>
                  <TD>{formatNumber(d.ready)}</TD>
                  <TD>{formatNumber(d.inProgress)}</TD>
                  <TD>{formatNumber(d.waiting)}</TD>
                </TR>
              ))}
            </tbody>
          </Table>
        </Card>
      ) : null}
      <Card className="p-0">
        <div className="flex items-center justify-between px-4 pt-4">
          <h2 className="font-semibold">{t("mfg.overview.running")}</h2>
          <Link className="text-body-sm text-primary hover:underline" to="/manufacturing/orders">{t("mfg.overview.allOrders")}</Link>
        </div>
        {active.isLoading ? (
          <Skeleton className="m-4 h-20" />
        ) : (active.data?.orders ?? []).length === 0 ? (
          <p className="p-4 text-body-sm text-ink-600">{t("mfg.overview.nothingRunning")}</p>
        ) : (
          <Table ariaLabel={t("mfg.overview.running")}>
            <THead>
              <TR>
                <TH>{t("mfg.col.number")}</TH>
                <TH>{t("mfg.product")}</TH>
                <TH>{t("mfg.col.pieces")}</TH>
                <TH>{t("mfg.col.steps")}</TH>
                <TH>{t("mfg.plannedFinish")}</TH>
                <TH>{t("mfg.col.status")}</TH>
              </TR>
            </THead>
            <tbody>
              {active.data!.orders.map((mo) => (
                <TR key={mo.id}>
                  <TD>
                    <Link className="font-mono text-primary hover:underline" to={`/manufacturing/orders/${mo.id}`}>{mo.number}</Link>
                  </TD>
                  <TD>
                    {mo.productName} <PriorityTag priority={mo.priority} />
                  </TD>
                  <TD>{formatNumber(mo.plannedQty)}</TD>
                  <TD>{t("mfg.stepsDone", { done: formatNumber(mo.jobsDone), total: formatNumber(mo.jobsTotal) })}</TD>
                  <TD>{mo.plannedFinish ? formatDate(mo.plannedFinish) : "—"}</TD>
                  <TD><MoStatusTag status={mo.status} late={mo.late} /></TD>
                </TR>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {creating ? <NewOrderModal open onClose={() => setCreating(false)} /> : null}
    </div>
  );
}
