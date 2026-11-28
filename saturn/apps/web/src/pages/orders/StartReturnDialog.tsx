import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { problemMessage } from "../../lib/api/problem-message";
import { STANDARD_RETURN_REASONS, createReturn } from "../../lib/api/returns";
import type { OrderLine } from "../../lib/api/orders";
import { useT } from "../../lib/i18n";
import { Button, Modal, Select, useToast } from "../../components/ui";

/**
 * Starts a return from an order (MR-01). Staff pick the lines and the
 * quantity of each, and one standard reason (MR-04). The server checks the
 * window, final-sale SKUs and quantities (MR-02).
 */
export function StartReturnDialog({
  open,
  onClose,
  orderId,
  lines,
}: {
  open: boolean;
  onClose: () => void;
  orderId: string;
  lines: OrderLine[];
}) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [reason, setReason] = useState<string>(STANDARD_RETURN_REASONS[0]);
  const [quantities, setQuantities] = useState<Record<string, number>>({});

  const selected = lines
    .map((line) => ({ orderLineId: line.id, quantity: quantities[line.id] ?? 0 }))
    .filter((l) => l.quantity > 0);

  const submit = useMutation({
    mutationFn: () =>
      createReturn({ orderId, reasonCode: reason, lines: selected }),
    onSuccess: () => {
      toast.showToast("success", t("returns.created"));
      setQuantities({});
      void queryClient.invalidateQueries({ queryKey: ["returns"] });
      onClose();
    },
    onError: (error) =>
      toast.showToast("error", problemMessage(error, t("returns.actionFailed"))),
  });

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t("returns.startTitle")}
      footer={
        <Button
          loading={submit.isPending}
          disabled={selected.length === 0}
          onClick={() => submit.mutate()}
        >
          {t("returns.startSubmit")}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <Select
          label={t("returns.col.reason")}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          options={STANDARD_RETURN_REASONS.map((r) => ({
            value: r,
            label: t(`returns.reason.${r}`),
          }))}
        />
        <ul className="flex flex-col gap-2">
          {lines.map((line) => (
            <li key={line.id} className="flex items-center justify-between gap-3">
              <span className="font-mono text-body2">{line.sku}</span>
              <input
                type="number"
                min={0}
                max={line.quantity}
                value={quantities[line.id] ?? 0}
                aria-label={line.sku}
                onChange={(e) =>
                  setQuantities((q) => ({
                    ...q,
                    [line.id]: Math.min(
                      line.quantity,
                      Math.max(0, Number(e.target.value) || 0),
                    ),
                  }))
                }
                className="h-9 w-20 rounded border border-ink-300 px-2"
              />
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}
