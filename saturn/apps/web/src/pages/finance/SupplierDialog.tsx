import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { getCash } from "../../lib/api/cash";
import { problemCode, problemMessage } from "../../lib/api/problem-message";
import { useRequestKey } from "../../lib/api/request-key";
import {
  addSupplierRow, checkSupplier, coverOldestFirst, EXTRA_KINDS, freeSupplierCredit, getSupplierLines, reverseSupplierRow, spendSupplierCredit,
  type SupplierAccount, type SupplierEntry,
} from "../../lib/api/supplier-accounts";
import { toMinor, toWhole } from "../../lib/filters";
import { formatMoney, formatNumber, isoDay } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Button, Input, Modal, Select, useToast } from "../../components/ui";

export type SupplierAsk =
  | { what: "bill" | "refund" | "check" }
  | { what: "pay"; bill?: SupplierEntry }
  | { what: "correct"; opening: boolean }
  | { what: "credit"; bill: SupplierEntry }
  | { what: "use"; credit: SupplierEntry }
  | { what: "free"; creditId: string; debitId: string }
  | { what: "reverse"; entry: SupplierEntry };

interface Typed { description: string; quantity: string; price: string }
interface Extra { kind: string; amount: string; poId: string }
const major = (minor: number) => (minor / 100).toFixed(2);

/** One dialog for everything written on a supplier's account. */
export function SupplierDialog({ ask, account, onClose }: { ask: SupplierAsk; account: SupplierAccount; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const requestKey = useRequestKey();
  const what = ask.what;
  const bills = account.open.filter((e) => e.amountMinor > 0 && e.currency === account.currency);
  const toBill = account.orderLines.filter((l) => l.receivedQty > l.billedQty && l.currency === account.currency);
  const today = isoDay(new Date());

  const [f, setF] = useState({
    number: "", day: today, due: "", note: "", reference: "", cash: "", side: "owe", oldest: true, kind: ask.what === "correct" && ask.opening ? "opening" : "adjustment",
    amount: ask.what === "pay" && ask.bill ? major(ask.bill.openMinor) : ask.what === "use" ? major(Math.min(ask.credit.openMinor, bills[0]?.openMinor ?? 0)) : "",
    debit: bills[0]?.id ?? "", creditBy: "goods",
  });
  const set = (patch: Partial<typeof f>) => { setSame(false); setF((x) => ({ ...x, ...patch })); };
  const [same, setSame] = useState(false);
  /** The owner paying a bill they approved: allowed, with a reason that is kept. */
  const [askWhy, setAskWhy] = useState(false);
  const [why, setWhy] = useState("");
  // What arrived and has no bill yet is filled in; older than the opening balance is left empty.
  const [lines, setLines] = useState<Record<string, { quantity: string; price: string }>>(() =>
    Object.fromEntries(toBill.map((l) => [l.poLineId, { quantity: l.beforeOpening ? "" : String(l.receivedQty - l.billedQty), price: major(l.orderCostMinor) }])));
  const [typed, setTyped] = useState<Typed[]>(toBill.length === 0 ? [{ description: "", quantity: "1", price: "" }] : []);
  const [extras, setExtras] = useState<Extra[]>([]);
  const [given, setGiven] = useState<Record<string, string>>({});

  const cash = useQuery({ queryKey: ["cash"], queryFn: getCash, enabled: what === "pay" || what === "refund" });
  const boxes = (cash.data?.accounts ?? []).filter((a) => a.active && a.currency === account.currency);
  const billLines = useQuery({
    queryKey: ["supplier-accounts", "lines", ask.what === "credit" ? ask.bill.id : ""],
    queryFn: () => getSupplierLines(ask.what === "credit" ? ask.bill.id : ""), enabled: ask.what === "credit",
  });

  const amount = toMinor(f.amount);
  const covers = ask.what !== "pay" || amount === undefined ? [] : ask.bill ? coverOldestFirst(amount, [ask.bill]) : f.oldest ? coverOldestFirst(amount, bills) : [];
  const orderGoods = toBill.flatMap((l) => {
    const x = lines[l.poLineId];
    return x && x.quantity.trim() !== "" && x.quantity.trim() !== "0" ? [{ poLineId: l.poLineId, quantity: toWhole(x.quantity) ?? -1, unitCostMinor: toMinor(x.price) ?? -1 }] : [];
  });
  const typedGoods = typed.filter((x) => x.description.trim() || x.price.trim()).map((x) => ({ description: x.description, quantity: toWhole(x.quantity) ?? -1, unitCostMinor: toMinor(x.price) ?? -1 }));
  const goods = [...orderGoods, ...typedGoods];
  const extraRows = extras.filter((x) => x.amount.trim()).map((x) => ({ kind: x.kind, amountMinor: toMinor(x.amount) ?? -1, ...(x.poId ? { poId: x.poId } : {}) }));
  const billTotal = goods.reduce((s, g) => s + g.quantity * g.unitCostMinor, 0) + extraRows.reduce((s, x) => s + (x.kind === "discount" ? -1 : 1) * x.amountMinor, 0);
  const billOk = goods.every((g) => g.quantity > 0 && g.unitCostMinor >= 0) && typedGoods.every((g) => g.description.trim() !== "") && extraRows.every((x) => x.amountMinor > 0) && billTotal > 0;
  const returned = Object.entries(given).filter(([, n]) => n.trim() !== "" && n.trim() !== "0").map(([billLineId, n]) => ({ billLineId, quantity: toWhole(n) ?? -1 }));

  const signed = (f.side === "owe" ? 1 : -1) * (amount ?? 0);
  const noteOk = f.note.trim().length >= 3;
  const ready: Record<SupplierAsk["what"], boolean> = {
    bill: f.number.trim() !== "" && billOk,
    pay: (amount ?? 0) > 0,
    refund: (amount ?? 0) > 0,
    credit: f.creditBy === "goods" ? returned.length > 0 && returned.every((r) => r.quantity > 0) : (amount ?? 0) > 0 && noteOk,
    correct: (amount ?? 0) > 0 && noteOk,
    check: amount !== undefined,
    use: (amount ?? 0) > 0 && f.debit !== "",
    free: noteOk,
    reverse: noteOk,
  };

  const save = useMutation({
    mutationFn: async (): Promise<unknown> => {
      const row = (path: Parameters<typeof addSupplierRow>[1], body: object, more: object = {}) =>
        addSupplierRow(account.supplier.id, path, { ...body, ...more }, requestKey.keyFor([path, body]));
      switch (ask.what) {
        case "bill": return row("bills", { documentNumber: f.number, occurredOn: f.day, dueOn: f.due, note: f.note, goods, extras: extraRows });
        case "pay": return row("payments", { amountMinor: amount, occurredOn: f.day, cashAccountId: f.cash, reference: f.reference, note: f.note, allocations: covers }, { confirmSame: same, ...(why.trim() ? { overrideReason: why } : {}) });
        case "refund": return row("refunds", { amountMinor: amount, occurredOn: f.day, cashAccountId: f.cash, note: f.note }, { confirmSame: same });
        case "credit": return row("credits", {
          billId: ask.bill.id, occurredOn: f.day, documentNumber: f.number, note: f.note, ...(f.creditBy === "goods" ? { lines: returned } : { amountMinor: amount }),
        });
        case "correct": return row("corrections", { kind: f.kind, amountMinor: signed, occurredOn: f.day, note: f.note });
        case "check": return checkSupplier(account.supplier.id, { asOf: f.day, theirMinor: signed, note: f.note });
        case "use": return spendSupplierCredit({ creditId: ask.credit.id, debitId: f.debit, amountMinor: amount!, ...(why.trim() ? { overrideReason: why } : {}) });
        case "free": return freeSupplierCredit({ creditId: ask.creditId, debitId: ask.debitId, reason: f.note });
        case "reverse": return reverseSupplierRow(ask.entry.id, f.note);
      }
    },
    onSuccess: () => {
      requestKey.saved();
      showToast("success", t("sup.saved"));
      onClose();
    },
    onError: (e) => {
      if (problemCode(e) === "supplier-looks-same") setSame(true);
      else if (problemCode(e) === "supplier-override-reason") setAskWhy(true);
      else showToast("error", problemMessage(e, t("sup.error")));
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["supplier-accounts"] });
      void qc.invalidateQueries({ queryKey: ["cash"] });
    },
  });

  const hasAmount = what === "pay" || what === "refund" || what === "correct" || what === "check" || what === "use" || (what === "credit" && f.creditBy === "amount");
  const hasDay = what !== "use" && what !== "free" && what !== "reverse";
  const orders = [...new Map(account.orderLines.map((l) => [l.poId, l.poNumber])).entries()];
  const title = what === "correct" && f.kind === "opening" ? t("sup.do.opening") : t(`sup.do.${what}`);

  return (
    <Modal open onClose={onClose} title={title}
      footer={<Button loading={save.isPending} disabled={!ready[what] || (askWhy && why.trim().length < 3)} onClick={() => save.mutate()}>{t(same ? "sup.saveAnyway" : "sup.save")}</Button>}>
      <div className="flex flex-col gap-3">
        {same ? <p role="alert" className="rounded border border-warning p-2 text-body2">{t("sup.same")}</p> : null}
        {askWhy ? <Input label={t("bills.why")} value={why} maxLength={500} onChange={(e) => setWhy(e.target.value)} /> : null}
        {what === "bill" ? <p className="text-body2 text-ink-600">{t("sup.billHint")}</p> : null}
        {ask.what === "correct" ? (
          <Select label={t("sup.what")} value={f.kind} onChange={(e) => set({ kind: e.target.value })} options={["opening", "adjustment"].map((k) => ({ value: k, label: t(`sup.kind.${k}`) }))} />
        ) : null}
        {what === "correct" && f.kind === "opening" ? <p className="text-body2 text-ink-600">{t("sup.openingHint")}</p> : null}
        {ask.what === "credit" ? (
          <Select label={t("sup.creditBy")} value={f.creditBy} onChange={(e) => set({ creditBy: e.target.value })} options={["goods", "amount"].map((k) => ({ value: k, label: t(`sup.creditBy.${k}`) }))} />
        ) : null}
        {what === "bill" || what === "credit" ? <Input dir="ltr" label={t(what === "bill" ? "sup.number" : "sup.numberOptional")} value={f.number} maxLength={80} onChange={(e) => set({ number: e.target.value })} /> : null}
        {what === "correct" || what === "check" ? (
          <Select label={t("sup.side")} value={f.side} onChange={(e) => set({ side: e.target.value })} options={["owe", "hold"].map((k) => ({ value: k, label: t(`sup.side.${k}`) }))} />
        ) : null}
        {hasAmount ? <Input inputMode="decimal" dir="ltr" label={t(what === "check" ? "sup.theirFigure" : "sup.amount")} value={f.amount} onChange={(e) => set({ amount: e.target.value })} /> : null}
        {hasDay ? <Input type="date" label={t("sup.day")} value={f.day} max={today} onChange={(e) => set({ day: e.target.value })} /> : null}
        {what === "bill" ? <Input type="date" label={t("sup.dueOptional", { n: formatNumber(account.supplier.paymentTermsDays) })} value={f.due} min={f.day} onChange={(e) => set({ due: e.target.value })} /> : null}

        {what === "bill" ? (
          <>
            {toBill.length > 0 ? (
              <fieldset className="space-y-2">
                <legend className="text-body2 font-semibold">{t("sup.fromOrders")}</legend>
                {toBill.map((l) => {
                  const x = lines[l.poLineId]!;
                  const put = (patch: Partial<typeof x>) => { setSame(false); setLines((s) => ({ ...s, [l.poLineId]: { ...x, ...patch } })); };
                  return (
                    <div key={l.poLineId} className="grid grid-cols-2 items-end gap-2 sm:grid-cols-[1fr_6rem_8rem]">
                      <p className="col-span-2 text-body2 sm:col-span-1">
                        <bdi className="font-mono">{l.sku}</bdi>
                        <span className="block text-caption text-ink-600">{l.poNumber} · {t("sup.noBillYet", { n: formatNumber(l.receivedQty - l.billedQty) })}{l.beforeOpening ? ` · ${t("sup.beforeOpening")}` : ""}</span>
                      </p>
                      <Input inputMode="numeric" dir="ltr" label={t("sup.quantity")} value={x.quantity} onChange={(e) => put({ quantity: e.target.value })} />
                      <Input inputMode="decimal" dir="ltr" label={t("sup.price")} value={x.price} onChange={(e) => put({ price: e.target.value })} />
                    </div>
                  );
                })}
              </fieldset>
            ) : null}
            {typed.map((x, i) => {
              const put = (patch: Partial<Typed>) => setTyped((s) => s.map((y, j) => (j === i ? { ...y, ...patch } : y)));
              return (
                <div key={i} className="grid grid-cols-2 items-end gap-2 sm:grid-cols-[1fr_6rem_8rem]">
                  <div className="col-span-2 sm:col-span-1"><Input label={t("sup.lineText")} value={x.description} maxLength={200} onChange={(e) => put({ description: e.target.value })} /></div>
                  <Input inputMode="numeric" dir="ltr" label={t("sup.quantity")} value={x.quantity} onChange={(e) => put({ quantity: e.target.value })} />
                  <Input inputMode="decimal" dir="ltr" label={t("sup.price")} value={x.price} onChange={(e) => put({ price: e.target.value })} />
                </div>
              );
            })}
            {extras.map((x, i) => {
              const put = (patch: Partial<Extra>) => setExtras((s) => s.map((y, j) => (j === i ? { ...y, ...patch } : y)));
              return (
                <div key={i} className="grid grid-cols-2 items-end gap-2 sm:grid-cols-3">
                  <Select label={t("sup.extra")} value={x.kind} onChange={(e) => put({ kind: e.target.value })} options={EXTRA_KINDS.map((k) => ({ value: k, label: t(`sup.extra.${k}`) }))} />
                  <Input inputMode="decimal" dir="ltr" label={t("sup.amount")} value={x.amount} onChange={(e) => put({ amount: e.target.value })} />
                  {orders.length > 0 ? <Select label={t("sup.forOrder")} value={x.poId} onChange={(e) => put({ poId: e.target.value })} options={[{ value: "", label: "—" }, ...orders.map(([value, label]) => ({ value, label }))]} /> : null}
                </div>
              );
            })}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outlined" onClick={() => setTyped((s) => [...s, { description: "", quantity: "1", price: "" }])}>{t("sup.addLine")}</Button>
              <Button size="sm" variant="outlined" onClick={() => setExtras((s) => [...s, { kind: "freight", amount: "", poId: "" }])}>{t("sup.addExtra")}</Button>
            </div>
            <p className="font-semibold">{t("sup.billTotal")} <bdi dir="ltr">{billOk ? formatMoney(billTotal, account.currency) : "—"}</bdi></p>
          </>
        ) : null}

        {what === "credit" && f.creditBy === "goods" ? (
          <>
            {(billLines.data?.lines ?? []).filter((l) => l.kind === "goods" && l.quantity! > l.returnedQty).map((l) => (
              <Input key={l.id} inputMode="numeric" dir="ltr" value={given[l.id] ?? ""} onChange={(e) => setGiven((s) => ({ ...s, [l.id]: e.target.value }))}
                label={t("sup.giveBack", { what: l.sku ?? l.description ?? "", n: formatNumber(l.quantity! - l.returnedQty) })} />
            ))}
            <p className="text-body2 text-ink-600">{t("sup.returnHint")}</p>
          </>
        ) : null}

        {what === "pay" || what === "refund" ? (
          <Select label={t(what === "pay" ? "sup.payFrom" : "sup.refundTo")} value={f.cash} onChange={(e) => set({ cash: e.target.value })}
            options={[{ value: "", label: t("sup.noAccount") }, ...boxes.map((a) => ({ value: a.id, label: `${a.name} · ${formatMoney(a.balanceMinor, a.currency)}` }))]} />
        ) : null}
        {what === "pay" ? <Input dir="ltr" label={t("sup.reference")} value={f.reference} maxLength={80} onChange={(e) => set({ reference: e.target.value })} /> : null}
        {ask.what === "pay" && !ask.bill && bills.length > 0 ? (
          <label className="flex items-center gap-2 text-body2"><input type="checkbox" checked={f.oldest} onChange={(e) => set({ oldest: e.target.checked })} />{t("sup.oldest")}</label>
        ) : null}
        {what === "pay" && amount ? (
          <ul role="list" className="text-body2 text-ink-700">
            {covers.map((c) => <li key={c.debitId}>{t("sup.covers", { what: account.open.find((e) => e.id === c.debitId)?.documentNumber ?? t("sup.kind.opening") })} <bdi dir="ltr">{formatMoney(c.amountMinor, account.currency)}</bdi></li>)}
            {amount > covers.reduce((s, c) => s + c.amountMinor, 0) ? <li>{t("sup.restWaits")} <bdi dir="ltr">{formatMoney(amount - covers.reduce((s, c) => s + c.amountMinor, 0), account.currency)}</bdi></li> : null}
          </ul>
        ) : null}
        {what === "use" ? (
          <Select label={t("sup.kind.bill")} value={f.debit} onChange={(e) => set({ debit: e.target.value })}
            options={bills.map((b) => ({ value: b.id, label: `${b.documentNumber ?? t(`sup.kind.${b.kind}`)} · ${formatMoney(b.openMinor, b.currency)}` }))} />
        ) : null}
        {what === "check" ? <p className="text-body2 text-ink-600">{t("sup.checkHint")}</p> : null}
        {ask.what === "reverse" ? <p className="text-body2 text-ink-600">{t(ask.entry.cashAccount ? "sup.reverseCashHint" : "sup.reverseHint")}</p> : null}
        {what === "use" ? null : (
          <Input label={t(what === "free" || what === "reverse" ? "sup.reason" : what === "correct" ? "sup.source" : what === "credit" && f.creditBy === "amount" ? "sup.creditFor" : "sup.note")}
            value={f.note} maxLength={500} onChange={(e) => set({ note: e.target.value })} />
        )}
      </div>
    </Modal>
  );
}
