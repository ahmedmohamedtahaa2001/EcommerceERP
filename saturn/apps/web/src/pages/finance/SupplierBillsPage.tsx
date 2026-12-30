import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { problemCode, problemMessage } from "../../lib/api/problem-message";
import { listSuppliers } from "../../lib/api/purchasing";
import { useRequestKey } from "../../lib/api/request-key";
import { listBillDrafts, moveBill, setBillLimit, submitBill, type BillDraft } from "../../lib/api/supplier-bills";
import { useApprovedPolicy, useCan } from "../../lib/auth/use-can";
import { toMinor, toWhole } from "../../lib/filters";
import { formatMoney, formatRelative, isoDay } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Button, Card, EmptyState, ErrorState, Input, Modal, PageHeader, Select, Skeleton, Table, Tag, TD, TH, THead, TR, useToast } from "../../components/ui";

const TONE = { submitted: "info", reviewed: "warning", approved: "success", returned: "alert" } as const;
type Step = { bill: BillDraft; step: "review" | "approve" | "return" };

/** Supplier bills on their way: entered, reviewed, approved. Only an approved one is owed (approved policy). */
export function SupplierBillsPage() {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const approved = useApprovedPolicy();
  const can = { submit: useCan("supplier_bills:submit"), review: useCan("supplier_bills:review"), approve: useCan("supplier_bills:approve"), override: useCan("supplier_bills:override") };
  const q = useQuery({ queryKey: ["supplier-bills"], queryFn: listBillDrafts, enabled: approved });
  const [adding, setAdding] = useState(false);
  const [limit, setLimit] = useState<string | null>(null);
  const [returning, setReturning] = useState<BillDraft | null>(null);
  const [alone, setAlone] = useState<Step | null>(null);
  const [reason, setReason] = useState("");

  const move = useMutation({
    mutationFn: (s: Step) => moveBill(s.bill.id, s.step, reason.trim() ? (s.step === "return" ? { reason } : { overrideReason: reason }) : {}),
    onSuccess: (r) => {
      showToast("success", t(`bills.done.${r.status}`));
      setAlone(null);
      setReturning(null);
      setReason("");
      void qc.invalidateQueries({ queryKey: ["supplier-bills"] });
      void qc.invalidateQueries({ queryKey: ["supplier-accounts"] });
    },
    onError: (e, s) => (problemCode(e) === "supplier-override-reason" ? setAlone(s) : showToast("error", problemMessage(e, t("sup.error")))),
  });
  const saveLimit = useMutation({
    mutationFn: () => setBillLimit(limit!.trim() === "" ? null : toMinor(limit!) ?? 0),
    onSuccess: () => { setLimit(null); showToast("success", t("sup.saved")); void qc.invalidateQueries({ queryKey: ["supplier-bills"] }); },
    onError: (e) => showToast("error", problemMessage(e, t("sup.error"))),
  });

  if (!approved) return <EmptyState title={t("bills.off")} description={t("bills.offHint")} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-64" />;
  const { drafts, limitMinor } = q.data;
  return (
    <div className="space-y-6">
      <PageHeader title={t("nav.supplierBills")} description={t("bills.description")}
        actions={can.submit ? <Button onClick={() => setAdding(true)}>{t("bills.add")}</Button> : undefined} />
      <p className="flex flex-wrap items-center gap-2 text-body2 text-ink-700">
        {limitMinor === null ? t("bills.noLimit") : t("bills.limit", { amount: formatMoney(limitMinor) })}
        {can.override ? <Button size="sm" variant="ghost" onClick={() => setLimit(limitMinor === null ? "" : (limitMinor / 100).toFixed(2))}>{t("bills.changeLimit")}</Button> : null}
      </p>
      <Card className="p-0">
        {drafts.length === 0 ? <EmptyState title={t("bills.none")} /> : (
          <Table ariaLabel={t("nav.supplierBills")}>
            <THead><tr><TH>{t("bills.supplier")}</TH><TH>{t("bills.total")}</TH><TH>{t("bills.status")}</TH><TH>{t("bills.people")}</TH><TH><span className="sr-only">{t("bills.steps")}</span></TH></tr></THead>
            <tbody>
              {drafts.map((d) => (
                <TR key={d.id}>
                  <TD><div className="font-semibold text-ink-900">{d.supplierName}</div><bdi dir="ltr" className="font-mono text-caption">{d.documentNumber}</bdi></TD>
                  <TD><bdi dir="ltr">{formatMoney(d.totalMinor)}</bdi></TD>
                  <TD>
                    <Tag tone={TONE[d.status]}>{t(`bills.status.${d.status}`)}</Tag>
                    {d.decisionReason ? <p className="mt-1 text-caption text-ink-700">{d.decisionReason}</p> : null}
                    {d.overrideReason ? <p className="mt-1 text-caption text-ink-700">{t("bills.exception", { reason: d.overrideReason })}</p> : null}
                  </TD>
                  <TD className="text-caption text-ink-700">
                    <div>{t("bills.by.submitted", { name: d.submittedBy ?? "—" })} · {formatRelative(d.submittedAt)}</div>
                    {d.reviewedBy ? <div>{t("bills.by.reviewed", { name: d.reviewedBy })}</div> : null}
                    {d.decidedBy ? <div>{t(d.status === "returned" ? "bills.by.returned" : "bills.by.approved", { name: d.decidedBy })}</div> : null}
                  </TD>
                  <TD>
                    <div className="flex flex-wrap justify-end gap-2">
                      {d.status === "submitted" && can.review ? <Button size="sm" disabled={move.isPending} onClick={() => move.mutate({ bill: d, step: "review" })}>{t("bills.do.review")}</Button> : null}
                      {d.status === "reviewed" && can.approve ? <Button size="sm" disabled={move.isPending} onClick={() => move.mutate({ bill: d, step: "approve" })}>{t("bills.do.approve")}</Button> : null}
                      {(d.status === "submitted" || d.status === "reviewed") && (can.review || can.approve) ? <Button size="sm" variant="ghost" onClick={() => { setReason(""); setReturning(d); }}>{t("bills.do.return")}</Button> : null}
                    </div>
                  </TD>
                </TR>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {adding ? <NewBill onClose={() => setAdding(false)} /> : null}
      <Modal open={alone !== null || returning !== null} onClose={() => { setAlone(null); setReturning(null); setReason(""); }}
        title={t(alone ? "bills.alone" : "bills.do.return")}
        footer={<Button loading={move.isPending} disabled={reason.trim().length < 3} onClick={() => move.mutate(alone ?? { bill: returning!, step: "return" })}>{t("sup.save")}</Button>}>
        {alone ? <p className="mb-3 text-body2 text-ink-700">{t("bills.aloneHint")}</p> : null}
        <Input label={t(alone ? "bills.why" : "bills.reason")} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
      </Modal>
      <Modal open={limit !== null} onClose={() => setLimit(null)} title={t("bills.changeLimit")}
        footer={<Button loading={saveLimit.isPending} onClick={() => saveLimit.mutate()}>{t("sup.save")}</Button>}>
        <Input inputMode="decimal" dir="ltr" label={t("bills.limitField")} value={limit ?? ""} onChange={(e) => setLimit(e.target.value)} />
      </Modal>
    </div>
  );
}

function NewBill({ onClose }: { onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const requestKey = useRequestKey();
  const today = isoDay(new Date());
  const suppliers = useQuery({ queryKey: ["suppliers"], queryFn: listSuppliers });
  const [f, setF] = useState({ supplierId: "", number: "", day: today, due: "", note: "" });
  const [lines, setLines] = useState([{ description: "", quantity: "1", price: "" }]);
  const goods = lines.filter((l) => l.description.trim() || l.price.trim()).map((l) => ({ description: l.description, quantity: toWhole(l.quantity) ?? -1, unitCostMinor: toMinor(l.price) ?? -1 }));
  const ok = f.supplierId !== "" && f.number.trim() !== "" && goods.length > 0 && goods.every((g) => g.description.trim() !== "" && g.quantity > 0 && g.unitCostMinor >= 0);
  const total = ok ? goods.reduce((s, g) => s + g.quantity * g.unitCostMinor, 0) : 0;
  const save = useMutation({
    mutationFn: () => {
      const body = { supplierId: f.supplierId, documentNumber: f.number, occurredOn: f.day, dueOn: f.due, note: f.note, goods, extras: [] };
      return submitBill(body, requestKey.keyFor(["draft", body]));
    },
    onSuccess: () => {
      requestKey.saved();
      showToast("success", t("bills.done.submitted"));
      void qc.invalidateQueries({ queryKey: ["supplier-bills"] });
      onClose();
    },
    onError: (e) => showToast("error", problemMessage(e, t("sup.error"))),
  });
  const line = (i: number, patch: Partial<(typeof lines)[number]>) => setLines((x) => x.map((l, n) => (n === i ? { ...l, ...patch } : l)));
  return (
    <Modal open onClose={onClose} title={t("bills.add")} footer={<Button loading={save.isPending} disabled={!ok || total <= 0} onClick={() => save.mutate()}>{t("bills.send")}</Button>}>
      <div className="flex flex-col gap-3">
        <Select label={t("bills.supplier")} value={f.supplierId} onChange={(e) => setF({ ...f, supplierId: e.target.value })}
          options={[{ value: "", label: "—" }, ...(suppliers.data?.suppliers ?? []).map((s) => ({ value: s.id, label: s.name }))]} />
        <Input dir="ltr" label={t("sup.number")} value={f.number} maxLength={80} onChange={(e) => setF({ ...f, number: e.target.value })} />
        <Input type="date" label={t("sup.day")} value={f.day} max={today} onChange={(e) => setF({ ...f, day: e.target.value })} />
        <Input type="date" label={t("bills.due")} value={f.due} min={f.day} onChange={(e) => setF({ ...f, due: e.target.value })} />
        {lines.map((l, i) => (
          <div key={i} className="grid grid-cols-[1fr_5rem_7rem] gap-2">
            <Input label={t("bills.item")} value={l.description} maxLength={200} onChange={(e) => line(i, { description: e.target.value })} />
            <Input inputMode="numeric" dir="ltr" label={t("bills.quantity")} value={l.quantity} onChange={(e) => line(i, { quantity: e.target.value })} />
            <Input inputMode="decimal" dir="ltr" label={t("bills.price")} value={l.price} onChange={(e) => line(i, { price: e.target.value })} />
          </div>
        ))}
        <div className="flex items-center justify-between">
          <Button size="sm" variant="ghost" onClick={() => setLines((x) => [...x, { description: "", quantity: "1", price: "" }])}>{t("bills.addLine")}</Button>
          <strong dir="ltr">{formatMoney(total)}</strong>
        </div>
        <Input label={t("bills.note")} value={f.note} maxLength={500} onChange={(e) => setF({ ...f, note: e.target.value })} />
      </div>
    </Modal>
  );
}
