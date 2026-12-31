import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";

import { Button, Card, ConfirmDialog, EmptyState, ErrorState, Input, Select, Skeleton, StatCard, Table, Tag, TD, TH, THead, TR, useToast } from "../../../components/ui";
import { getCartSettings, getCartStats, listCarts, saveCartSettings, settleCart, tryCarts, type CartRow, type CartRunReport, type CartSettings } from "../../../lib/api/carts";
import { problemMessage } from "../../../lib/api/problem-message";
import { useCan } from "../../../lib/auth/use-can";
import { formatDate, formatMoney, formatNumber, formatRelative } from "../../../lib/format";
import { useLocale, useT } from "../../../lib/i18n";
import { SettleDialog } from "../SettleDialog";

const TONE = { pending: "info", sent: "info", recovered: "success", skipped: "neutral", expired: "neutral", uncertain: "warning" } as const;
const STATUSES = ["pending", "sent", "uncertain", "recovered", "skipped", "expired"] as const;
/** Reasons in the reader's words; for others the provider's own words are shown. */
const WHY = ["no_phone", "no_link", "opted_out", "no_consent", "newer_cart", "before_start", "too_old", "undelivered", "closed_by_person", "marketing_limit", "message_refused", "gave_up", "not_connected", "cut_off", "no_answer", "provider"];
const NUMBERS = [["firstDelayMinutes", 15, 10080], ["maxSends", 1, 3], ["followUpHours", 4, 168], ["maxAgeHours", 1, 336]] as const;

/** Carts people left in the store, and the reminders about them. Off until the owner decides whom to write to. */
export function CartsTab({ canManage }: { canManage: boolean }) {
  const t = useT();
  const { locale } = useLocale();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const canAct = useCan("orders:write");
  const [status, setStatus] = useState("");
  const [draft, setDraft] = useState<CartSettings | null>(null);
  const [starting, setStarting] = useState(false);
  const [settling, setSettling] = useState<CartRow | null>(null);
  const [trial, setTrial] = useState<CartRunReport | null>(null);
  const stored = useQuery({ queryKey: ["cart-settings"], queryFn: getCartSettings });
  const stats = useQuery({ queryKey: ["carts", "stats"], queryFn: getCartStats });
  const carts = useQuery({ queryKey: ["carts", status], queryFn: () => listCarts(status), refetchInterval: 60_000 });
  const onError = (e: unknown) => showToast("error", problemMessage(e, t("fl.error")));
  const save = useMutation({
    mutationFn: (s: Partial<CartSettings>) => saveCartSettings(s),
    onSuccess: (r) => { qc.setQueryData(["cart-settings"], r); setDraft(null); showToast("success", t("rc.saved")); },
    onError,
    onSettled: () => setStarting(false),
  });
  const look = useMutation({ mutationFn: tryCarts, onSuccess: (r) => { setTrial(r); void qc.invalidateQueries({ queryKey: ["carts"] }); }, onError });
  const settle = useMutation({
    mutationFn: (v: { id: string; outcome: "arrived" | "closed" }) => settleCart(v.id, v.outcome),
    onSuccess: () => showToast("success", t("st.done")),
    onError,
    onSettled: () => { setSettling(null); void qc.invalidateQueries({ queryKey: ["carts"] }); },
  });
  if (stored.isError && !stored.data) return <ErrorState error={stored.error} onRetry={() => void stored.refetch()} />;
  if (!stored.data) return <Skeleton className="h-80" />;
  const { missing } = stored.data;
  const s = draft ?? stored.data.settings;
  const set = (part: Partial<CartSettings>) => setDraft({ ...s, ...part });
  const wrong = NUMBERS.some(([k, min, max]) => !Number.isInteger(s[k]) || s[k] < min || s[k] > max);
  const { enabled: on, since: _since, ...changes } = s;
  const why = (code: string) => (WHY.includes(code) ? t(`ct.why.${code}`) : null);
  return (
    <div className="space-y-5">
      <Card className={`space-y-4 p-4 ${on ? "border border-success" : ""}`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 basis-72">
            <h2 className="font-semibold">{t("ct.title")} <Tag tone={on ? "success" : "neutral"}>{t(on ? "rc.on" : "rc.off")}</Tag></h2>
            <p className="mt-1 text-body2 text-ink-600">{t("ct.hint")}</p>
            {on && s.since ? <p className="mt-1 text-caption text-ink-600">{t("ct.since", { when: formatDate(s.since) })}</p> : null}
          </div>
          <div className="flex flex-wrap gap-2">
            {canAct ? <Button variant="outlined" loading={look.isPending} onClick={() => look.mutate()}>{t("ct.try")}</Button> : null}
            {!canManage ? null : on
              ? <Button variant="danger-outlined" loading={save.isPending} onClick={() => save.mutate({ enabled: false })}>{t("ct.off")}</Button>
              : <Button disabled={missing.length > 0 || s.audience === null || draft !== null} onClick={() => setStarting(true)}>{t("ct.on")}</Button>}
          </div>
        </div>
        {missing.length > 0 ? (
          <ul className="space-y-1 rounded-md bg-warning-light p-3 text-caption text-warning-dark">
            {missing.map((m) => <li key={m}>{t(`ct.missing.${m}`)}</li>)}
            {canManage ? <li><Link to="/connections" className="underline">{t("ct.open")}</Link></li> : null}
          </ul>
        ) : null}
        <fieldset disabled={!canManage} className="grid min-w-0 gap-4 lg:grid-cols-2">
          <div className="space-y-2">
            <p className="text-body2 font-semibold">{t("ct.audience")}</p>
            {(["opted_in", "not_opted_out"] as const).map((a) => (
              <label key={a} className="flex items-start gap-2 text-body2">
                <input type="radio" name="cart-audience" className="mt-1" checked={s.audience === a} onChange={() => set({ audience: a })} />
                <span>{t(`ct.audience.${a}`)}<span className="block text-caption text-ink-600">{t(`ct.audience.${a}.hint`)}</span></span>
              </label>
            ))}
            <p className="rounded-md bg-info-light p-2.5 text-caption text-info-dark">{t("ct.audience.note")}</p>
          </div>
          <div className="grid content-start gap-3 sm:grid-cols-2">
            {NUMBERS.map(([k, min, max]) => (
              <Input key={k} type="number" min={min} max={max} label={t(`ct.${k}`)} hint={t("ct.range", { min: formatNumber(min), max: formatNumber(max) })} value={String(s[k])} onChange={(e) => set({ [k]: Math.trunc(Number(e.target.value)) })} />
            ))}
          </div>
        </fieldset>
        {draft ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button loading={save.isPending} disabled={wrong} onClick={() => save.mutate(changes)}>{t("rc.save")}</Button>
            <Button variant="ghost" onClick={() => setDraft(null)}>{t("action.cancel")}</Button>
            {!on ? <span className="text-caption text-ink-600">{t("ct.saveFirst")}</span> : null}
          </div>
        ) : null}
      </Card>

      {trial ? (
        <Card className="space-y-3 p-4">
          <div className="flex items-start justify-between gap-3">
            <div><h2 className="font-semibold">{t("ct.trial.title")}</h2><p className="text-caption text-ink-600">{t("ct.trial.hint", { n: formatNumber(trial.fetched), would: formatNumber(trial.would.length) })}</p></div>
            <Button size="sm" variant="ghost" onClick={() => setTrial(null)}>{t("action.close")}</Button>
          </div>
          {trial.truncated ? <p className="text-caption text-warning-dark">{t("ct.trial.more")}</p> : null}
          {trial.errors.map((e, i) => <p key={i} className="text-caption text-alert-dark" dir="auto">{why(e) ?? e}</p>)}
          {trial.would.slice(0, 10).map((w) => (
            <div key={`${w.id}-${w.nth}`} className="rounded-md bg-surface-subtle p-2 text-caption">
              <p className="text-ink-600">{t("ct.nth", { n: formatNumber(w.nth) })}{w.phone ? <span dir="ltr"> · {w.phone}</span> : null}</p>
              <p dir="auto" className="whitespace-pre-wrap break-words text-ink-800">{w.text ?? t("fl.said.hidden")}</p>
            </div>
          ))}
        </Card>
      ) : null}

      {stats.data ? (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <StatCard label={t("ct.stat.carts")} value={formatNumber(stats.data.carts)} />
          <StatCard label={t("ct.stat.messaged")} value={formatNumber(stats.data.messaged)} />
          <StatCard label={t("ct.stat.back")} value={formatNumber(stats.data.recoveredAfterMessage)} />
          <StatCard label={t("ct.stat.value")} value={stats.data.currency ? formatMoney(Math.round(stats.data.recoveredValue * 100), stats.data.currency) : "—"} />
        </div>
      ) : null}
      <p className="text-caption text-ink-600">{t("ct.stat.hint")}</p>

      <Card className="p-0">
        <div className="w-56 p-4"><Select label={t("rc.col.status")} value={status} onChange={(e) => setStatus(e.target.value)} options={[{ value: "", label: t("fl.status.all") }, ...STATUSES.map((x) => ({ value: x, label: t(`ct.status.${x}`) }))]} /></div>
        {carts.isError && !carts.data ? <ErrorState error={carts.error} onRetry={() => void carts.refetch()} /> : !carts.data ? <Skeleton className="m-4 h-40" /> : carts.data.carts.length === 0 ? <EmptyState title={t("ct.none")} /> : (
          <Table ariaLabel={t("ct.title")}>
            <THead><TR><TH>{t("ct.col.left")}</TH><TH>{t("ct.col.customer")}</TH><TH>{t("ct.col.items")}</TH><TH>{t("rc.col.status")}</TH><TH>{t("ct.col.reminders")}</TH><TH /></TR></THead>
            <tbody>
              {carts.data.carts.map((c) => (
                <TR key={c.id}>
                  <TD>{formatRelative(c.abandonedAt)}</TD>
                  <TD><bdi>{c.customerName ?? "—"}</bdi>{c.phone ? <span dir="ltr" className="block text-caption text-ink-600">{c.phone}</span> : null}</TD>
                  <TD className="max-w-xs"><span className="line-clamp-2 break-words"><bdi>{c.items.map((i) => (i.quantity > 1 ? `${i.quantity} × ${i.title}` : i.title)).join(locale === "ar" ? "، " : ", ")}</bdi></span><span className="text-caption text-ink-600">{formatMoney(Math.round(c.total * 100), c.currency)}</span></TD>
                  <TD className="max-w-xs">
                    <Tag tone={TONE[c.status]}>{t(`ct.status.${c.status}`)}</Tag>
                    {c.recoveredOrderId ? <Link to={`/orders/${c.recoveredOrderId}`} className="ms-2 text-caption text-primary hover:underline">{t("ct.order")}</Link> : null}
                    {c.skipReason ? <span className="mt-1 block text-caption text-ink-600" dir="auto">{why(c.skipReason) ?? c.skipReason}</span> : null}
                    {c.lastError && c.status !== "recovered" ? <span className="mt-1 block break-words text-caption text-ink-600" dir="auto">{why(c.lastError) ?? c.lastError}</span> : null}
                    {c.nextTryAt && (c.status === "pending" || c.status === "sent") ? <span className="mt-1 block text-caption text-ink-600">{t("rc.next", { when: formatRelative(c.nextTryAt) })}</span> : null}
                  </TD>
                  <TD className="text-caption">
                    {c.reminders.length === 0 ? "—" : c.reminders.map((r) => (
                      <span key={`${r.nth}-${r.at}`} className="block">{t("ct.nth", { n: formatNumber(r.nth) })}: {t(`ct.sent.${r.delivery ?? r.status}`)}{r.error && why(r.error) ? ` · ${why(r.error)}` : ""} · {formatRelative(r.at)}</span>
                    ))}
                  </TD>
                  <TD>{canAct && c.status === "uncertain" ? <Button size="sm" variant="outlined" onClick={() => setSettling(c)}>{t("st.open")}</Button> : null}</TD>
                </TR>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <ConfirmDialog open={starting} onClose={() => setStarting(false)} loading={save.isPending} title={t("ct.start.title")} confirmLabel={t("ct.on")} onConfirm={() => save.mutate({ enabled: true })}
        body={<><p>{t("ct.start.body")}</p>{s.audience ? <p className="mt-2 font-semibold">{t(`ct.audience.${s.audience}`)}</p> : null}</>} />
      <SettleDialog open={settling !== null} busy={settle.isPending} onClose={() => setSettling(null)} onSettle={(outcome) => { if (settling) settle.mutate({ id: settling.id, outcome }); }} />
    </div>
  );
}
