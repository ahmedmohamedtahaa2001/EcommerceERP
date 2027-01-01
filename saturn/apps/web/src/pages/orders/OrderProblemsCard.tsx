import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { getOrderSync, matchStoreItem, type OrderDetail, type OrderRelated } from "../../lib/api/orders";
import { problemMessage } from "../../lib/api/problem-message";
import { useCan } from "../../lib/auth/use-can";
import { formatNumber, formatRelative } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Button, Card, Modal, useToast } from "../../components/ui";
import { storeItemName, type StoreItem } from "./order-lines";
import { VariantChoice, type ChosenVariant } from "./VariantChoice";

/** Problems with something to add about what SATURN did and what is left to do. */
const HINTS = new Set(["SHOPIFY_ITEMS_DIFFER", "SHOPIFY_ADDRESS_CHANGED", "SHOPIFY_PHONE_CHANGED"]);

/** What stands in this order's way, and the product to choose for an item the store sent and SATURN doesn't know. */
export function OrderProblemsCard({ detail, problems }: { detail: OrderDetail; problems: OrderRelated["problems"] }) {
  const t = useT();
  const canMatch = useCan("products:write");
  const [matching, setMatching] = useState<StoreItem | null>(null);
  const waiting = detail.order.status === "pending" || detail.order.status === "on_hold";
  const sync = useQuery({ queryKey: ["order-sync", detail.order.id], queryFn: () => getOrderSync(detail.order.id) });
  // Only items still on the order under their stand-in. The store tells the sizes apart where the SKU doesn't.
  const unknown = waiting && detail.lines.some((l) => l.product?.unknown)
    ? (sync.data?.sync?.items ?? []).filter((i) => !i.matchedTo && detail.lines.some((l) => l.product?.unknown && l.sku === i.sku)) : [];
  if (problems.length === 0 && unknown.length === 0) return null;
  const reason = (code: string) => { const label = t(`reason.${code}`); return label === `reason.${code}` ? code : label; };
  return (
    <Card variant="alert" className="p-4 ps-5" role="status">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-subtitle2 font-semibold text-ink-900">{t("orders.problems.title")}</h2>
        {problems.length > 0 ? <Link to="/exceptions" className="text-caption text-primary hover:underline">{t("orders.problems.all")}</Link> : null}
      </div>
      <ul className="mt-2 flex flex-col gap-2">
        {problems.map((p) => (
          <li key={p.id}>
            <p className="font-semibold text-ink-900">{reason(p.reasonCode)}</p>
            <p className="text-caption text-ink-600">
              {[formatRelative(p.since), p.ownerName ?? t("exceptions.noOwner"), p.waitingFor ? t(`exceptions.waiting.${p.waitingFor}`) : null].filter(Boolean).join(" · ")}
            </p>
            {HINTS.has(p.reasonCode) ? <p className="text-caption text-ink-700">{t(`orders.problems.hint.${p.reasonCode}`)}</p> : null}
          </li>
        ))}
        {unknown.map((i) => (
          <li key={`${i.sku} ${i.item}`} className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0">
              <span className="block font-semibold text-ink-900" dir="auto">{t("orders.match.unknown", { item: storeItemName(i) })}</span>
              {i.sku.startsWith("NOSKU-") ? null : <span className="block font-mono text-caption text-ink-600" dir="ltr">{i.sku}</span>}
              {canMatch ? null : <span className="block text-caption text-ink-700">{t("orders.match.ask")}</span>}
            </span>
            {canMatch ? <Button size="sm" onClick={() => setMatching(i)}>{t("orders.match.choose")}</Button> : null}
          </li>
        ))}
      </ul>
      {matching ? <MatchDialog item={matching} orderId={detail.order.id} onClose={() => setMatching(null)} /> : null}
    </Card>
  );
}

/** Which product a store item is; also to correct what was said before. */
export function MatchDialog({ item, orderId, onClose }: { item: StoreItem; orderId: string; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [chosen, setChosen] = useState<ChosenVariant | null>(null);
  const match = useMutation({
    mutationFn: () => matchStoreItem(orderId, { sku: item.sku, item: item.item }, chosen!.id),
    onSuccess: (r) => {
      const others = r.orders.filter((o) => o.id !== orderId).length;
      if (!r.orders.some((o) => o.id === orderId)) showToast("warning", t("orders.match.notHere"));
      else showToast("success", others > 0 ? t("orders.match.doneMore", { n: formatNumber(others) }) : t("orders.match.done"));
      for (const key of ["order", "order-events", "order-related", "order-sync", "orders"]) void qc.invalidateQueries({ queryKey: [key] });
      onClose();
    },
    onError: (e) => showToast("error", problemMessage(e, t("state.error"))),
  });
  return (
    <Modal open onClose={onClose} title={t("orders.match.title")} footer={(
      <>
        <Button variant="ghost" onClick={onClose}>{t("action.cancel")}</Button>
        <Button disabled={!chosen} loading={match.isPending} onClick={() => match.mutate()}>{t("orders.match.save")}</Button>
      </>
    )}>
      <div className="flex flex-col gap-3">
        <p className="text-body2 text-ink-700">{t("orders.match.store")}{" "}
          <bdi className="font-semibold text-ink-900">{storeItemName(item)}</bdi>{" "}
          {item.sku.startsWith("NOSKU-") ? null : <bdi className="font-mono text-caption">({item.sku})</bdi>}
        </p>
        {chosen ? (
          <div className="flex items-center justify-between gap-2 rounded border border-primary p-3">
            <span><span className="block font-semibold text-ink-900" dir="auto">{chosen.name}</span><span className="font-mono text-caption text-ink-600" dir="ltr">{chosen.sku}</span></span>
            <Button size="sm" variant="text" onClick={() => setChosen(null)}>{t("productPicker.change")}</Button>
          </div>
        ) : <VariantChoice label={t("orders.match.in")} onChoose={setChosen} />}
        <p className="text-caption text-ink-600">{t("orders.match.effect")}</p>
      </div>
    </Modal>
  );
}
