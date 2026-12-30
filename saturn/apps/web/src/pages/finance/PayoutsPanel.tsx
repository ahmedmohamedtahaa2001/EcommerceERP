import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { ApiError } from "../../lib/api/client";
import {
  createPayout, explainPayout, linkPayout, listPayouts, PAYOUT_CARRIERS, reversePayout, unlinkPayout,
  type Payout, type PayoutState, type PayoutStatement,
} from "../../lib/api/payouts";
import { problemCode, problemMessage } from "../../lib/api/problem-message";
import { useRequestKey } from "../../lib/api/request-key";
import { useSession } from "../../lib/auth/store";
import { toMinor } from "../../lib/filters";
import { formatDate, formatMoney, formatNumber, isoDay } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Button, Card, ConfirmDialog, EmptyState, ErrorState, Input, Modal, Skeleton, Table, Tag, TD, TH, THead, TR, useToast } from "../../components/ui";

const TONES: Record<PayoutState, "info" | "success" | "warning" | "neutral"> = {
  open: "warning", matched: "success", explained: "info", reversed: "neutral", reversal: "neutral",
};
const dayText = (iso: string) => formatDate(iso, undefined, { year: "numeric", month: "short", day: "numeric" });
const field = "h-10 rounded border border-ink-300 bg-surface px-2";

/**
 * Money that reached the business from a courier, beside what the imported
 * statements say it should have paid. Entered by hand; never edited, only
 * taken back. It changes no order and no profit figure.
 */
export function PayoutsPanel() {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const { session } = useSession();
  const canWrite = session?.user.permissions?.includes("finance:write") ?? false;
  const q = useQuery({ queryKey: ["courier-payouts"], queryFn: listPayouts });
  const empty = { carrier: "bosta", receivedOn: isoDay(new Date()), amount: "", reference: "", note: "" };
  const [form, setForm] = useState(empty);
  const [same, setSame] = useState(false);
  const [ask, setAsk] = useState<{ kind: "reverse" | "explain"; payout: Payout } | null>(null);
  const [reason, setReason] = useState("");
  const [linking, setLinking] = useState<Payout | null>(null);
  const requestKey = useRequestKey();
  const refresh = () => void qc.invalidateQueries({ queryKey: ["courier-payouts"] });
  const onError = (e: unknown) => {
    showToast("error", problemMessage(e, t("payout.error")));
    refresh();
  };

  const save = useMutation({
    mutationFn: (confirmSame: boolean) => {
      const body = {
        carrier: form.carrier, receivedOn: form.receivedOn, amountMinor: toMinor(form.amount) ?? 0,
        reference: form.reference.trim(), note: form.note.trim(),
      };
      return createPayout({ ...body, confirmSame }, requestKey.keyFor(body));
    },
    onSuccess: () => {
      requestKey.saved();
      setSame(false);
      setForm({ ...empty, carrier: form.carrier });
      showToast("success", t("payout.saved"));
      refresh();
    },
    onError: (e) => {
      if (e instanceof ApiError && problemCode(e) === "payout-looks-same") {
        setSame(true);
        showToast("info", t("payout.same.title"));
        return;
      }
      onError(e);
    },
  });
  const settle = useMutation({
    mutationFn: () => (ask!.kind === "reverse" ? reversePayout : explainPayout)(ask!.payout.id, reason.trim()),
    onSuccess: () => {
      showToast("success", t(ask!.kind === "reverse" ? "payout.reversed" : "payout.explained"));
      setAsk(null);
      refresh();
    },
    onError,
  });
  const unlink = useMutation({
    mutationFn: (a: { id: string; fileId: string }) => unlinkPayout(a.id, a.fileId),
    onSuccess: refresh,
    onError,
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate(false);
  };
  const carrierName = (code: string) => t(`payout.carrier.${code}`);
  const statementOf = (fileId: string) => q.data?.statements.find((s) => s.fileId === fileId);
  const openAsk = (kind: "reverse" | "explain", payout: Payout) => { setReason(""); setAsk({ kind, payout }); };

  if (q.isError && !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-60" />;
  const { payouts, statements, totals } = q.data;

  return (
    <div className="space-y-6">
      {canWrite ? (
        <Card className="p-4">
          <h2 className="font-semibold">{t("payout.add")}</h2>
          <p className="mb-3 text-body2 text-ink-600">{t("payout.addHint")}</p>
          <form className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_1.4fr_1.6fr_auto]" onSubmit={submit}>
            <label className="flex flex-col gap-1 text-body2">
              <span className="font-semibold">{t("codr.carrier")}</span>
              <select className={field} value={form.carrier} onChange={(e) => setForm({ ...form, carrier: e.target.value })}>
                {PAYOUT_CARRIERS.map((c) => <option key={c} value={c}>{carrierName(c)}</option>)}
              </select>
            </label>
            <Input type="date" label={t("payout.receivedOn")} max={isoDay(new Date())} value={form.receivedOn} onChange={(e) => setForm({ ...form, receivedOn: e.target.value })} />
            <Input dir="ltr" inputMode="decimal" label={t("payout.amount")} value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
            <Input label={t("payout.reference")} value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} />
            <Input label={t("payout.note")} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
            <Button type="submit" loading={save.isPending} disabled={!toMinor(form.amount) || !form.receivedOn}>{t("payout.save")}</Button>
          </form>
        </Card>
      ) : null}

      {totals.length > 0 ? (
        <Card className="p-4">
          <h2 className="mb-2 font-semibold">{t("payout.totals")}</h2>
          <Table ariaLabel={t("payout.totals")}>
            <THead><TR><TH>{t("codr.carrier")}</TH><TH>{t("payout.expected")}</TH><TH>{t("payout.received")}</TH><TH>{t("payout.difference")}</TH></TR></THead>
            <tbody>
              {totals.map((x) => (
                <TR key={`${x.carrier}-${x.currency}`}>
                  <TD>{carrierName(x.carrier)}</TD>
                  <TD>{x.expectedMinor === null ? <span className="text-ink-600">{t("payout.noStatement")}</span> : formatMoney(x.expectedMinor, x.currency)}</TD>
                  <TD>{formatMoney(x.receivedMinor, x.currency)}</TD>
                  <TD className={(x.differenceMinor ?? 0) < 0 ? "font-semibold text-alert" : ""}>{x.differenceMinor === null ? t("money.unknown") : formatMoney(x.differenceMinor, x.currency)}</TD>
                </TR>
              ))}
            </tbody>
          </Table>
        </Card>
      ) : null}

      <Card className="p-4">
        <h2 className="mb-2 font-semibold">{t("payout.list")}</h2>
        {payouts.length === 0 ? <EmptyState title={t("payout.empty")} description={t("payout.emptyHint")} /> : (
          <Table ariaLabel={t("payout.list")}>
            <THead><TR><TH>{t("payout.receivedOn")}</TH><TH>{t("codr.carrier")}</TH><TH>{t("payout.amount")}</TH><TH>{t("payout.reference")}</TH><TH>{t("codr.col.status")}</TH><TH /></TR></THead>
            <tbody>
              {payouts.map((p) => {
                const live = canWrite && p.state !== "reversed" && p.state !== "reversal";
                return (
                  <TR key={p.id}>
                    <TD>{dayText(p.receivedOn)}</TD>
                    <TD>{carrierName(p.carrier)}</TD>
                    <TD className={p.state === "reversed" ? "text-ink-500 line-through" : "font-semibold"}><bdi>{formatMoney(p.amountMinor, p.currency)}</bdi></TD>
                    <TD>
                      <bdi>{p.reference ?? "—"}</bdi>
                      {p.note ? <span className="block text-caption text-ink-600">{p.note}</span> : null}
                      {p.createdBy ? <span className="block text-caption text-ink-500">{t("payout.by", { name: p.createdBy })}</span> : null}
                    </TD>
                    <TD>
                      <Tag tone={TONES[p.state]}>{t(`payout.state.${p.state}`)}</Tag>
                      {p.reverseReason ?? p.explanation ? <span className="block text-caption text-ink-600">{p.reverseReason ?? p.explanation}</span> : null}
                      {p.statements.map((s) => (
                        <span key={s.fileId} className="flex items-center gap-2 text-caption text-ink-700">
                          {t("payout.pays", { amount: formatMoney(s.amountMinor, p.currency), day: dayText(statementOf(s.fileId)?.importedAt ?? p.createdAt) })}
                          {live ? <button type="button" className="text-primary underline" disabled={unlink.isPending} onClick={() => unlink.mutate({ id: p.id, fileId: s.fileId })}>{t("payout.unlink")}</button> : null}
                        </span>
                      ))}
                    </TD>
                    <TD>
                      {live ? (
                        <div className="flex flex-wrap justify-end gap-1">
                          {p.state !== "matched" && statements.some((s) => s.carrier === p.carrier && s.currency === p.currency && s.differenceMinor < 0) ? (
                            <Button size="sm" variant="outlined" onClick={() => setLinking(p)}>{t("payout.link")}</Button>
                          ) : null}
                          {p.state !== "matched" ? <Button size="sm" variant="text" onClick={() => openAsk("explain", p)}>{t("payout.explain")}</Button> : null}
                          <Button size="sm" variant="text" onClick={() => openAsk("reverse", p)}>{t("payout.reverse")}</Button>
                        </div>
                      ) : null}
                    </TD>
                  </TR>
                );
              })}
            </tbody>
          </Table>
        )}
      </Card>

      {statements.length > 0 ? (
        <Card className="p-4">
          <h2 className="mb-2 font-semibold">{t("payout.statements")}</h2>
          <Table ariaLabel={t("payout.statements")}>
            <THead><TR><TH>{t("payout.imported")}</TH><TH>{t("codr.carrier")}</TH><TH>{t("payout.lines")}</TH><TH>{t("payout.expected")}</TH><TH>{t("payout.received")}</TH><TH>{t("payout.difference")}</TH></TR></THead>
            <tbody>
              {statements.map((s) => (
                <TR key={`${s.fileId}-${s.currency}`}>
                  <TD>{dayText(s.importedAt)}</TD>
                  <TD>{carrierName(s.carrier)}</TD>
                  <TD>{formatNumber(s.lines)}</TD>
                  <TD>{formatMoney(s.expectedMinor, s.currency)}</TD>
                  <TD>{formatMoney(s.receivedMinor, s.currency)}</TD>
                  <TD className={s.differenceMinor < 0 ? "font-semibold text-alert" : ""}>{formatMoney(s.differenceMinor, s.currency)}</TD>
                </TR>
              ))}
            </tbody>
          </Table>
        </Card>
      ) : null}

      <ConfirmDialog
        open={same}
        onClose={() => setSame(false)}
        onConfirm={() => save.mutate(true)}
        title={t("payout.same.title")}
        body={t("payout.same.body")}
        confirmLabel={t("payout.same.confirm")}
        loading={save.isPending}
      />
      <ConfirmDialog
        open={ask !== null}
        onClose={() => setAsk(null)}
        onConfirm={() => settle.mutate()}
        title={ask ? t(`payout.${ask.kind}Title`, { amount: formatMoney(ask.payout.amountMinor, ask.payout.currency) }) : ""}
        body={
          <div className="space-y-3">
            <p>{t(ask?.kind === "explain" ? "payout.explainBody" : "payout.reverseBody")}</p>
            <Input label={t("payout.reason")} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
        }
        confirmLabel={t(ask?.kind === "explain" ? "payout.explain" : "payout.reverse")}
        confirmDisabled={reason.trim().length < 3}
        loading={settle.isPending}
      />
      {linking ? (
        <LinkDialog
          payout={linking}
          statements={statements.filter((s) => s.carrier === linking.carrier && s.currency === linking.currency && s.differenceMinor < 0 && !linking.statements.some((l) => l.fileId === s.fileId))}
          onClose={() => setLinking(null)}
          onDone={() => { setLinking(null); refresh(); }}
        />
      ) : null}
    </div>
  );
}

function LinkDialog({ payout, statements, onClose, onDone }: { payout: Payout; statements: PayoutStatement[]; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const { showToast } = useToast();
  const left = payout.amountMinor - payout.linkedMinor;
  const most = (s: PayoutStatement | undefined) => (s ? Math.min(left, -s.differenceMinor) : 0);
  const [fileId, setFileId] = useState(statements[0]?.fileId ?? "");
  const [amount, setAmount] = useState((most(statements[0]) / 100).toFixed(2));
  const link = useMutation({
    mutationFn: () => linkPayout(payout.id, fileId, toMinor(amount) ?? 0),
    onSuccess: () => { showToast("success", t("payout.linked")); onDone(); },
    onError: (e) => showToast("error", problemMessage(e, t("payout.error"))),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={t("payout.linkTitle")}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>{t("action.cancel")}</Button>
          <Button loading={link.isPending} disabled={!fileId || !toMinor(amount)} onClick={() => link.mutate()}>{t("payout.link")}</Button>
        </div>
      }
    >
      <div className="space-y-3">
        <p>{t("payout.linkLeft", { amount: formatMoney(left, payout.currency) })}</p>
        <label className="flex flex-col gap-1 text-body2">
          <span className="font-semibold">{t("payout.statement")}</span>
          <select className={field} value={fileId} onChange={(e) => {
            setFileId(e.target.value);
            setAmount((most(statements.find((s) => s.fileId === e.target.value)) / 100).toFixed(2));
          }}>
            {statements.map((s) => (
              <option key={s.fileId} value={s.fileId}>{t("payout.statementOption", { day: dayText(s.importedAt), amount: formatMoney(-s.differenceMinor, s.currency) })}</option>
            ))}
          </select>
        </label>
        <Input dir="ltr" inputMode="decimal" label={t("payout.amount")} value={amount} onChange={(e) => setAmount(e.target.value)} />
      </div>
    </Modal>
  );
}
