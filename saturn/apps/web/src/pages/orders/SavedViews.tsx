import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { deleteOrderView, listOrderViews, saveOrderView, type OrderView } from "../../lib/api/order-tags";
import { problemMessage } from "../../lib/api/problem-message";
import { useCan } from "../../lib/auth/use-can";
import { useT } from "../../lib/i18n";
import { Button, Checkbox, Input, Modal, Tag, useToast } from "../../components/ui";

/** Named filters of the orders list: open one, save the current ones, delete. */
export function SavedViews({ query, onOpen }: { query: string; onOpen: (query: string) => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const canShare = useCan("users:write");
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [shared, setShared] = useState(false);
  const q = useQuery({ queryKey: ["order-views"], queryFn: listOrderViews, enabled: open });
  const views = q.data?.views ?? [];
  const refresh = () => void qc.invalidateQueries({ queryKey: ["order-views"] });
  const onError = (e: unknown) => showToast("error", problemMessage(e, t("orders.views.error")));
  const save = useMutation({
    mutationFn: () => saveOrderView({ name, query, shared }),
    onSuccess: () => { setName(""); setShared(false); showToast("success", t("orders.views.saved")); refresh(); },
    onError,
  });
  const remove = useMutation({ mutationFn: (view: OrderView) => deleteOrderView(view.id), onSuccess: refresh, onError });
  const searching = new URLSearchParams(query).has("q");

  return (
    <>
      <Button variant="outlined" onClick={() => setOpen(true)}>{t("orders.views.button")}</Button>
      <Modal open={open} onClose={() => setOpen(false)} title={t("orders.views.title")}>
        <div className="flex flex-col gap-3">
          {q.isError ? <p className="text-body2 text-alert">{problemMessage(q.error, t("orders.views.error"))}</p> : null}
          {q.isSuccess && views.length === 0 ? <p className="text-body2 text-ink-600">{t("orders.views.none")}</p> : null}
          <ul role="list" className="flex flex-col gap-1">
            {views.map((view) => (
              <li key={view.id} className="flex items-center justify-between gap-2">
                <button type="button" onClick={() => { onOpen(view.query); setOpen(false); }}
                  className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-2 text-start text-body2 font-medium text-ink-900 hover:bg-surface-hover focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
                  <span className="truncate">{view.name}</span>
                  {view.shared ? <Tag tone="info">{view.mine || !view.owner ? t("orders.views.shared") : t("orders.views.sharedBy", { name: view.owner })}</Tag> : null}
                </button>
                {view.mine || (view.shared && canShare) ? (
                  <Button size="sm" variant="ghost" disabled={remove.isPending} aria-label={t("orders.views.deleteOf", { name: view.name })} onClick={() => remove.mutate(view)}>{t("orders.views.delete")}</Button>
                ) : null}
              </li>
            ))}
          </ul>
          <form className="flex flex-col gap-2 border-t border-ink-200 pt-3" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
            <Input label={t("orders.views.name")} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
            {canShare ? <Checkbox label={t("orders.views.share")} checked={shared} onChange={setShared} /> : null}
            {searching ? <p className="text-caption text-ink-600">{t("orders.views.noSearch")}</p> : null}
            <Button type="submit" className="self-start" loading={save.isPending} disabled={!name.trim()}>{t("orders.views.save")}</Button>
          </form>
        </div>
      </Modal>
    </>
  );
}
