import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { decideOrderEdit, getOrderSync, type OrderSync } from "../../lib/api/orders";
import { problemMessage } from "../../lib/api/problem-message";
import { useCan } from "../../lib/auth/use-can";
import { formatRelative } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Button, Card, ConfirmDialog, ErrorState, Tag, useToast } from "../../components/ui";

import { MatchDialog } from "./OrderProblemsCard";
import { storeItemName, type StoreItem } from "./order-lines";

type Edit = OrderSync["edits"][number];

/** An imported order and its store: what the store says, and our edits that have not reached it. */
export function OrderStoreCard({ orderId }: { orderId: string }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const canWrite = useCan("orders:write");
  const canMatch = useCan("products:write");
  const [matching, setMatching] = useState<StoreItem | null>(null);
  const [asking, setAsking] = useState<{ edit: Edit; decision: "send" | "drop" } | null>(null);
  const q = useQuery({
    queryKey: ["order-sync", orderId], queryFn: () => getOrderSync(orderId),
    // An edit on its way usually arrives within seconds.
    refetchInterval: (x) => (x.state.data?.sync?.edits.some((e) => e.status === "pending") ? 10_000 : false),
  });
  const decide = useMutation({
    mutationFn: (a: { edit: Edit; decision: "send" | "drop" }) => decideOrderEdit(orderId, a.edit.id, a.decision),
    onSuccess: (_r, a) => showToast("success", t(`orders.store.${a.decision}Done`)),
    onError: (e) => showToast("error", problemMessage(e, t("state.error"))),
    onSettled: () => { setAsking(null); void qc.invalidateQueries({ queryKey: ["order-sync", orderId] }); },
  });
  if (q.isError) return <Card className="p-6"><ErrorState error={q.error} onRetry={() => void q.refetch()} /></Card>;
  const s = q.data?.sync;
  if (!s) return null;
  const word = (prefix: string, value: string) => { const key = `${prefix}.${value}`; const label = t(key); return label === key ? value : label; };
  return (
    <Card className="p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-subtitle2 font-semibold text-ink-900">{t("orders.store.title")}</h2>
        {s.edits.length === 0 && !s.statusError ? <Tag tone="success">{t("orders.store.same")}</Tag> : null}
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {([
          ["store", s.shop ? <bdi key="s">{s.shop.replace(".myshopify.com", "")}</bdi> : "—"],
          ["status", s.storeStatus ? word("orders.store.state", s.storeStatus) : "—"],
          ["payment", s.storePayment ? word("orders.filter.fin", s.storePayment) : "—"],
          ["read", s.readAt ? formatRelative(s.readAt) : "—"],
        ] as const).map(([key, value]) => (
          <div key={key} className="min-w-0"><dt className="text-caption font-semibold text-ink-500">{t(`orders.store.${key}`)}</dt><dd className="break-words text-body2 text-ink-900">{value}</dd></div>
        ))}
      </dl>
      {s.statusError ? <p className="mt-3 rounded border border-warning p-3 text-body2 text-ink-800"><span className="font-semibold">{t("orders.store.refused")}</span> <bdi>{s.statusError}</bdi></p> : null}
      {s.edits.length > 0 ? (
        <ul className="mt-3 flex flex-col gap-2">
          {s.edits.map((e) => (
            <li key={e.id} className={`rounded border p-3 ${e.status === "failed" ? "border-warning" : "border-ink-200"}`}>
              <p className="font-semibold text-ink-900">{t(`orders.store.edit.${e.what}`)}: {t(e.changedInStore ? "orders.store.both" : e.status === "failed" ? "orders.store.failed" : "orders.store.waiting")}</p>
              <p className="text-caption text-ink-700">
                {t(e.changedInStore ? "orders.store.bothHint" : e.status === "failed" ? "orders.store.failedHint" : e.attempts > 0 ? "orders.store.againHint" : "orders.store.waitingHint")}
              </p>
              {e.error && !e.changedInStore ? <p className="mt-1 break-words text-caption text-ink-600"><bdi>{e.error}</bdi></p> : null}
              {canWrite && e.status === "failed" ? (
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" variant="outlined" onClick={() => setAsking({ edit: e, decision: "send" })}>{t(e.changedInStore ? "orders.store.sendOurs" : "orders.store.sendAgain")}</Button>
                  {e.what === "order" ? null : <Button size="sm" variant="ghost" onClick={() => setAsking({ edit: e, decision: "drop" })}>{t("orders.store.keepTheirs")}</Button>}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {s.items.some((i) => i.matchedTo) ? (
        <ul className="mt-3 flex flex-col gap-1">
          {s.items.filter((i) => i.matchedTo).map((i) => (
            <li key={`${i.sku} ${i.item}`} className="flex flex-wrap items-center justify-between gap-2 text-body2 text-ink-800">
              <span>{t("orders.match.is", { item: storeItemName(i) })} <bdi className="font-mono text-caption">{i.matchedTo}</bdi></span>
              {canMatch ? <Button size="sm" variant="text" onClick={() => setMatching(i)}>{t("productPicker.change")}</Button> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {matching ? <MatchDialog item={matching} orderId={orderId} onClose={() => setMatching(null)} /> : null}
      <ConfirmDialog
        open={asking !== null}
        onClose={() => setAsking(null)}
        loading={decide.isPending}
        title={t(asking?.decision === "drop" ? "orders.store.keepTheirs" : asking?.edit.changedInStore ? "orders.store.sendOurs" : "orders.store.sendAgain")}
        body={t(asking?.decision === "drop" ? (asking.edit.what === "order_lines" ? "orders.store.dropItemsBody" : "orders.store.dropBody") : asking?.edit.changedInStore ? "orders.store.sendBody" : "orders.store.againBody")}
        confirmLabel={t(asking?.decision === "drop" ? "orders.store.keepTheirs" : "orders.store.sendIt")}
        onConfirm={() => { if (asking) decide.mutate(asking); }}
      />
    </Card>
  );
}
