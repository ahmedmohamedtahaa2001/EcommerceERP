import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { attachBostaTracking, listBostaDeliveries, listUnmatchedOrders } from "../../lib/api/shipping";
import { problemMessage } from "../../lib/api/problem-message";
import { useT } from "../../lib/i18n";
import { formatDate } from "../../lib/format";
import { useCan } from "../../lib/auth/use-can";
import { resolveException, type ParcelOutcome } from "../../lib/api/orders";
import { Button, Card, EmptyState, ErrorState, Skeleton, Table, Tag, TD, TH, THead, TR, useToast } from "../../components/ui";
import { ResolveDialog } from "../exceptions/ResolveDialog";
import { BostaCheck } from "./BostaCheck";
import { looksWrong, ParcelMismatchDialog } from "../orders/ParcelMismatchDialog";

/**
 * Matching (Bosla comparison): both sides of the courier link — Bosta
 * deliveries that belong to no order, and orders "with the courier" that
 * have no tracking number — with a way to link them by hand.
 */
export function MatchingPanel({ canWrite }: { canWrite: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const unmatched = useQuery({ queryKey: ["unmatched-orders"], queryFn: ({ signal }) => listUnmatchedOrders(signal) });
  // Bosta's list comes from Bosta's API: keep it 5 minutes, refresh on demand.
  const deliveries = useQuery({
    queryKey: ["bosta-deliveries"],
    queryFn: ({ signal }) => listBostaDeliveries(1, signal),
    retry: false,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  });
  const canShip = useCan("shipments:write");
  const [deciding, setDeciding] = useState<string | null>(null);
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [doubt, setDoubt] = useState<{ orderId: string; tn: string; error: unknown } | null>(null);
  const attach = useMutation({
    mutationFn: ({ orderId, tn, sure }: { orderId: string; tn: string; sure?: boolean }) => attachBostaTracking(orderId, tn, sure),
    onSuccess: () => {
      setDoubt(null);
      void qc.invalidateQueries({ queryKey: ["unmatched-orders"] });
      void qc.invalidateQueries({ queryKey: ["bosta-deliveries"] });
      showToast("success", t("match.linked"));
    },
    onError: (error, { orderId, tn }) => (looksWrong(error) ? setDoubt({ orderId, tn, error }) : showToast("error", problemMessage(error, t("ship.error")))),
  });
  const record = useMutation({
    mutationFn: (v: { id: string; resolution: string; outcome?: ParcelOutcome | undefined }) => resolveException(v.id, v.resolution, v.outcome),
    onSuccess: () => {
      setDeciding(null);
      void qc.invalidateQueries({ queryKey: ["unmatched-orders"] });
      void qc.invalidateQueries({ queryKey: ["exceptions"] });
      showToast("success", t("outcome.saved"));
    },
    onError: (e) => showToast("error", problemMessage(e, t("inspect.error"))),
  });
  const orders = unmatched.data?.orders ?? [];
  const notLinked = (deliveries.data?.deliveries ?? []).filter((d) => !d.linked);

  return (
    <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <ParcelMismatchDialog error={doubt?.error ?? null} busy={attach.isPending} onClose={() => setDoubt(null)} onLink={() => { if (doubt) attach.mutate({ orderId: doubt.orderId, tn: doubt.tn, sure: true }); }} />
      <Card className="p-4">
        <h2 className="mb-1 font-semibold">{t("match.ordersTitle")}</h2>
        <p className="mb-3 text-caption text-ink-600">{t("match.ordersHint")}</p>
        {unmatched.isError && !unmatched.data ? (
          <ErrorState error={unmatched.error} onRetry={() => void unmatched.refetch()} />
        ) : unmatched.isLoading ? (
          <Skeleton className="h-40" />
        ) : orders.length === 0 ? (
          <EmptyState title={t("match.empty")} />
        ) : (
          <Table ariaLabel={t("match.ordersTitle")}>
            <THead><TR><TH>{t("ship.col.order")}</TH><TH>{t("match.col.placed")}</TH><TH>{t("match.col.number")}</TH><TH>{t("match.col.result")}</TH></TR></THead>
            <tbody>
              {orders.map((o) => {
                const other = (typed[o.orderId] ?? "").trim();
                return (
                  <TR key={o.orderId}>
                    <TD className="align-top"><Link className="whitespace-nowrap font-mono text-primary" to={`/orders/${o.orderId}`}>{o.orderNumber}</Link></TD>
                    <TD className="whitespace-nowrap align-top">{formatDate(o.placedAt, undefined, { year: "numeric", month: "short", day: "numeric" })}</TD>
                    <TD className="align-top">
                      {o.savedTrackingNumber ? (
                        <span className="block font-mono" dir="ltr">{o.savedTrackingNumber}</span>
                      ) : (
                        <span className="block text-ink-500">{t("match.noNumber")}</span>
                      )}
                      {o.savedCarrier ? <span className="block text-caption text-ink-600">{o.savedCarrier}</span> : null}
                      <input dir="ltr" inputMode="numeric" placeholder={t("match.other")} aria-label={t("match.trackingFor", { order: o.orderNumber })}
                        value={typed[o.orderId] ?? ""} onChange={(e) => setTyped((s) => ({ ...s, [o.orderId]: e.target.value }))}
                        className="mt-1.5 h-8 w-36 rounded border border-ink-300 bg-surface px-2 font-mono text-caption" />
                    </TD>
                    <TD className="align-top">
                      <div className="flex flex-col items-start gap-2">
                        <BostaCheck
                          key={other}
                          orderId={o.orderId}
                          trackingNumber={other || undefined}
                          linking={attach.isPending && attach.variables?.orderId === o.orderId}
                          onLink={canWrite ? (tn) => attach.mutate({ orderId: o.orderId, tn }) : undefined}
                        />
                        {o.recordedOutcome ? (
                          <Tag tone="neutral">{t("match.recorded", { outcome: t(`outcome.${o.recordedOutcome}`) })}</Tag>
                        ) : canWrite && canShip && o.exceptionId ? (
                          <Button size="sm" variant="ghost" onClick={() => setDeciding(o.exceptionId)}>{t("outcome.open")}</Button>
                        ) : null}
                      </div>
                    </TD>
                  </TR>
                );
              })}
            </tbody>
          </Table>
        )}
      </Card>
      <Card className="p-4">
        <div className="mb-1 flex items-center justify-between gap-2">
          <h2 className="font-semibold">{t("match.deliveriesTitle")}</h2>
          <Button size="sm" variant="outlined" disabled={deliveries.isFetching} onClick={() => void deliveries.refetch()}>
            {t("match.refresh")}
          </Button>
        </div>
        <p className="mb-3 text-caption text-ink-600">{t("match.deliveriesHint")}</p>
        {deliveries.isError ? (
          <p className="text-body2 text-ink-600">{problemMessage(deliveries.error, t("match.noBosta"))}</p>
        ) : deliveries.isLoading ? (
          <Skeleton className="h-40" />
        ) : notLinked.length === 0 ? (
          <EmptyState title={t("match.deliveriesEmpty")} />
        ) : (
          <Table ariaLabel={t("match.deliveriesTitle")}>
            <THead><TR><TH>{t("ship.col.tracking")}</TH><TH>{t("match.reference")}</TH><TH>{t("match.state")}</TH><TH /></TR></THead>
            <tbody>
              {notLinked.map((d) => (
                <TR key={d.trackingNumber}>
                  <TD className="font-mono" dir="ltr">{d.trackingNumber}</TD>
                  <TD>{d.businessReference ?? "—"}</TD>
                  <TD>{d.stateValue}</TD>
                  <TD>
                    {canWrite && d.orderId ? (
                      <Button size="sm" variant="outlined" disabled={attach.isPending}
                        onClick={() => attach.mutate({ orderId: d.orderId!, tn: d.trackingNumber })}>
                        {t("match.link")}
                      </Button>
                    ) : null}
                  </TD>
                </TR>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <ResolveDialog
        parcel
        open={deciding !== null}
        onClose={() => setDeciding(null)}
        resolving={record.isPending}
        onResolve={(resolution, outcome) => deciding && record.mutate({ id: deciding, resolution, outcome })}
      />
    </div>
  );
}
