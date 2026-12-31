import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";

import { ProductPicker, type PickedProduct } from "../../../components/ProductPicker";
import { Button, Card, Drawer, EmptyState, ErrorState, Input, Select, Skeleton, Table, Tag, TD, TH, THead, TR, useToast } from "../../../components/ui";
import { listOfferAnswers, listOffers, saveOffer, type Offer, type OfferInput } from "../../../lib/api/flows";
import { listVariants } from "../../../lib/api/products";
import { problemMessage } from "../../../lib/api/problem-message";
import { formatMoney, formatNumber, formatPercent, formatRelative } from "../../../lib/format";
import { useLocale, useT } from "../../../lib/i18n";
import { formatMinorAsMajor, parseMajorToMinor } from "../../../lib/money";

const TONE = { sent: "info", accepted: "success", rejected: "neutral", no_response: "warning", too_late: "warning", not_eligible: "neutral" } as const;

export function OffersTab({ canManage }: { canManage: boolean }) {
  const t = useT();
  const list = useQuery({ queryKey: ["flow-offers"], queryFn: listOffers });
  const [editing, setEditing] = useState<Offer | "new" | null>(null);
  const [viewing, setViewing] = useState<Offer | null>(null);
  if (list.isError && !list.data) return <ErrorState error={list.error} onRetry={() => void list.refetch()} />;
  if (!list.data) return <Skeleton className="h-64" />;
  const { offers } = list.data;
  return (
    <Card className="p-0">
      <div className="flex flex-wrap items-start justify-between gap-3 p-4">
        <p className="max-w-3xl text-body2 text-ink-600">{t("fl.offers.hint")}</p>
        {canManage ? <Button onClick={() => setEditing("new")}>{t("fl.offers.new")}</Button> : null}
      </div>
      {offers.length === 0 ? <EmptyState title={t("fl.offers.none")} /> : (
        <Table ariaLabel={t("fl.tab.offers")}>
          <THead><TR><TH>{t("fl.offer")}</TH><TH>{t("fl.offers.whenHas")}</TH><TH>{t("fl.offers.price")}</TH><TH>{t("fl.offers.sent")}</TH><TH>{t("fl.offers.accepted")}</TH><TH /></TR></THead>
          <tbody>
            {offers.map((o) => (
              <TR key={o.id}>
                <TD><span className="font-semibold" dir="auto">{o.name}</span>{o.active ? null : <Tag className="ms-2">{t("fl.offers.off")}</Tag>}<span className="block text-caption text-ink-600">{o.variantId ? <><bdi>{o.product}</bdi> · <bdi>{o.sku}</bdi></> : <span className="text-alert-dark">{t("fl.offers.gone")}</span>}</span></TD>
                <TD dir="auto">{o.triggerGone ? <span className="text-alert-dark">{t("fl.offers.gone")}</span> : o.triggerProduct ?? t("fl.offers.any")}</TD>
                <TD>{formatMoney(o.priceMinor, o.currency ?? undefined)}{o.listPriceMinor !== null && o.listPriceMinor !== o.priceMinor ? <span className="block text-caption text-ink-500 line-through">{formatMoney(o.listPriceMinor, o.currency ?? undefined)}</span> : null}</TD>
                <TD>{formatNumber(o.answers.sent)}</TD>
                <TD>{formatNumber(o.answers.accepted)}{o.answers.sent > 0 ? ` (${formatPercent(o.answers.accepted / o.answers.sent)})` : ""}</TD>
                <TD><div className="flex justify-end gap-1"><Button size="sm" variant="ghost" onClick={() => setViewing(o)}>{t("fl.offers.answers")}</Button>{canManage ? <Button size="sm" variant="ghost" onClick={() => setEditing(o)}>{t("fl.edit")}</Button> : null}</div></TD>
              </TR>
            ))}
          </tbody>
        </Table>
      )}
      {editing ? <OfferDrawer offer={editing === "new" ? null : editing} onClose={() => setEditing(null)} /> : null}
      {viewing ? <Answers offer={viewing} onClose={() => setViewing(null)} /> : null}
    </Card>
  );
}

function Answers({ offer, onClose }: { offer: Offer; onClose: () => void }) {
  const t = useT();
  const list = useQuery({ queryKey: ["flow-offers", offer.id, "answers"], queryFn: () => listOfferAnswers(offer.id) });
  return (
    <Drawer open onClose={onClose} title={offer.name}>
      {list.isError ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : !list.data ? <Skeleton className="h-40" /> : list.data.answers.length === 0 ? <EmptyState title={t("fl.offers.noAnswers")} /> : (
        <ul className="divide-y divide-ink-200">
          {list.data.answers.map((a) => (
            <li key={a.id} className="flex items-center justify-between gap-3 py-2.5">
              <span><Link className="font-mono text-primary hover:underline" to={`/orders/${a.orderId}`}>{a.orderNumber}</Link><span className="block text-caption text-ink-600">{formatRelative(a.sentAt)} · {formatMoney(a.priceMinor, a.currency)}</span></span>
              <Tag tone={TONE[a.result as keyof typeof TONE] ?? "neutral"}>{t(`fl.answer.${a.result}`)}</Tag>
            </li>
          ))}
        </ul>
      )}
    </Drawer>
  );
}

function OfferDrawer({ offer, onClose }: { offer: Offer | null; onClose: () => void }) {
  const t = useT();
  const { locale } = useLocale();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [form, setForm] = useState({
    name: offer?.name ?? "", variantId: offer?.variantId ?? "", price: offer ? formatMinorAsMajor(offer.priceMinor) : "",
    message: offer?.message ?? (locale === "ar" ? "تحب تضيف {product} لطلبك بـ {price} بس؟" : "Would you like to add {product} to your order for only {price}?"), active: offer?.active ?? true,
  });
  const [trigger, setTrigger] = useState<PickedProduct | null>(offer?.triggerProductId ? { id: offer.triggerProductId, nameAr: offer.triggerProduct ?? "", nameEn: offer.triggerProduct ?? "" } : null);
  const [product, setProduct] = useState<PickedProduct | null>(null);
  const productId = product?.id ?? "";
  const variants = useQuery({ queryKey: ["variants", productId], queryFn: () => listVariants(productId), enabled: productId !== "" });
  const options = (variants.data?.variants ?? []).map((v) => ({ value: v.id, label: `${v.sku}${v.priceMinor !== null && v.priceMinor !== undefined ? ` · ${formatMinorAsMajor(v.priceMinor)}` : ""}` }));
  const priceMinor = parseMajorToMinor(form.price);
  const save = useMutation({
    mutationFn: () => saveOffer(offer?.id ?? null, { name: form.name, triggerProductId: trigger?.id ?? null, variantId: form.variantId, priceMinor: priceMinor!, message: form.message, active: form.active } satisfies OfferInput),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["flow-offers"] }); showToast("success", t("fl.saved")); onClose(); },
    onError: (e) => showToast("error", problemMessage(e, t("fl.error"))),
  });
  return (
    <Drawer open onClose={onClose} title={t(offer ? "fl.offers.edit" : "fl.offers.new")}
      footer={<><Button variant="ghost" onClick={onClose}>{t("action.cancel")}</Button><Button loading={save.isPending} disabled={!form.name.trim() || !form.variantId || priceMinor === null || !form.message.trim()} onClick={() => save.mutate()}>{t("fl.save")}</Button></>}>
      <div className="space-y-5">
        <Input label={t("fl.offers.name")} dir="auto" value={form.name} maxLength={80} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <div className="space-y-1">
          <p className="text-body2 font-semibold text-ink-800">{t("fl.offers.whenHas")}: {trigger ? null : t("fl.offers.any")}</p>
          <ProductPicker value={trigger} onChange={setTrigger} />
        </div>
        <div className="space-y-2">
          {offer?.variantId && !product ? <p className="rounded-md bg-surface-subtle p-2 text-caption" dir="auto">{t("fl.offers.now", { product: `${offer.product} · ${offer.sku}` })}</p> : null}
          <ProductPicker value={product} status="active" label={t("fl.offers.product")} onChange={(p) => { setProduct(p); setForm({ ...form, variantId: p ? "" : offer?.variantId ?? "" }); }} />
          {product ? <Select label={t("fl.offers.variant")} value={form.variantId} onChange={(e) => setForm({ ...form, variantId: e.target.value })} options={[{ value: "", label: t("form.choose") }, ...options]} /> : null}
        </div>
        <Input label={t("fl.offers.price")} hint={t("fl.offers.priceHint")} inputMode="decimal" dir="ltr" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} />
        <label className="block text-body2 font-semibold text-ink-800">{t("fl.text")}
          <textarea rows={4} dir="auto" maxLength={1000} value={form.message} onChange={(e) => setForm({ ...form, message: e.target.value })} className="mt-1 w-full rounded-md border border-ink-400 bg-surface p-2.5 font-normal" />
          <span className="text-caption font-normal text-ink-600">{t("fl.offers.words")}</span>
        </label>
        <label className="flex items-center gap-2 text-body2"><input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} />{t("fl.offers.active")}</label>
      </div>
    </Drawer>
  );
}
