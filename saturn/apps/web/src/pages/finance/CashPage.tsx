import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  CASH_KINDS, countCash, createCashAccount, getCash, getCashMovements, HAND_KINDS, placePayout, recordCash, reverseCash, transferCash, updateCashAccount,
  type CashAccount, type CashMovement, type WaitingPayout,
} from "../../lib/api/cash";
import { problemMessage } from "../../lib/api/problem-message";
import { useRequestKey } from "../../lib/api/request-key";
import { useCan } from "../../lib/auth/use-can";
import { toMinor } from "../../lib/filters";
import { formatDate, formatMoney, formatNumber, isoDay } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Button, Card, EmptyState, ErrorState, Input, Modal, PageHeader, Select, Skeleton, Table, Tag, TD, TH, THead, TR, useToast } from "../../components/ui";

type Ask =
  | { what: "add" }
  | { what: "edit" | "move" | "transfer" | "count"; account: CashAccount }
  | { what: "payout"; payout: WaitingPayout }
  | { what: "reverse"; movement: CashMovement };

const BLANK = { name: "", kind: "cash", holder: "", move: "expense", amount: "", day: "", note: "", to: "" };
const dayText = (iso: string) => formatDate(iso, undefined, { year: "numeric", month: "short", day: "numeric" });

/** Where the business's cash is (G19). It changes no order, no cost and no profit figure. */
export function CashPage() {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const canWrite = useCan("finance:write");
  const q = useQuery({ queryKey: ["cash"], queryFn: getCash });
  const [picked, setPicked] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [f, setF] = useState(BLANK);
  const set = (patch: Partial<typeof BLANK>) => setF((x) => ({ ...x, ...patch }));
  const requestKey = useRequestKey();

  const accounts = q.data?.accounts ?? [];
  const open = accounts.filter((a) => a.active);
  const current = accounts.find((a) => a.id === picked) ?? open[0] ?? accounts[0];
  const list = useQuery({ queryKey: ["cash", current?.id], queryFn: () => getCashMovements(current!.id), enabled: current !== undefined });

  const start = (next: Ask) => {
    setF({
      ...BLANK, day: isoDay(new Date()),
      ...(next.what === "edit" ? { name: next.account.name, holder: next.account.holder ?? "" } : {}),
      ...(next.what === "move" && next.account.lastOn === null ? { move: "opening" } : {}),
      ...(next.what === "payout" ? { to: open.length === 1 ? open[0]!.id : "" } : {}),
    });
    setAsk(next);
  };
  const minor = toMinor(f.amount);
  const save = useMutation({
    mutationFn: async (closing: boolean): Promise<unknown> => {
      const a = ask!;
      switch (a.what) {
        case "add": return createCashAccount({ name: f.name, kind: f.kind, holder: f.holder });
        case "edit": return updateCashAccount(a.account.id, { name: f.name, holder: f.holder, active: closing ? !a.account.active : a.account.active });
        case "count": return countCash({ accountId: a.account.id, countedMinor: minor!, note: f.note });
        case "payout": return placePayout({ payoutId: a.payout.id, accountId: f.to });
        case "reverse": return reverseCash(a.movement.id, f.note);
        case "move": {
          const body = { accountId: a.account.id, kind: f.move, amountMinor: minor!, occurredOn: f.day, note: f.note };
          return recordCash(body, requestKey.keyFor(body));
        }
        case "transfer": {
          const body = { fromId: a.account.id, toId: f.to, amountMinor: minor!, occurredOn: f.day, note: f.note };
          return transferCash(body, requestKey.keyFor(body));
        }
      }
    },
    onSuccess: () => {
      requestKey.saved();
      setAsk(null);
      showToast("success", t("cash.saved"));
    },
    onError: (e) => showToast("error", problemMessage(e, t("cash.error"))),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["cash"] }),
  });

  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton className="h-64" />;

  const totals = [...new Set(accounts.map((a) => a.currency))].map((currency) =>
    formatMoney(accounts.filter((a) => a.currency === currency).reduce((s, a) => s + a.balanceMinor, 0), currency));
  const what = ask?.what;
  const noteNeeded = what === "count" || what === "reverse" || (what === "move" && f.move === "expense");
  const hasAmount = what === "move" || what === "transfer" || what === "count";
  const ready =
    (!(what === "add" || what === "edit") || f.name.trim() !== "") &&
    (!hasAmount || (minor !== undefined && (what === "count" || minor > 0))) &&
    (!(what === "transfer" || what === "payout") || f.to !== "") &&
    (!noteNeeded || f.note.trim().length >= 3);
  const accountOptions = (list: CashAccount[]) => [{ value: "", label: t("form.choose") }, ...list.map((a) => ({ value: a.id, label: a.name }))];

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("nav.cash")}
        description={t("cash.description")}
        actions={canWrite ? <Button onClick={() => start({ what: "add" })}>{t("cash.add")}</Button> : undefined}
      />

      {q.data.waitingPayouts.length > 0 ? (
        <Card className="p-4">
          <h2 className="mb-2 font-semibold">{t("cash.waiting", { n: formatNumber(q.data.waitingPayouts.length) })}</h2>
          <ul role="list" className="divide-y divide-ink-200">
            {q.data.waitingPayouts.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-body2">
                <span>{t(`payout.carrier.${p.carrier}`)} · {dayText(p.receivedOn)} · <bdi dir="ltr">{formatMoney(p.amountMinor, p.currency)}</bdi></span>
                {canWrite && open.length > 0 ? <Button size="sm" onClick={() => start({ what: "payout", payout: p })}>{t("cash.place")}</Button> : null}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      {accounts.length === 0 ? (
        <Card className="p-0"><EmptyState title={t("cash.empty")} description={t("cash.emptyHint")} /></Card>
      ) : (
        <>
          <p className="text-body2 text-ink-700">{t("cash.total")} <strong dir="ltr">{totals.join(" · ")}</strong></p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {accounts.map((a) => (
              <button
                key={a.id}
                type="button"
                aria-pressed={a.id === current?.id}
                onClick={() => setPicked(a.id)}
                className={`rounded-lg border bg-surface p-4 text-start transition-colors hover:border-primary ${a.id === current?.id ? "border-primary" : "border-ink-200"}`}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-ink-900">{a.name}</span>
                  <Tag tone={a.active ? "info" : "neutral"}>{t(a.active ? `cash.kind.${a.kind}` : "cash.closed")}</Tag>
                </span>
                <span className="mt-2 block text-h5 font-semibold text-ink-900"><bdi dir="ltr">{formatMoney(a.balanceMinor, a.currency)}</bdi></span>
                <span className="text-caption text-ink-600">{a.holder ? t("cash.with", { name: a.holder }) : a.lastOn ? dayText(a.lastOn) : t("cash.noMoves")}</span>
              </button>
            ))}
          </div>
          {current ? (
            <Card className="p-0">
              <div className="flex flex-wrap items-center justify-between gap-2 p-4">
                <h2 className="font-semibold">{t("cash.movesOf", { name: current.name })}</h2>
                {canWrite ? (
                  <div className="flex flex-wrap gap-2">
                    {current.active ? (
                      <>
                        <Button size="sm" onClick={() => start({ what: "move", account: current })}>{t("cash.move")}</Button>
                        {open.length > 1 ? <Button size="sm" variant="outlined" onClick={() => start({ what: "transfer", account: current })}>{t("cash.transfer")}</Button> : null}
                        <Button size="sm" variant="outlined" onClick={() => start({ what: "count", account: current })}>{t("cash.count")}</Button>
                      </>
                    ) : null}
                    <Button size="sm" variant="ghost" onClick={() => start({ what: "edit", account: current })}>{t("cash.edit")}</Button>
                  </div>
                ) : null}
              </div>
              {list.isError ? <ErrorState error={list.error} onRetry={() => void list.refetch()} /> : !list.data ? <Skeleton className="m-4 h-24" /> : list.data.movements.length === 0 ? (
                <EmptyState title={t("cash.noMoves")} />
              ) : (
                <Table ariaLabel={t("cash.movesOf", { name: current.name })}>
                  <THead><TR><TH>{t("cash.day")}</TH><TH>{t("cash.what")}</TH><TH>{t("cash.amount")}</TH><TH>{t("cash.by")}</TH><TH /></TR></THead>
                  <tbody>
                    {list.data.movements.map((m) => (
                      <TR key={m.id}>
                        <TD>{dayText(m.occurredOn)}</TD>
                        <TD>
                          <span className="font-medium">{t(`cash.type.${m.kind}`)}{m.otherAccount ? ` · ${m.otherAccount}` : ""}</span>
                          {m.reversesId ? <Tag tone="neutral" className="ms-2">{t("cash.isReversal")}</Tag> : m.reversed ? <Tag tone="neutral" className="ms-2">{t("cash.reversed")}</Tag> : null}
                          {m.reverseReason ?? m.note ? <span className="block text-caption text-ink-600">{m.reverseReason ?? m.note}</span> : null}
                        </TD>
                        <TD><bdi dir="ltr" className={m.amountMinor < 0 ? "text-warning-dark" : "text-success"}>{m.amountMinor > 0 ? "+" : ""}{formatMoney(m.amountMinor, current.currency)}</bdi></TD>
                        <TD>{m.createdBy ?? "—"}</TD>
                        <TD>{canWrite && !m.reversesId && !m.reversed && !m.supplierEntryId ? <Button size="sm" variant="ghost" onClick={() => start({ what: "reverse", movement: m })}>{t("cash.reverse")}</Button> : null}</TD>
                      </TR>
                    ))}
                  </tbody>
                </Table>
              )}
            </Card>
          ) : null}
        </>
      )}

      <Modal
        open={ask !== null}
        onClose={() => setAsk(null)}
        title={what ? t(what === "payout" ? "cash.place" : `cash.${what}`) : ""}
        footer={
          <>
            {ask?.what === "edit" ? (
              <Button variant="ghost" loading={save.isPending} onClick={() => save.mutate(true)}>{t(ask.account.active ? "cash.close" : "cash.reopen")}</Button>
            ) : null}
            <Button loading={save.isPending} disabled={!ready} onClick={() => save.mutate(false)}>{t("cash.save")}</Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          {what === "add" || what === "edit" ? (
            <>
              <Input label={t("cash.name")} value={f.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} />
              {what === "add" ? (
                <Select label={t("cash.kind")} value={f.kind} onChange={(e) => set({ kind: e.target.value })} options={CASH_KINDS.map((k) => ({ value: k, label: t(`cash.kind.${k}`) }))} />
              ) : null}
              <Input label={t("cash.holder")} value={f.holder} maxLength={80} onChange={(e) => set({ holder: e.target.value })} />
            </>
          ) : null}
          {what === "move" ? (
            <Select label={t("cash.what")} value={f.move} onChange={(e) => set({ move: e.target.value })} options={HAND_KINDS.map((k) => ({ value: k, label: t(`cash.type.${k}`) }))} />
          ) : null}
          {ask?.what === "transfer" ? (
            <Select label={t("cash.to")} value={f.to} onChange={(e) => set({ to: e.target.value })} options={accountOptions(open.filter((a) => a.id !== ask.account.id))} />
          ) : null}
          {what === "payout" ? <Select label={t("cash.account")} value={f.to} onChange={(e) => set({ to: e.target.value })} options={accountOptions(open)} /> : null}
          {ask?.what === "count" ? (
            <p className="text-body2 text-ink-700">{t("cash.countHint")} <bdi dir="ltr">{formatMoney(ask.account.balanceMinor, ask.account.currency)}</bdi></p>
          ) : null}
          {hasAmount ? <Input inputMode="decimal" dir="ltr" label={t(what === "count" ? "cash.counted" : "cash.amount")} value={f.amount} onChange={(e) => set({ amount: e.target.value })} /> : null}
          {what === "move" || what === "transfer" ? <Input type="date" label={t("cash.day")} value={f.day} max={isoDay(new Date())} onChange={(e) => set({ day: e.target.value })} /> : null}
          {what !== "add" && what !== "edit" && what !== "payout" ? (
            <Input label={t(what === "reverse" || what === "count" ? "cash.reason" : noteNeeded ? "cash.noteNeeded" : "cash.note")} value={f.note} maxLength={500} onChange={(e) => set({ note: e.target.value })} />
          ) : null}
          {what === "move" && f.move === "expense" ? <p className="text-body2 text-ink-600">{t("cash.expenseHint")}</p> : null}
        </div>
      </Modal>
    </div>
  );
}
