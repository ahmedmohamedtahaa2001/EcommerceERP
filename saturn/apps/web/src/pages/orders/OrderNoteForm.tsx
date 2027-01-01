import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { addOrderNote } from "../../lib/api/orders";
import { problemMessage } from "../../lib/api/problem-message";
import { useT } from "../../lib/i18n";
import { Button, Input, useToast } from "../../components/ui";

/** A note for the team on this order's history. The customer never sees it. */
export function OrderNoteForm({ orderId }: { orderId: string }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [note, setNote] = useState("");
  const add = useMutation({
    mutationFn: () => addOrderNote(orderId, note.trim()),
    onSuccess: () => { setNote(""); void qc.invalidateQueries({ queryKey: ["order-events", orderId] }); },
    onError: (e) => showToast("error", problemMessage(e, t("state.error"))),
  });
  return (
    <form className="mt-4 flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); if (note.trim() && !add.isPending) add.mutate(); }}>
      <Input label={t("orders.note.label")} hint={t("orders.note.hint")} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
      <Button type="submit" size="sm" variant="outlined" className="self-start" disabled={note.trim() === ""} loading={add.isPending}>{t("orders.note.add")}</Button>
    </form>
  );
}
