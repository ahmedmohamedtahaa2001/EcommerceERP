import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { useT } from "../../lib/i18n";
import { problemCode, problemMessage } from "../../lib/api/problem-message";
import { updateOrderAddress, updateOrderLines, type OrderDetail } from "../../lib/api/orders";
import { Button, Input, Modal } from "../../components/ui";
import { useToast } from "../../components/ui/Toast";

/** Order states whose address may change (the parcel has not left). Matches the API. */
export const ADDRESS_EDITABLE = ["pending", "validated", "on_hold", "confirmed", "allocated"];
/** Order states whose items may change (nothing reserved yet). Matches the API. */
export const ITEMS_EDITABLE = ["pending", "on_hold"];

function useOrderSaved(id: string, onDone: () => void) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  return {
    onSuccess: (detail: OrderDetail) => {
      // The edit reply has no next steps; an edit never changes the status,
      // so keep the ones on screen (the action buttons don't blink away).
      queryClient.setQueryData<OrderDetail>(["order", id], (previous) => {
        const nextStatuses = detail.nextStatuses ?? previous?.nextStatuses;
        const canStartReturn = detail.canStartReturn ?? previous?.canStartReturn;
        return {
          ...detail,
          ...(nextStatuses ? { nextStatuses } : {}),
          ...(canStartReturn !== undefined ? { canStartReturn } : {}),
        };
      });
      void queryClient.invalidateQueries({ queryKey: ["orders"] });
      toast.showToast("success", t(detail.order.sourceOrderName ? "orders.edit.savedShopify" : "orders.edit.saved"));
      onDone();
    },
    onError: (error: unknown) => {
      // Somebody was faster: show their version behind the dialog.
      if (problemCode(error) === "order-changed-meanwhile") void queryClient.invalidateQueries({ queryKey: ["order", id] });
      toast.showToast("error", problemMessage(error, t("state.error")));
    },
  };
}

/** Edit an order's delivery address. */
export function EditAddressDialog({ detail, open, onClose }: { detail: OrderDetail; open: boolean; onClose: () => void }) {
  const t = useT();
  const a = detail.address;
  const [line1, setLine1] = useState(a?.line1 ?? "");
  const [line2, setLine2] = useState(a?.line2 ?? "");
  const [city, setCity] = useState(a?.city ?? "");
  const [governorate, setGovernorate] = useState(a?.rawGovernorate ?? a?.governorateCode ?? "");
  // As opened: the page behind may refresh while the person types.
  const [seen] = useState(() => (a ? { line1: a.line1, line2: a.line2, city: a.city, governorate: a.rawGovernorate ?? a.governorateCode } : undefined));
  const id = detail.order.id;
  const mutation = useMutation({
    mutationFn: () =>
      updateOrderAddress(id, { line1, line2: line2 || null, city: city || null, governorate, ...(seen ? { seen } : {}) }),
    ...useOrderSaved(id, onClose),
  });
  const ready = line1.trim() !== "" && governorate.trim() !== "";
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t("orders.edit.addressTitle")}
      footer={
        <>
          <Button variant="outlined" onClick={onClose}>
            {t("action.cancel")}
          </Button>
          <Button disabled={!ready} loading={mutation.isPending} onClick={() => mutation.mutate()}>
            {t("action.save")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Input label={t("orders.edit.line1")} value={line1} onChange={(e) => setLine1(e.target.value)} required />
        <Input label={t("orders.edit.line2")} value={line2} onChange={(e) => setLine2(e.target.value)} />
        <Input label={t("orders.edit.city")} value={city} onChange={(e) => setCity(e.target.value)} />
        <Input
          label={t("orders.detail.governorate")}
          value={governorate}
          onChange={(e) => setGovernorate(e.target.value)}
          required
        />
        {detail.order.sourceOrderName ? (
          <p className="text-caption text-ink-500">{t("orders.edit.shopifyHint")}</p>
        ) : null}
      </div>
    </Modal>
  );
}

interface DraftLine {
  key: number;
  sku: string;
  quantity: string;
}

/** Edit an order's items: change quantities, remove a line, add a SKU. */
export function EditItemsDialog({ detail, open, onClose }: { detail: OrderDetail; open: boolean; onClose: () => void }) {
  const t = useT();
  const [lines, setLines] = useState<DraftLine[]>(() =>
    detail.lines.map((l, i) => ({ key: i, sku: l.sku, quantity: String(l.quantity) })),
  );
  const [next, setNext] = useState(detail.lines.length);
  const [seen] = useState(() => detail.lines.map((l) => ({ sku: l.sku, quantity: l.quantity })));
  const id = detail.order.id;
  const mutation = useMutation({
    mutationFn: () =>
      updateOrderLines(id, {
        lines: lines.map((l) => ({ sku: l.sku.trim(), quantity: Number(l.quantity) })),
        seen,
      }),
    ...useOrderSaved(id, onClose),
  });
  const set = (key: number, patch: Partial<DraftLine>) =>
    setLines((all) => all.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const ready =
    lines.length > 0 &&
    lines.every((l) => l.sku.trim() !== "" && Number.isInteger(Number(l.quantity)) && Number(l.quantity) >= 1);
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t("orders.edit.itemsTitle")}
      footer={
        <>
          <Button variant="outlined" onClick={onClose}>
            {t("action.cancel")}
          </Button>
          <Button disabled={!ready} loading={mutation.isPending} onClick={() => mutation.mutate()}>
            {t("action.save")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {lines.map((line) => (
          <div key={line.key} className="flex items-end gap-2">
            <div className="flex-1">
              <Input
                label={t("orders.detail.sku")}
                value={line.sku}
                dir="ltr"
                onChange={(e) => set(line.key, { sku: e.target.value })}
              />
            </div>
            <div className="w-24">
              <Input
                label={t("orders.detail.quantity")}
                type="number"
                min={1}
                value={line.quantity}
                onChange={(e) => set(line.key, { quantity: e.target.value })}
              />
            </div>
            <Button
              variant="ghost"
              aria-label={t("orders.edit.removeLine", { sku: line.sku })}
              onClick={() => setLines((all) => all.filter((l) => l.key !== line.key))}
            >
              {t("orders.edit.remove")}
            </Button>
          </div>
        ))}
        <div>
          <Button
            variant="text"
            onClick={() => {
              setLines((all) => [...all, { key: next, sku: "", quantity: "1" }]);
              setNext(next + 1);
            }}
          >
            {t("orders.edit.addLine")}
          </Button>
        </div>
        <p className="text-caption text-ink-500">
          {t(detail.order.sourceOrderName ? "orders.edit.itemsShopifyHint" : "orders.edit.itemsHint")}
        </p>
      </div>
    </Modal>
  );
}
