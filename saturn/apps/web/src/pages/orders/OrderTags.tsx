import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { changeOrderTag, createOrderTag, listOrderTags, tagOrders, tagsOfOrder, type OrderTag } from "../../lib/api/order-tags";
import { problemMessage } from "../../lib/api/problem-message";
import { useCan } from "../../lib/auth/use-can";
import { formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Button, Input, Modal, Tag, useToast, type TagTone } from "../../components/ui";

const TONES: readonly TagTone[] = ["neutral", "info", "success", "warning", "alert"];

/** The tags of an order as small chips. */
export function TagChips({ tags }: { tags: readonly { id: string; name: string; tone: string }[] | undefined }) {
  if (!tags || tags.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {tags.map((tag) => (
        <Tag key={tag.id} tone={tag.tone as TagTone} title={tag.name} className="max-w-40"><span className="truncate">{tag.name}</span></Tag>
      ))}
    </span>
  );
}

/** Tags of one order, with the button to change them. */
export function OrderTagsRow({ orderId }: { orderId: string }) {
  const t = useT();
  const canWrite = useCan("orders:write");
  const [open, setOpen] = useState(false);
  const q = useQuery({ queryKey: ["orders", "tags", orderId], queryFn: () => tagsOfOrder(orderId) });
  const tags = q.data?.tags ?? [];
  if (tags.length === 0 && !canWrite) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <TagChips tags={tags} />
      {canWrite ? <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>{t("orders.tags.edit")}</Button> : null}
      {open ? <OrderTagsDialog orderIds={[orderId]} on={tags.map((x) => x.id)} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

/**
 * Puts tags on the chosen orders or takes them off; each press is saved at
 * once. `on`: the tags a single order has now. Managers keep the list here too.
 */
export function OrderTagsDialog({ orderIds, on, onClose }: { orderIds: readonly string[]; on?: readonly string[]; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const canManage = useCan("users:write");
  const q = useQuery({ queryKey: ["order-tags"], queryFn: listOrderTags });
  const [managing, setManaging] = useState(false);
  const [name, setName] = useState("");
  const [tone, setTone] = useState<TagTone>("neutral");
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["order-tags"] });
    void qc.invalidateQueries({ queryKey: ["orders"] });
  };
  const onError = (e: unknown) => showToast("error", problemMessage(e, t("orders.tags.error")));
  const apply = useMutation({
    mutationFn: (a: { tag: OrderTag; remove: boolean }) => tagOrders(orderIds, a.remove ? { remove: [a.tag.id] } : { add: [a.tag.id] }),
    onSuccess: (r) => {
      showToast(r.missing > 0 ? "warning" : "success", r.missing > 0
        ? t("orders.tags.changedMissing", { n: formatNumber(r.changed), missing: formatNumber(r.missing) })
        : t("orders.tags.changed", { n: formatNumber(r.changed), total: formatNumber(orderIds.length) }));
      refresh();
    },
    onError,
  });
  const create = useMutation({ mutationFn: () => createOrderTag(name, tone), onSuccess: () => { setName(""); refresh(); }, onError });
  const change = useMutation({ mutationFn: (a: { id: string; archived: boolean }) => changeOrderTag(a.id, { archived: a.archived }), onSuccess: refresh, onError });
  const rename = useMutation({ mutationFn: (a: { id: string; name: string }) => changeOrderTag(a.id, { name: a.name }), onSuccess: refresh, onError });

  const all = q.data?.tags ?? [];
  const shown = managing ? all : all.filter((x) => !x.archived || (on?.includes(x.id) ?? false));
  const single = on !== undefined;

  return (
    <Modal open onClose={onClose} title={single ? t("orders.tags.title") : t("orders.tags.titleMany", { n: formatNumber(orderIds.length) })}>
      <div className="flex flex-col gap-3">
        <p className="text-caption text-ink-600">{t("orders.tags.hint")}</p>
        {q.isError ? <p className="text-body2 text-alert">{problemMessage(q.error, t("orders.tags.error"))}</p> : null}
        {q.isSuccess && shown.length === 0 ? <p className="text-body2 text-ink-600">{t(canManage ? "orders.tags.none" : "orders.tags.noneAsk")}</p> : null}
        <ul role="list" className="flex flex-col gap-1">
          {shown.map((tag) => {
            const has = on?.includes(tag.id) ?? false;
            return (
              <li key={tag.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md px-2 py-1.5 hover:bg-surface-hover">
                {managing ? (
                  <input defaultValue={tag.name} maxLength={40} aria-label={t("orders.tags.rename", { name: tag.name })}
                    onBlur={(e) => { if (e.target.value.trim() && e.target.value.trim() !== tag.name) rename.mutate({ id: tag.id, name: e.target.value }); }}
                    className="h-8 min-w-0 flex-1 rounded border border-ink-300 bg-surface px-2 text-body2" />
                ) : <Tag tone={tag.tone} className="max-w-56"><span className="truncate">{tag.name}</span></Tag>}
                <span className="flex items-center gap-1">
                  {managing ? (
                    <>
                      <span className="text-caption text-ink-600">{t("orders.tags.used", { n: formatNumber(tag.orders) })}</span>
                      <Button size="sm" variant="ghost" disabled={change.isPending} onClick={() => change.mutate({ id: tag.id, archived: !tag.archived })}>
                        {t(tag.archived ? "orders.tags.restore" : "orders.tags.archive")}
                      </Button>
                    </>
                  ) : (
                    <>
                      {!has && !tag.archived ? <Button size="sm" variant="outlined" disabled={apply.isPending} onClick={() => apply.mutate({ tag, remove: false })}>{t("orders.tags.add")}</Button> : null}
                      {has || !single ? <Button size="sm" variant="ghost" disabled={apply.isPending} onClick={() => apply.mutate({ tag, remove: true })}>{t("orders.tags.remove")}</Button> : null}
                    </>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
        {canManage ? (
          <div className="flex flex-col gap-3 border-t border-ink-200 pt-3">
            <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
              <Input label={t("orders.tags.new")} value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
              <label className="flex flex-col gap-1 text-caption font-semibold text-ink-600">
                {t("orders.tags.colour")}
                <select value={tone} onChange={(e) => setTone(e.target.value as TagTone)} className="h-10 rounded border border-ink-300 bg-surface px-2 text-body2 font-normal text-ink-900">
                  {TONES.map((x) => <option key={x} value={x}>{t(`orders.tags.tone.${x}`)}</option>)}
                </select>
              </label>
              <Button type="submit" variant="outlined" loading={create.isPending} disabled={!name.trim()}>{t("orders.tags.create")}</Button>
            </form>
            {all.length > 0 ? (
              <Button size="sm" variant="ghost" className="self-start" onClick={() => setManaging((v) => !v)}>
                {t(managing ? "orders.tags.manageDone" : "orders.tags.manage")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
