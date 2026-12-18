import { useQuery } from "@tanstack/react-query";

import { getModuleAnalytics, getSystemPerformance } from "../../lib/api/observability";
import { useT } from "../../lib/i18n";
import { formatMoney, formatNumber } from "../../lib/format";
import { Card, PageHeader, Skeleton, StatCard } from "../../components/ui";

const pct = (v: number | null) => (v === null ? "—" : `${formatNumber(Math.round(v * 1000) / 10)}%`);
const ms = (v: number | null) => (v === null ? "—" : `${formatNumber(v)} ms`);

/**
 * System performance and module analysis (observability). Request figures
 * are for this API process since its last restart; the rest is stored data.
 */
export function PerformancePage() {
  const t = useT();
  const perf = useQuery({ queryKey: ["system-performance"], queryFn: getSystemPerformance, refetchInterval: 30_000 });
  const mods = useQuery({ queryKey: ["module-analytics"], queryFn: getModuleAnalytics, refetchInterval: 60_000 });

  const p = perf.data;
  const m = mods.data;

  return (
    <div className="space-y-6">
      <PageHeader title={t("perf.title")} description={t("perf.description")} />

      {!p ? (
        <Skeleton className="h-32" />
      ) : (
        <>
          <div className="kpi-strip grid grid-cols-2 lg:grid-cols-4">
            <StatCard label={t("perf.requests")} value={formatNumber(p.requests.requests)} />
            <StatCard label={t("perf.errorRate")} value={pct(p.requests.errorRate)} />
            <StatCard label={t("perf.uptime")} value={`${formatNumber(Math.round(p.process.uptimeSeconds / 60))} min`} />
            <StatCard label={t("perf.dlq")} value={formatNumber(p.backlog.dlqOpen)} />
          </div>
          <Card className="p-0">
            <h2 className="p-4 font-semibold">{t("perf.routes")}</h2>
            {p.routes.length === 0 ? (
              <p className="p-4 text-ink-600">{t("perf.noRequests")}</p>
            ) : (
              <div className="overflow-x-auto"><table className="w-full text-start text-body2">
                <thead className="text-ink-600">
                  <tr>
                    <th className="p-3 text-start">{t("perf.col.route")}</th>
                    <th className="p-3 text-start">{t("perf.col.count")}</th>
                    <th className="p-3 text-start">{t("perf.col.errors")}</th>
                    <th className="p-3 text-start">{t("perf.col.p50")}</th>
                    <th className="p-3 text-start">{t("perf.col.p95")}</th>
                  </tr>
                </thead>
                <tbody>
                  {p.routes.map((r) => (
                    <tr key={r.route} className="border-t border-ink-100">
                      <td className="p-3 font-mono">{r.route}</td>
                      <td className="p-3">{formatNumber(r.count)}</td>
                      <td className="p-3">{pct(r.errorRate)}</td>
                      <td className="p-3">{ms(r.p50Ms)}</td>
                      <td className="p-3">{ms(r.p95Ms)}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
          </Card>
        </>
      )}

      {!m ? (
        <Skeleton className="h-64" />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Card className="space-y-2 p-4"><h3 className="font-semibold">{t("perf.mod.orders")}</h3><p>{t("perf.mod.total")}: {formatNumber(m.orders.total)}</p><p>{t("perf.mod.last24h")}: {formatNumber(m.orders.last24h)}</p></Card>
          <Card className="space-y-2 p-4"><h3 className="font-semibold">{t("perf.mod.inventory")}</h3><p>{t("perf.mod.onHand")}: {formatNumber(m.inventory.onHandUnits)}</p><p>{t("perf.mod.reserved")}: {formatNumber(m.inventory.reservedUnits)}</p></Card>
          <Card className="space-y-2 p-4"><h3 className="font-semibold">{t("perf.mod.returns")}</h3><p>{t("perf.mod.open")}: {formatNumber(m.returns.open)}</p><p>{t("perf.mod.refundsPending")}: {formatNumber(m.returns.refundsPendingApproval)}</p></Card>
          <Card className="space-y-2 p-4"><h3 className="font-semibold">{t("perf.mod.leads")}</h3><p>{t("perf.mod.open")}: {formatNumber(m.leads.open)}</p><p>{t("perf.mod.winRate")}: {pct(m.leads.winRate)}</p></Card>
          <Card className="space-y-2 p-4"><h3 className="font-semibold">{t("perf.mod.shipments")}</h3><p>{t("perf.mod.inTransit")}: {formatNumber(m.shipments.inTransit)}</p><p>{t("perf.mod.delivered")}: {formatNumber(m.shipments.delivered)}</p><p>{t("perf.mod.exceptions")}: {formatNumber(m.shipments.exceptions)}</p></Card>
          <Card className="space-y-2 p-4"><h3 className="font-semibold">{t("perf.mod.exceptions")}</h3><p>{t("perf.mod.open")}: {formatNumber(m.exceptions.open)}</p><p>{t("perf.mod.overdue")}: {formatNumber(m.exceptions.overdue)}</p></Card>
          <Card className="space-y-2 p-4"><h3 className="font-semibold">{t("perf.mod.cod")}</h3><p>{t("perf.mod.pendingCod")}: {formatMoney(m.cod.pendingCollectionMinor)}</p></Card>
          <Card className="space-y-2 p-4"><h3 className="font-semibold">{t("perf.mod.warehouse")}</h3><p>{t("perf.mod.openBatches")}: {formatNumber(m.warehouse.openPickBatches)}</p><p>{t("perf.mod.packed24")}: {formatNumber(m.warehouse.packedLast24h)}</p></Card>
          <Card className="space-y-2 p-4"><h3 className="font-semibold">{t("perf.mod.tickets")}</h3><p>{t("perf.mod.open")}: {formatNumber(m.tickets.open)}</p><p>{t("perf.mod.overdue")}: {formatNumber(m.tickets.overdue)}</p></Card>
          <Card className="space-y-2 p-4"><h3 className="font-semibold">{t("perf.health.lag")}</h3><p>{t("perf.health.outbox")}: {m.health.outboxLagSeconds.p95 === null ? "—" : `${formatNumber(m.health.outboxLagSeconds.p95)} s (p95)`}</p><p>{t("perf.health.webhook")}: {m.health.webhookLagSeconds.p95 === null ? "—" : `${formatNumber(m.health.webhookLagSeconds.p95)} s (p95)`}</p><p>{t("perf.health.pending")}: {formatNumber(m.health.pendingWebhooks)}</p></Card>
          <Card className="space-y-2 p-4"><h3 className="font-semibold">{t("perf.health.connectors")}</h3><p>Shopify: {formatNumber(m.health.connectors.shopify.active)} · {t("perf.mod.withError")}: {formatNumber(m.health.connectors.shopify.withTestError)}</p><p>Bosta: {formatNumber(m.health.connectors.bosta.active)} · {t("perf.mod.withError")}: {formatNumber(m.health.connectors.bosta.withSyncError)}</p></Card>
          <Card className="space-y-2 p-4"><h3 className="font-semibold">{t("perf.mod.backlog")}</h3><p>{t("perf.mod.outbox")}: {formatNumber(m.backlog.outboxUnpublished)}</p></Card>
          <Card className="space-y-2 p-4"><h3 className="font-semibold">{t("perf.mod.customers")}</h3><p>{t("perf.mod.total")}: {formatNumber(m.customers.total)}</p><p>{t("perf.mod.newCustomers")}: {formatNumber(m.customers.newLast30d)}</p><p>{t("perf.mod.repeatRate")}: {pct(m.customers.repeatRate)}</p></Card>
          <Card className="space-y-2 p-4"><h3 className="font-semibold">{t("perf.mod.products")}</h3><p>{t("perf.mod.total")}: {formatNumber(m.products.total)}</p><p>{t("perf.mod.variants")}: {formatNumber(m.products.variants)}</p><p>{t("perf.mod.noBarcode")}: {formatNumber(m.products.variantsWithoutBarcode)}</p></Card>
          <Card className="space-y-2 p-4"><h3 className="font-semibold">{t("perf.mod.suppliers")}</h3><p>{t("perf.mod.total")}: {formatNumber(m.suppliers.total)}</p><p>{t("perf.mod.poOpen")}: {formatNumber(m.suppliers.purchaseOrdersOpen)}</p><p>{t("perf.mod.overdue")}: {formatNumber(m.suppliers.purchaseOrdersOverdue)}</p><p>{t("perf.mod.poValue")}: {formatMoney(m.suppliers.openValueMinor)}</p></Card>
          <Card className="space-y-2 p-4"><h3 className="font-semibold">{t("perf.mod.settings")}</h3><p>{t("perf.mod.activeMembers")}: {formatNumber(m.settings.activeMembers)}</p><p>{t("perf.mod.inactiveMembers")}: {formatNumber(m.settings.inactiveMembers)}</p><p>{t("perf.mod.opSettings")}: {formatNumber(m.settings.operationsSettingsConfigured)}</p></Card>
          <Card className="space-y-2 p-4"><h3 className="font-semibold">{t("perf.mod.audit")}</h3><p>{t("perf.mod.last24h")}: {formatNumber(m.audit.last24h)}</p><p>{t("perf.mod.last7d")}: {formatNumber(m.audit.last7d)}</p><p>{t("perf.mod.actors7d")}: {formatNumber(m.audit.distinctActors7d)}</p></Card>
          <Card className="space-y-2 p-4"><h3 className="font-semibold">{t("perf.mod.integrations")}</h3><p>Shopify: {formatNumber(m.integrations.shopifyConnectionsActive)}</p><p>Bosta: {formatNumber(m.integrations.bostaConnectionsActive)} · {t("perf.mod.withError")}: {formatNumber(m.integrations.bostaConnectionsWithError)}</p><p>{t("perf.mod.webhooks")}: {formatNumber(m.integrations.webhookSubscriptions)}</p></Card>
        </div>
      )}
    </div>
  );
}
