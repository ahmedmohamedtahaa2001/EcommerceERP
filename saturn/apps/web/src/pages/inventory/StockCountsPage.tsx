import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { approveCount, askRecount, listCounts, openCount, openDueCounts, submitCount, type StockCount } from "../../lib/api/counts";
import { listLocations } from "../../lib/api/inventory";
import { problemMessage } from "../../lib/api/problem-message";
import { useSession } from "../../lib/auth/store";
import { formatDayAndTime, formatNumber } from "../../lib/format";
import { useLocale, useT } from "../../lib/i18n";
import { Button, Card, ConfirmDialog, EmptyState, ErrorState, Input, PageHeader, Skeleton, Table, Tag, TD, TH, THead, TR, useToast } from "../../components/ui";

const TONES = { open: "info", counted: "warning", approved: "success", adjusted: "success", rejected: "neutral" } as const;
const signed = (n: number) => `${n > 0 ? "+" : ""}${formatNumber(n)}`;

/**
 * Stock counts of one location: count without seeing the system's number,
 * then another person compares and approves. Approval corrects the stock.
 */
export function StockCountsPage() {
  const t = useT();
  const { locale } = useLocale();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const { session } = useSession();
  const canWrite = session?.user.permissions?.includes("inventory:write") ?? false;
  const locations = useQuery({ queryKey: ["locations"], queryFn: listLocations });
  const [picked, setPicked] = useState("");
  const locationId = picked || locations.data?.locations[0]?.id || "";
  const q = useQuery({ queryKey: ["stock-counts", locationId], queryFn: () => listCounts(locationId), enabled: locationId !== "" });
  const [sku, setSku] = useState("");
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [again, setAgain] = useState<StockCount | null>(null);
  const [reason, setReason] = useState("");

  const refresh = () => {
    for (const key of ["stock-counts", "balances", "movements", "availability"]) void qc.invalidateQueries({ queryKey: [key] });
  };
  const onError = (e: unknown) => {
    showToast("error", problemMessage(e, t("count.error")));
    refresh();
  };
  const due = useMutation({
    mutationFn: () => openDueCounts(locationId),
    onSuccess: (r) => {
      showToast(r.created > 0 ? "success" : "info", r.created > 0
        ? t(r.stillDue > 0 ? "count.dueMore" : "count.dueDone", { n: formatNumber(r.created), more: formatNumber(r.stillDue) })
        : t("count.dueNone"));
      refresh();
    },
    onError,
  });
  const add = useMutation({ mutationFn: () => openCount(locationId, sku.trim()), onSuccess: () => { setSku(""); refresh(); }, onError });
  const submit = useMutation({
    mutationFn: (a: { id: string; qty: number }) => submitCount(a.id, a.qty),
    onSuccess: (r) => { setAmounts(({ [r.id]: _done, ...rest }) => rest); showToast("success", t("count.sent")); refresh(); },
    onError,
  });
  const approve = useMutation({
    mutationFn: approveCount,
    onSuccess: (r) => { showToast("success", r.variance === 0 ? t("count.approvedSame") : t("count.approvedDiff", { n: signed(r.variance) })); refresh(); },
    onError,
  });
  const recount = useMutation({
    mutationFn: () => askRecount(again!.id, reason.trim()),
    onSuccess: () => { setAgain(null); showToast("success", t("count.reopened")); refresh(); },
    onError,
  });

  const counts = q.data?.cycleCounts ?? [];
  const open = counts.filter((c) => c.status === "open");
  const waiting = counts.filter((c) => c.status === "counted");
  const done = counts.filter((c) => c.status !== "open" && c.status !== "counted").slice(0, 50);
  const name = (c: StockCount) => (locale === "ar" ? c.nameAr || c.nameEn : c.nameEn || c.nameAr);
  const item = (c: StockCount) => (
    <>
      {name(c)}
      <bdi dir="ltr" className="block w-fit font-mono text-caption text-ink-600">{c.sku}</bdi>
    </>
  );
  const moment = (iso: string) => t("orders.placedAt", formatDayAndTime(iso));
  const send = (e: FormEvent, id: string) => {
    e.preventDefault();
    const text = (amounts[id] ?? "").trim();
    if (/^\d+$/.test(text)) submit.mutate({ id, qty: Number(text) });
  };

  return (
    <div className="space-y-6">
      <PageHeader title={t("count.title")} description={t("count.description")} />
      <Card className="flex flex-wrap items-end gap-3 p-4">
        <label className="flex flex-col gap-1 text-body2">
          <span className="font-semibold">{t("count.location")}</span>
          <select value={locationId} onChange={(e) => setPicked(e.target.value)} className="h-10 rounded border border-ink-300 bg-surface px-2">
            {(locations.data?.locations ?? []).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </label>
        {canWrite && locationId ? (
          <>
            <Button loading={due.isPending} onClick={() => due.mutate()}>{t("count.due")}</Button>
            <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
              <Input dir="ltr" label={t("count.sku")} value={sku} onChange={(e) => setSku(e.target.value)} />
              <Button type="submit" variant="outlined" loading={add.isPending} disabled={!sku.trim()}>{t("count.add")}</Button>
            </form>
          </>
        ) : null}
        <p className="w-full text-caption text-ink-600">{t("count.howTo")}</p>
      </Card>

      {q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : q.isLoading || locations.isLoading ? <Skeleton className="h-60" /> : (
        <>
          <Card className="p-4">
            <h2 className="mb-2 font-semibold">{t("count.toCount", { n: formatNumber(open.length) })}</h2>
            {open.length === 0 ? <EmptyState title={t("count.nothingOpen")} description={t("count.nothingOpenHint")} /> : (
              <Table ariaLabel={t("count.toCount", { n: formatNumber(open.length) })}>
                <THead><TR><TH>{t("count.item")}</TH><TH>{t("count.found")}</TH></TR></THead>
                <tbody>
                  {open.map((c) => (
                    <TR key={c.id}>
                      <TD>{item(c)}</TD>
                      <TD>
                        {canWrite ? (
                          <form className="flex items-center gap-2" onSubmit={(e) => send(e, c.id)}>
                            <input inputMode="numeric" pattern="[0-9]*" aria-label={t("count.foundOf", { sku: c.sku })} value={amounts[c.id] ?? ""}
                              onChange={(e) => setAmounts((s) => ({ ...s, [c.id]: e.target.value }))}
                              className="h-10 w-24 rounded border border-ink-300 bg-surface px-2" />
                            <Button type="submit" size="sm" disabled={submit.isPending || !/^\d+$/.test((amounts[c.id] ?? "").trim())}>{t("count.send")}</Button>
                          </form>
                        ) : "—"}
                      </TD>
                    </TR>
                  ))}
                </tbody>
              </Table>
            )}
          </Card>

          {waiting.length > 0 ? (
            <Card className="p-4">
              <h2 className="mb-1 font-semibold">{t("count.waiting", { n: formatNumber(waiting.length) })}</h2>
              <p className="mb-2 text-body2 text-ink-600">{t("count.waitingHint")}</p>
              <Table ariaLabel={t("count.waiting", { n: formatNumber(waiting.length) })}>
                <THead><TR><TH>{t("count.item")}</TH><TH>{t("count.found")}</TH><TH>{t("count.system")}</TH><TH>{t("count.variance")}</TH><TH>{t("count.countedBy")}</TH><TH /></TR></THead>
                <tbody>
                  {waiting.map((c) => {
                    const own = c.countedById !== null && c.countedById === session?.user.id;
                    return (
                      <TR key={c.id}>
                        <TD>{item(c)}</TD>
                        <TD>{formatNumber(c.countedQty ?? 0)}</TD>
                        <TD>{formatNumber(c.stockQty ?? 0)}</TD>
                        <TD className={c.variance ? "font-semibold text-alert" : "text-success"}>
                          <bdi dir="ltr">{signed(c.variance ?? 0)}</bdi>
                          {c.movedSince ? <span className="block text-caption font-normal text-ink-600">{t("count.moved", { n: signed(c.movedSince) })}</span> : null}
                        </TD>
                        <TD>{c.countedBy ?? "—"}{c.countedAt ? <span className="block text-caption text-ink-600">{moment(c.countedAt)}</span> : null}</TD>
                        <TD>
                          {q.data?.canApprove && canWrite ? (
                            <div className="flex flex-wrap justify-end gap-1">
                              {own ? <span className="text-caption text-ink-600">{t("count.own")}</span> : (
                                <Button size="sm" disabled={approve.isPending} onClick={() => approve.mutate(c.id)}>{t("count.approve")}</Button>
                              )}
                              <Button size="sm" variant="text" onClick={() => { setReason(""); setAgain(c); }}>{t("count.recount")}</Button>
                            </div>
                          ) : null}
                        </TD>
                      </TR>
                    );
                  })}
                </tbody>
              </Table>
            </Card>
          ) : null}

          {done.length > 0 ? (
            <Card className="p-4">
              <h2 className="mb-2 font-semibold">{t("count.done")}</h2>
              <Table ariaLabel={t("count.done")}>
                <THead><TR><TH>{t("count.item")}</TH><TH>{t("count.found")}</TH><TH>{t("count.variance")}</TH><TH>{t("count.result")}</TH></TR></THead>
                <tbody>
                  {done.map((c) => (
                    <TR key={c.id}>
                      <TD>{item(c)}</TD>
                      <TD>{c.countedQty === null ? "—" : formatNumber(c.countedQty)}</TD>
                      <TD><bdi dir="ltr">{c.variance === null ? "—" : signed(c.variance)}</bdi></TD>
                      <TD>
                        <Tag tone={TONES[c.status]}>{t(`count.status.${c.status}`)}</Tag>
                        <span className="block text-caption text-ink-600">{c.rejectReason ?? c.approvedBy ?? ""}</span>
                      </TD>
                    </TR>
                  ))}
                </tbody>
              </Table>
            </Card>
          ) : null}
        </>
      )}

      <ConfirmDialog
        open={again !== null}
        onClose={() => setAgain(null)}
        onConfirm={() => recount.mutate()}
        title={t("count.recountTitle", { sku: again?.sku ?? "" })}
        body={<Input label={t("count.reason")} value={reason} onChange={(e) => setReason(e.target.value)} />}
        confirmLabel={t("count.recount")}
        confirmDisabled={reason.trim().length < 3}
        loading={recount.isPending}
      />
    </div>
  );
}
