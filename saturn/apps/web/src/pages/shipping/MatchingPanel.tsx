import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { attachBostaTracking, listBostaDeliveries, listUnmatchedOrders } from "../../lib/api/shipping";
import { problemMessage } from "../../lib/api/problem-message";
import { useT } from "../../lib/i18n";
import { formatRelative } from "../../lib/format";
import { Button, Card, EmptyState, Table, TD, TH, THead, TR, useToast } from "../../components/ui";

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
  const [typed, setTyped] = useState<Record<string, string>>({});
  const attach = useMutation({
    mutationFn: ({ orderId, tn }: { orderId: string; tn: string }) => attachBostaTracking(orderId, tn),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["unmatched-orders"] });
      void qc.invalidateQueries({ queryKey: ["bosta-deliveries"] });
      showToast("success", t("match.linked"));
    },
    onError: (e) => showToast("error", problemMessage(e, t("ship.error"))),
  });
  const notLinked = (deliveries.data?.deliveries ?? []).filter((d) => !d.linked);

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card className="p-4">
        <h2 className="mb-1 font-semibold">{t("match.ordersTitle")}</h2>
        <p className="mb-3 text-caption text-ink-600">{t("match.ordersHint")}</p>
        {(unmatched.data?.orders.length ?? 0) === 0 ? (
          <EmptyState title={t("match.allGood")} />
        ) : (
          <Table ariaLabel={t("match.ordersTitle")}>
            <THead><TR><TH>{t("ship.col.order")}</TH><TH>{t("match.since")}</TH><TH>{t("ship.col.tracking")}</TH></TR></THead>
            <tbody>
              {unmatched.data!.orders.map((o) => (
                <TR key={o.orderId}>
                  <TD><Link className="font-mono text-primary" to={`/orders/${o.orderId}`}>{o.orderNumber}</Link></TD>
                  <TD>{formatRelative(o.since)}</TD>
                  <TD>
                    {canWrite ? (
                      <form className="flex gap-1" onSubmit={(e) => {
                        e.preventDefault();
                        const tn = (typed[o.orderId] ?? "").trim();
                        if (tn) attach.mutate({ orderId: o.orderId, tn });
                      }}>
                        <input dir="ltr" aria-label={t("match.trackingFor", { order: o.orderNumber })}
                          value={typed[o.orderId] ?? ""} onChange={(e) => setTyped((s) => ({ ...s, [o.orderId]: e.target.value }))}
                          className="h-8 w-32 rounded border border-ink-300 px-2 font-mono" />
                        <Button size="sm" type="submit" disabled={attach.isPending}>{t("match.link")}</Button>
                      </form>
                    ) : "—"}
                  </TD>
                </TR>
              ))}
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
        ) : notLinked.length === 0 ? (
          <EmptyState title={t("match.allGood")} />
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
    </div>
  );
}
