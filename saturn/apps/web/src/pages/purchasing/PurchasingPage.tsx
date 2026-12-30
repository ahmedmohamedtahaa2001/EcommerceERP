import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { problemMessage } from "../../lib/api/problem-message";
import {
  PO_TRANSITIONS,
  createPurchaseOrder,
  createSupplier,
  getPurchaseOrder,
  getReorderSuggestions,
  linkSupplierProducts,
  listPendingReceipts,
  releaseReceiptLine,
  listPurchaseOrders,
  listSuppliers,
  receivePoLine,
  transitionPurchaseOrder,
  voidReceipt,
  type PendingReceiptLine,
} from "../../lib/api/purchasing";
import { useRequestKey } from "../../lib/api/request-key";
import { useSession } from "../../lib/auth/store";
import { listLocations } from "../../lib/api/inventory";
import { useT } from "../../lib/i18n";
import { formatDate, formatMoney, formatNumber } from "../../lib/format";
import { Button, Card, ConfirmDialog, Drawer, EmptyState, Input, PageHeader, Skeleton, Table, Tabs, Tag, TD, TH, THead, TR, useToast, ErrorState } from "../../components/ui";

/**
 * Purchasing (Nexus comparison: "turn existing backends into screens"):
 * reorder suggestions grouped by supplier that become a purchase order in
 * one click, purchase orders with receiving and status, and suppliers.
 */
export function PurchasingPage() {
  const t = useT();
  const { session } = useSession();
  const canManageSuppliers = session?.user.permissions?.includes("settings:write") ?? false;
  const [tab, setTab] = useState<"suggestions" | "orders" | "receiving" | "suppliers">("suggestions");
  return (
    <div className="space-y-6">
      <PageHeader title={t("po.title")} description={t("po.description")} />
      <Tabs
        value={tab}
        onChange={(v) => setTab(v as typeof tab)}
        items={[
          { id: "suggestions", label: t("po.tab.suggestions") },
          { id: "orders", label: t("po.tab.orders") },
          { id: "receiving", label: t("po.tab.receiving") },
          ...(canManageSuppliers ? [{ id: "suppliers", label: t("po.tab.suppliers") }] : []),
        ]}
      />
      {tab === "suggestions" ? <Suggestions onCreated={() => setTab("orders")} /> : tab === "orders" ? <Orders /> : tab === "receiving" ? <Receiving /> : <Suppliers />}
    </div>
  );
}

function Suggestions({ onCreated }: { onCreated: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const q = useQuery({ queryKey: ["reorder-suggestions-po"], queryFn: getReorderSuggestions });
  const create = useMutation({
    mutationFn: (s: { supplierId: string; lines: { variantId: string; quantity: number; unitCostMinor: number }[] }) =>
      createPurchaseOrder(s.supplierId, s.lines),
    onSuccess: (po) => {
      void qc.invalidateQueries({ queryKey: ["purchase-orders"] });
      showToast("success", t("po.created", { number: po.number }));
      onCreated();
    },
    onError: (e) => showToast("error", problemMessage(e, t("po.error"))),
  });
  if (q.isLoading) return <Skeleton className="h-40" />;
  const groups = q.data?.suggestions ?? [];
  if (groups.length === 0) return <EmptyState title={t("po.noSuggestions")} description={t("po.noSuggestionsHint")} />;
  return (
    <div className="space-y-4">
      {groups.map((g) => (
        <Card key={g.supplierId} className="p-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">{g.supplierName}</h2>
            <div className="flex items-center gap-3">
              <span className="font-semibold">{formatMoney(g.totalMinor)}</span>
              <Button size="sm" disabled={create.isPending}
                onClick={() => create.mutate({ supplierId: g.supplierId, lines: g.lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity, unitCostMinor: l.unitCostMinor })) })}>
                {t("po.createFromSuggestion")}
              </Button>
            </div>
          </div>
          <Table ariaLabel={g.supplierName}>
            <THead><TR><TH>SKU</TH><TH>{t("po.col.qty")}</TH><TH>{t("po.col.unitCost")}</TH><TH>{t("po.col.why")}</TH></TR></THead>
            <tbody>
              {g.lines.map((l) => (
                <TR key={l.variantId}>
                  <TD className="font-mono">{l.sku}</TD><TD>{formatNumber(l.quantity)}</TD>
                  <TD>{formatMoney(l.unitCostMinor)}</TD><TD className="text-caption text-ink-600">{l.available !== undefined && l.reorderPoint !== undefined ? t("po.reason", { available: formatNumber(l.available), point: formatNumber(l.reorderPoint) }) : l.reason}</TD>
                </TR>
              ))}
            </tbody>
          </Table>
        </Card>
      ))}
    </div>
  );
}

function Orders() {
  const t = useT();
  const [open, setOpen] = useState<string | null>(null);
  const suppliers = useQuery({ queryKey: ["suppliers"], queryFn: listSuppliers });
  const q = useQuery({ queryKey: ["purchase-orders"], queryFn: () => listPurchaseOrders() });
  const name = (id: string) => suppliers.data?.suppliers.find((s) => s.id === id)?.name ?? "—";
  if (q.isLoading) return <Skeleton className="h-40" />;
  const rows = q.data?.purchaseOrders ?? [];
  return (
    <Card className="p-0">
      {rows.length === 0 ? <EmptyState title={t("po.noOrders")} /> : (
        <Table ariaLabel={t("po.tab.orders")}>
          <THead><TR><TH>{t("po.col.number")}</TH><TH>{t("po.col.supplier")}</TH><TH>{t("po.col.total")}</TH><TH>{t("po.col.status")}</TH><TH>{t("po.col.created")}</TH></TR></THead>
          <tbody>
            {rows.map((po) => (
              <TR key={po.id}>
                <TD><button type="button" className="font-mono text-primary hover:underline" onClick={() => setOpen(po.id)}>{po.number}</button></TD>
                <TD>{name(po.supplierId)}</TD>
                <TD>{formatMoney(po.totalMinor, po.currency)}</TD>
                <TD><Tag tone={po.status === "received" || po.status === "closed" ? "success" : po.status === "exception" || po.status === "cancelled" ? "alert" : "info"}>{t(`po.status.${po.status}`)}</Tag></TD>
                <TD>{formatDate(po.createdAt)}</TD>
              </TR>
            ))}
          </tbody>
        </Table>
      )}
      {open ? <PoPanel id={open} onClose={() => setOpen(null)} /> : null}
    </Card>
  );
}

function PoPanel({ id, onClose }: { id: string; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [qty, setQty] = useState<Record<string, string>>({});
  const [locationId, setLocationId] = useState("");
  const locations = useQuery({ queryKey: ["locations"], queryFn: listLocations });
  const q = useQuery({ queryKey: ["purchase-order", id], queryFn: () => getPurchaseOrder(id) });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["purchase-order", id] });
    void qc.invalidateQueries({ queryKey: ["purchase-orders"] });
  };
  const onError = (e: unknown) => showToast("error", problemMessage(e, t("po.error")));
  const move = useMutation({ mutationFn: (s: Parameters<typeof transitionPurchaseOrder>[1]) => transitionPurchaseOrder(id, s), onSuccess: refresh, onError });
  const requestKey = useRequestKey();
  const receive = useMutation({
    mutationFn: (a: { lineId: string; quantity: number }) => {
      const place = locationId || locations.data?.locations[0]?.id || "";
      return receivePoLine(id, a.lineId, a.quantity, place, requestKey.keyFor([id, a, place]));
    },
    onSuccess: () => {
      requestKey.saved();
      setQty({});
      refresh();
      void qc.invalidateQueries({ queryKey: ["pending-receipts"] });
      showToast("success", t("po.receivedIncoming"));
    },
    onError,
  });
  const po = q.data;
  const receiving = po && ["arrived", "partially_received", "in_transit", "shipped", "confirmed"].includes(po.order.status);
  return (
    <Drawer open onClose={onClose} title={po ? po.order.number : t("po.title")}>
      {!po ? <Skeleton className="h-40" /> : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Tag tone="info">{t(`po.status.${po.order.status}`)}</Tag>
            {PO_TRANSITIONS[po.order.status].map((s) => (
              <Button key={s} size="sm" variant={s === "cancelled" || s === "exception" ? "text" : "outlined"} disabled={move.isPending} onClick={() => move.mutate(s)}>
                → {t(`po.status.${s}`)}
              </Button>
            ))}
          </div>
          {receiving ? (
            <label className="flex items-center gap-2 text-body2">
              {t("po.arrivedAt")}
              <select value={locationId || locations.data?.locations[0]?.id || ""} onChange={(e) => setLocationId(e.target.value)}
                className="h-9 rounded border border-ink-300 bg-surface px-2">
                {(locations.data?.locations ?? []).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </label>
          ) : null}
          <Table ariaLabel={t("po.lines")}>
            <THead><TR><TH>SKU</TH><TH>{t("po.col.ordered")}</TH><TH>{t("po.col.receivedQty")}</TH><TH>{t("po.col.unitCost")}</TH>{receiving ? <TH /> : null}</TR></THead>
            <tbody>
              {po.lines.map((l) => (
                <TR key={l.id}>
                  <TD className="font-mono">{l.sku ?? l.variantId.slice(0, 8)}</TD>
                  <TD>{formatNumber(l.quantity)}</TD>
                  <TD className={l.receivedQty >= l.quantity ? "text-success" : ""}>{formatNumber(l.receivedQty)}</TD>
                  <TD>{formatMoney(l.unitCostMinor, po.order.currency)}</TD>
                  {receiving ? (
                    <TD>
                      {l.receivedQty < l.quantity ? (
                        <div className="flex items-center gap-1">
                          <input type="number" min={1} max={l.quantity - l.receivedQty} aria-label={t("po.receiveQty")}
                            value={qty[l.id] ?? ""} placeholder={String(l.quantity - l.receivedQty)}
                            onChange={(e) => setQty((s) => ({ ...s, [l.id]: e.target.value }))}
                            className="h-8 w-20 rounded border border-ink-300 bg-surface px-2" />
                          <Button size="sm" disabled={receive.isPending}
                            onClick={() => receive.mutate({ lineId: l.id, quantity: Number(qty[l.id] || l.quantity - l.receivedQty) })}>
                            {t("po.receive")}
                          </Button>
                        </div>
                      ) : null}
                    </TD>
                  ) : null}
                </TR>
              ))}
            </tbody>
          </Table>
        </div>
      )}
    </Drawer>
  );
}

function Suppliers() {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const q = useQuery({ queryKey: ["suppliers"], queryFn: listSuppliers });
  const [form, setForm] = useState({ name: "", contactName: "", contactPhone: "", leadTimeDays: "7", moq: "1", paymentTermsDays: "0" });
  const add = useMutation({
    mutationFn: () => createSupplier({
      name: form.name,
      ...(form.contactName ? { contactName: form.contactName } : {}),
      ...(form.contactPhone ? { contactPhone: form.contactPhone } : {}),
      leadTimeDays: Number(form.leadTimeDays), moq: Number(form.moq), paymentTermsDays: Number(form.paymentTermsDays),
    }),
    onSuccess: () => {
      setForm({ ...form, name: "", contactName: "", contactPhone: "" });
      void qc.invalidateQueries({ queryKey: ["suppliers"] });
      showToast("success", t("po.supplierAdded"));
    },
    onError: (e) => showToast("error", problemMessage(e, t("po.error"))),
  });
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });
  return (
    <div className="space-y-4">
      <Card className="grid gap-3 p-4 sm:grid-cols-3">
        <Input label={t("po.f.name")} value={form.name} onChange={set("name")} />
        <Input label={t("po.f.contact")} value={form.contactName} onChange={set("contactName")} />
        <Input label={t("po.f.phone")} dir="ltr" value={form.contactPhone} onChange={set("contactPhone")} />
        <Input label={t("po.f.leadTime")} type="number" min={0} value={form.leadTimeDays} onChange={set("leadTimeDays")} />
        <Input label={t("po.f.moq")} type="number" min={1} value={form.moq} onChange={set("moq")} />
        <Input label={t("po.f.terms")} type="number" min={0} value={form.paymentTermsDays} onChange={set("paymentTermsDays")} />
        <div className="sm:col-span-3"><Button loading={add.isPending} disabled={!form.name.trim()} onClick={() => add.mutate()}>{t("po.addSupplier")}</Button></div>
      </Card>
      <Card className="p-0">
        {q.isError && q.data === undefined ? (
<ErrorState error={q.error} onRetry={() => void q.refetch()} />
) : q.isLoading ? <Skeleton className="m-4 h-32" /> : (q.data?.suppliers ?? []).length === 0 ? <EmptyState title={t("po.noSuppliers")} /> : (
          <Table ariaLabel={t("po.tab.suppliers")}>
            <THead><TR><TH>{t("po.f.name")}</TH><TH>{t("po.f.contact")}</TH><TH>{t("po.f.leadTime")}</TH><TH>{t("po.actualLead")}</TH><TH>{t("po.f.moq")}</TH><TH>{t("po.f.terms")}</TH><TH>{t("po.linkProducts")}</TH></TR></THead>
            <tbody>
              {q.data!.suppliers.map((s) => (
                <TR key={s.id}>
                  <TD className="font-semibold">{s.name}</TD>
                  <TD>{s.contactName ?? "—"} <span dir="ltr" className="text-caption text-ink-500">{s.contactPhone}</span></TD>
                  <TD>{t("po.days", { n: formatNumber(s.leadTimeDays) })}</TD>
                  <TD className={s.actualLeadTimeDays > s.leadTimeDays ? "text-warning-dark" : ""}>{s.actualLeadTimeDays ? t("po.days", { n: formatNumber(s.actualLeadTimeDays) }) : "—"}</TD>
                  <TD>{formatNumber(s.moq)}</TD>
                  <TD>{t("po.days", { n: formatNumber(s.paymentTermsDays) })}</TD>
                  <TD><LinkProducts supplierId={s.id} /></TD>
                </TR>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}

/** Link products to a supplier by typing their SKUs; they then appear in reorder suggestions. */
function LinkProducts({ supplierId }: { supplierId: string }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [skus, setSkus] = useState("");
  const link = useMutation({
    mutationFn: () => linkSupplierProducts(supplierId, skus.split(/[\s,،]+/).filter(Boolean)),
    onSuccess: (r) => {
      setSkus("");
      void qc.invalidateQueries({ queryKey: ["reorder-suggestions-po"] });
      showToast(r.notFound.length ? "warning" : "success",
        t("po.linked", { n: formatNumber(r.linked), skipped: formatNumber(r.alreadyLinked) }) +
          (r.notFound.length ? ` — ${t("po.notFound", { list: r.notFound.join("، ") })}` : ""));
    },
    onError: (e) => showToast("error", problemMessage(e, t("po.error"))),
  });
  return (
    <form className="flex gap-1" onSubmit={(e) => { e.preventDefault(); if (skus.trim()) link.mutate(); }}>
      <input dir="ltr" aria-label={t("po.linkProducts")} placeholder="SKU, SKU…" value={skus} onChange={(e) => setSkus(e.target.value)}
        className="h-8 w-40 rounded border border-ink-300 bg-surface px-2 font-mono text-caption" />
      <Button size="sm" type="submit" variant="outlined" disabled={link.isPending || !skus.trim()}>{t("po.link")}</Button>
    </form>
  );
}

/**
 * Received goods wait as "incoming" until someone scans the SKU and the shelf
 * they're put on; only then do they become sellable stock.
 */
function Receiving() {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const q = useQuery({ queryKey: ["pending-receipts"], queryFn: listPendingReceipts });
  const [scan, setScan] = useState<Record<string, { sku: string; bin: string; qty: string }>>({});
  const [undoing, setUndoing] = useState<PendingReceiptLine | null>(null);
  const [reason, setReason] = useState("");
  const undo = useMutation({
    mutationFn: (receiptId: string) => voidReceipt(receiptId, reason.trim()),
    onSuccess: () => {
      setUndoing(null);
      void qc.invalidateQueries({ queryKey: ["pending-receipts"] });
      void qc.invalidateQueries({ queryKey: ["purchase-orders"] });
      void qc.invalidateQueries({ queryKey: ["purchase-order"] });
      showToast("success", t("po.undone"));
    },
    onError: (e) => showToast("error", problemMessage(e, t("po.error"))),
  });
  const requestKey = useRequestKey();
  const release = useMutation({
    mutationFn: (l: { receiptId: string; lineId: string; sku: string; bin: string; qty: number }) =>
      releaseReceiptLine(l.receiptId, l.lineId, { scannedSku: l.sku, binCode: l.bin, quantity: l.qty }, requestKey.keyFor(l)),
    onSuccess: () => {
      requestKey.saved();
      void qc.invalidateQueries({ queryKey: ["pending-receipts"] });
      showToast("success", t("po.released"));
    },
    onError: (e) => showToast("error", problemMessage(e, t("po.error"))),
  });
  if (q.isLoading) return <Skeleton className="h-40" />;
  const lines = q.data?.lines ?? [];
  if (lines.length === 0) return <EmptyState title={t("po.nothingToShelve")} description={t("po.nothingToShelveHint")} />;
  const set = (id: string, k: "sku" | "bin" | "qty", v: string) =>
    setScan((s) => ({ ...s, [id]: { sku: "", bin: "", qty: "", ...s[id], [k]: v } }));
  return (
    <Card className="p-0">
      <p className="p-3 text-body2 text-ink-600">{t("po.receivingHint")}</p>
      <Table ariaLabel={t("po.tab.receiving")}>
        <THead><TR><TH>SKU</TH><TH>{t("po.waiting")}</TH><TH>{t("po.where")}</TH><TH>{t("po.scanSku")}</TH><TH>{t("po.scanBin")}</TH><TH>{t("po.col.qty")}</TH><TH /></TR></THead>
        <tbody>
          {lines.map((l) => {
            const s = scan[l.lineId] ?? { sku: "", bin: "", qty: "" };
            return (
              <TR key={l.lineId}>
                <TD className="font-mono">{l.sku}{l.poNumber ? <div className="text-caption text-ink-500">{l.poNumber}</div> : null}</TD>
                <TD>{formatNumber(l.waiting)}</TD>
                <TD>{l.locationName}</TD>
                <TD><input dir="ltr" aria-label={`${t("po.scanSku")} ${l.sku}`} value={s.sku} onChange={(e) => set(l.lineId, "sku", e.target.value)} className="h-8 w-36 rounded border border-ink-300 px-2 font-mono" /></TD>
                <TD><input dir="ltr" aria-label={`${t("po.scanBin")} ${l.sku}`} value={s.bin} onChange={(e) => set(l.lineId, "bin", e.target.value)} className="h-8 w-24 rounded border border-ink-300 px-2 font-mono" /></TD>
                <TD><input type="number" min={1} max={l.waiting} aria-label={`${t("po.col.qty")} ${l.sku}`} placeholder={String(l.waiting)} value={s.qty} onChange={(e) => set(l.lineId, "qty", e.target.value)} className="h-8 w-20 rounded border border-ink-300 px-2" /></TD>
                <TD>
                  <Button size="sm" disabled={release.isPending || !s.sku || !s.bin}
                    onClick={() => release.mutate({ receiptId: l.receiptId, lineId: l.lineId, sku: s.sku.trim(), bin: s.bin.trim(), qty: Number(s.qty || l.waiting) })}>
                    {t("po.release")}
                  </Button>
                  {l.shelved === 0 ? (
                    <Button size="sm" variant="text" onClick={() => { setReason(""); setUndoing(l); }}>{t("po.undoReceipt")}</Button>
                  ) : null}
                </TD>
              </TR>
            );
          })}
        </tbody>
      </Table>
      <ConfirmDialog
        open={undoing !== null}
        onClose={() => setUndoing(null)}
        onConfirm={() => { if (undoing) undo.mutate(undoing.receiptId); }}
        title={t("po.undoReceipt")}
        confirmLabel={t("po.undoReceipt")}
        loading={undo.isPending}
        confirmDisabled={reason.trim().length < 3}
        body={
          <div className="space-y-3">
            <p>{t("po.undoBody")}</p>
            <Input label={t("po.undoReason")} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
          </div>
        }
      />
    </Card>
  );
}
