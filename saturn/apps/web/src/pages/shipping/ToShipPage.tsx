import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { bulkCreateBosta, downloadBostaLabels, listToShip, type ToShipRow } from "../../lib/api/shipping";
import { listGovernorates } from "../../lib/api/meta";
import { problemMessage } from "../../lib/api/problem-message";
import { useSession } from "../../lib/auth/store";
import { useLocale, useT } from "../../lib/i18n";
import { formatDayAndTime, formatMoney, formatNumber, formatPhone, formatRelative } from "../../lib/format";
import { Button, Card, EmptyState, PageHeader, Skeleton, Table, Tabs, TD, TH, THead, TR, useToast, ErrorState } from "../../components/ui";
import { MatchingPanel } from "./MatchingPanel";
import { UnclearParcel } from "./UnclearParcel";

const MAX_LABELS = 50;

/**
 * To ship (Bosla comparison): confirmed orders in one list — select many,
 * create their Bosta deliveries in one click, then print all their labels
 * as one PDF. Orders that already have a delivery show its tracking number.
 */
export function ToShipPage() {
  const t = useT();
  const { locale } = useLocale();
  const { session } = useSession();
  const canWrite = session?.user.permissions?.includes("orders:write") ?? false;
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "matching" ? "matching" : "queue";
  const list = useQuery({ queryKey: ["to-ship"], queryFn: listToShip });
  const govs = useQuery({ queryKey: ["governorates"], queryFn: listGovernorates, staleTime: Infinity });
  const rows = list.data?.orders ?? [];
  const chosen = rows.filter((r) => selected.has(r.orderId));
  const withoutDelivery = chosen.filter((r) => !r.trackingNumber && !r.unclearSince);
  const printable = chosen.filter((r) => r.trackingNumber);

  const create = useMutation({
    mutationFn: () => bulkCreateBosta(withoutDelivery.map((r) => r.orderId)),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["to-ship"] });
      void qc.invalidateQueries({ queryKey: ["attention"] });
      const ok = r.results.filter((x) => x.ok).length;
      const failed = r.results.filter((x) => !x.ok);
      showToast(failed.length ? "warning" : "success", t("ship.created", { ok: formatNumber(ok), failed: formatNumber(failed.length) }));
      for (const f of failed.slice(0, 3)) {
        const order = rows.find((x) => x.orderId === f.orderId)?.orderNumber ?? "";
        showToast("error", `${order}: ${f.error ?? ""}`);
      }
    },
    onError: (e) => showToast("error", problemMessage(e, t("ship.error"))),
  });
  const labels = useMutation({
    mutationFn: () => downloadBostaLabels(printable.slice(0, MAX_LABELS).map((r) => r.trackingNumber!), locale),
    onSuccess: ({ blob }) => {
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank", "noopener");
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
    onError: (e) => showToast("error", problemMessage(e, t("ship.error"))),
  });

  const govName = (r: ToShipRow) => {
    const g = govs.data?.governorates.find((x) => x.code === r.governorateCode);
    return g ? (locale === "ar" ? g.nameAr : g.nameEn) : (r.city ?? "—");
  };
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.orderId));

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("ship.title")}
        description={t("ship.description")}
        actions={
          canWrite ? (
            <>
              <Button disabled={withoutDelivery.length === 0 || create.isPending} onClick={() => create.mutate()}>
                {create.isPending ? t("ship.creating") : t("ship.create", { n: formatNumber(withoutDelivery.length) })}
              </Button>
              <Button variant="outlined" disabled={printable.length === 0 || labels.isPending} onClick={() => labels.mutate()}>
                {t("ship.labels", { n: formatNumber(Math.min(printable.length, MAX_LABELS)) })}
              </Button>
            </>
          ) : null
        }
      />
      <Tabs
        value={tab}
        onChange={(v) => setParams(v === "matching" ? { tab: v } : {}, { replace: true })}
        items={[
          { id: "queue", label: t("ship.tab.queue") },
          { id: "matching", label: t("ship.tab.matching") },
        ]}
      />
      {tab === "matching" ? <MatchingPanel canWrite={canWrite} /> : (
      <Card className="p-0">
        {list.isError && list.data === undefined ? (
<ErrorState error={list.error} onRetry={() => void list.refetch()} />
) : list.isLoading ? (
          <Skeleton className="m-4 h-40" />
        ) : rows.length === 0 ? (
          <EmptyState title={t("ship.empty")} description={t("ship.emptyHint")} />
        ) : (
          <Table ariaLabel={t("ship.title")}>
            <THead>
              <TR>
                {canWrite ? (
                  <TH className="w-10">
                    <input type="checkbox" aria-label={t("ship.selectAll")} checked={allSelected}
                      onChange={() => setSelected(allSelected ? new Set() : new Set(rows.map((r) => r.orderId)))} />
                  </TH>
                ) : null}
                <TH>{t("ship.col.order")}</TH>
                <TH>{t("ship.col.customer")}</TH>
                <TH>{t("ship.col.governorate")}</TH>
                <TH>{t("ship.col.cod")}</TH>
                <TH>{t("ship.col.items")}</TH>
                <TH>{t("ship.col.waiting")}</TH>
                <TH>{t("ship.col.tracking")}</TH>
              </TR>
            </THead>
            <tbody>
              {rows.map((r) => (
                <TR key={r.orderId}>
                  {canWrite ? (
                    <TD>
                      <input type="checkbox" aria-label={t("ship.select", { order: r.orderNumber })}
                        checked={selected.has(r.orderId)}
                        onChange={() => setSelected((s) => {
                          const next = new Set(s);
                          if (next.has(r.orderId)) next.delete(r.orderId); else next.add(r.orderId);
                          return next;
                        })} />
                    </TD>
                  ) : null}
                  <TD>
                    <Link className="font-mono text-primary hover:underline" to={`/orders/${encodeURIComponent(r.orderId)}`}>
                      {r.orderNumber}
                    </Link>
                  </TD>
                  <TD>
                    <div>{r.customerName ?? "—"}</div>
                    <span dir="ltr" className="font-mono text-caption text-ink-600">{r.phone ? formatPhone(r.phone) : null}</span>
                  </TD>
                  <TD>
                    {govName(r)}
                    {r.addressProblems.length > 0 ? (
                      <div className="text-caption text-warning" title={r.addressProblems.map((p) => t(`call.address.${p}`)).join(" · ")}>{t("ship.addressWeak")}</div>
                    ) : null}
                  </TD>
                  <TD>
                    {formatMoney(r.codMinor, r.currency)}
                    {r.prepaidMinor > 0 ? (
                      <div className="text-caption text-ink-600">{t("ship.deposit", { total: formatMoney(r.totalMinor, r.currency), paid: formatMoney(r.prepaidMinor, r.currency) })}</div>
                    ) : null}
                  </TD>
                  <TD>{formatNumber(r.items)}</TD>
                  <TD className="whitespace-nowrap"><time dateTime={r.createdAt} title={formatRelative(r.createdAt)}>{t("orders.placedAt", formatDayAndTime(r.createdAt))}</time></TD>
                  <TD>
                    {r.trackingNumber ? (
                      <span dir="ltr" className="font-mono text-success">{r.trackingNumber}</span>
                    ) : null}
                    {r.unclearSince || r.shopifyNumber ? (
                      <UnclearParcel row={r} />
                    ) : r.trackingNumber ? null : (
                      <span className="text-caption text-ink-500">{t("ship.noDelivery")}</span>
                    )}
                  </TD>
                </TR>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      )}
    </div>
  );
}
