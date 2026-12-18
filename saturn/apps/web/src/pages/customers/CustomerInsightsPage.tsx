import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  downloadCustomerList,
  getCustomerList,
  getDuplicates,
  getLifecycle,
  mergeCustomers,
  saveLifecycleRules,
  type LifecycleRules,
} from "../../lib/api/customer-insights";
import { filenameFromDisposition } from "../../lib/api/download";
import { problemMessage } from "../../lib/api/problem-message";
import { useSession } from "../../lib/auth/store";
import { useLocale, useT } from "../../lib/i18n";
import { formatMoney, formatNumber } from "../../lib/format";
import { Button, Card, ConfirmDialog, EmptyState, PageHeader, Skeleton, Table, Tabs, TD, TH, THead, TR, useToast, ErrorState } from "../../components/ui";

const STAGES = ["new", "first_time", "repeat", "vip", "at_risk", "lost", "recovered"];
const LISTS = ["contact_today", "reorder_candidates", "high_value_inactive"];

/**
 * Customer lifecycle (Nexus comparison): every customer in a stage by rules
 * you set, ready-made lists of who to contact and why, and duplicate merging.
 */
export function CustomerInsightsPage() {
  const t = useT();
  const { session } = useSession();
  const perms = session?.user.permissions ?? [];
  const [tab, setTab] = useState<"lists" | "duplicates" | "rules">("lists");
  const [key, setKey] = useState("contact_today");
  const overview = useQuery({ queryKey: ["lifecycle"], queryFn: getLifecycle });

  return (
    <div className="space-y-6">
      <PageHeader title={t("ci.title")} description={t("ci.description")} />
      <Tabs
        value={tab}
        onChange={(v) => setTab(v as typeof tab)}
        items={[
          { id: "lists", label: t("ci.tab.lists") },
          { id: "duplicates", label: t("ci.tab.duplicates") },
          ...(perms.includes("settings:write") ? [{ id: "rules", label: t("ci.tab.rules") }] : []),
        ]}
      />
      {tab === "lists" ? (
        <>
          {overview.isLoading || !overview.data ? <Skeleton className="h-24" /> : (
            <div className="space-y-3">
              <div className="grid gap-2 sm:grid-cols-3">
                {LISTS.map((k) => (
                  <Chip key={k} active={key === k} onClick={() => setKey(k)} label={t(`ci.list.${k}`)} n={overview.data!.lists[k] ?? 0} strong />
                ))}
              </div>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
                {STAGES.map((s) => (
                  <Chip key={s} active={key === s} onClick={() => setKey(s)} label={t(`ci.stage.${s}`)} n={overview.data!.stages[s] ?? 0} />
                ))}
              </div>
            </div>
          )}
          <CustomerTable listKey={key} />
        </>
      ) : tab === "duplicates" ? (
        <Duplicates canMerge={perms.includes("customers:merge")} />
      ) : overview.data ? (
        <Rules initial={overview.data.rules} />
      ) : null}
    </div>
  );
}

function Chip({ label, n, active, onClick, strong }: { label: string; n: number; active: boolean; onClick: () => void; strong?: boolean }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active}
      className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-start text-body2 ${
        active ? "border-primary bg-primary text-on-accent" : strong ? "border-info bg-info/5" : "border-ink-200 bg-surface hover:bg-ink-100"
      }`}>
      <span className={strong ? "font-semibold" : ""}>{label}</span>
      <span className="font-bold">{formatNumber(n)}</span>
    </button>
  );
}

function CustomerTable({ listKey }: { listKey: string }) {
  const t = useT();
  const { locale } = useLocale();
  const { showToast } = useToast();
  const q = useQuery({ queryKey: ["customer-list", listKey], queryFn: () => getCustomerList(listKey) });
  const csv = useMutation({
    mutationFn: () => downloadCustomerList(listKey),
    onSuccess: ({ blob, disposition }) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filenameFromDisposition(disposition, `customers-${listKey}.csv`);
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    },
    onError: (e) => showToast("error", problemMessage(e, t("ci.error"))),
  });
  const rows = q.data?.customers ?? [];
  return (
    <Card className="p-0">
      <div className="flex items-center justify-between p-3">
        <p className="text-body2 text-ink-600">{t(`ci.hint.${listKey}`)}</p>
        <Button size="sm" variant="outlined" disabled={csv.isPending || rows.length === 0} onClick={() => csv.mutate()}>CSV</Button>
      </div>
      {q.isError && q.data === undefined ? (
<ErrorState error={q.error} onRetry={() => void q.refetch()} />
) : q.isLoading ? <Skeleton className="m-4 h-40" /> : rows.length === 0 ? <EmptyState title={t("ci.empty")} /> : (
        <Table ariaLabel={t(`ci.list.${listKey}`)}>
          <THead><TR><TH>{t("ci.col.customer")}</TH><TH>{t("ci.col.orders")}</TH><TH>{t("ci.col.spent")}</TH><TH>{t("ci.col.last")}</TH><TH>{t("ci.col.why")}</TH></TR></THead>
          <tbody>
            {rows.map((c) => (
              <TR key={c.customerId}>
                <TD>
                  <Link className="text-primary hover:underline" to={`/customers/${c.customerId}`}>{c.name ?? "—"}</Link>
                  <div dir="ltr" className="text-start text-caption text-ink-500">{c.phone}</div>
                </TD>
                <TD>{formatNumber(c.deliveredOrders)}</TD>
                <TD>{formatMoney(c.spentMinor, c.currency)}</TD>
                <TD>{c.daysSinceLastOrder === null ? "—" : t("ci.daysAgo", { n: formatNumber(c.daysSinceLastOrder) })}</TD>
                <TD className="text-caption">{c.reason ? (locale === "ar" ? c.reason.ar : c.reason.en) : t(`ci.stage.${c.stage}`)}</TD>
              </TR>
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

function Duplicates({ canMerge }: { canMerge: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const q = useQuery({ queryKey: ["duplicates"], queryFn: getDuplicates });
  const [confirm, setConfirm] = useState<{ sourceId: string; targetId: string; label: string } | null>(null);
  const merge = useMutation({
    mutationFn: (p: { sourceId: string; targetId: string }) => mergeCustomers(p.sourceId, p.targetId),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["duplicates"] });
      void qc.invalidateQueries({ queryKey: ["lifecycle"] });
      const n = Object.values(r.moved).reduce((s, v) => s + v, 0);
      showToast("success", t("ci.merged", { n: formatNumber(n) }));
    },
    onError: (e) => showToast("error", problemMessage(e, t("ci.error"))),
  });
  const pairs = q.data?.pairs ?? [];
  if (q.isLoading) return <Skeleton className="h-40" />;
  return (
    <Card className="p-0">
      <p className="p-3 text-body2 text-ink-600">{t("ci.dupHint")}</p>
      {pairs.length === 0 ? <EmptyState title={t("ci.noDuplicates")} /> : (
        <Table ariaLabel={t("ci.tab.duplicates")}>
          <THead><TR><TH>{t("ci.col.keep")}</TH><TH>{t("ci.col.duplicate")}</TH><TH>{t("ci.col.why")}</TH><TH /></TR></THead>
          <tbody>
            {pairs.map((p) => (
              <TR key={`${p.keep.id}-${p.merge.id}`}>
                <TD>{p.keep.name ?? "—"} <span dir="ltr" className="text-caption text-ink-500">{p.keep.phone}</span></TD>
                <TD>{p.merge.name ?? "—"} <span dir="ltr" className="text-caption text-ink-500">{p.merge.phone}</span></TD>
                <TD>{t(`ci.dup.${p.reason}`)}</TD>
                <TD>
                  {canMerge ? (
                    <Button size="sm" variant="outlined" disabled={merge.isPending}
                      onClick={() => setConfirm({ sourceId: p.merge.id, targetId: p.keep.id, label: `${p.merge.name ?? p.merge.phone} → ${p.keep.name ?? p.keep.phone}` })}>
                      {t("ci.merge")}
                    </Button>
                  ) : null}
                </TD>
              </TR>
            ))}
          </tbody>
        </Table>
      )}
      <ConfirmDialog
        open={confirm !== null}
        title={t("ci.mergeTitle")}
        body={confirm ? t("ci.mergeBody", { pair: confirm.label }) : ""}
        confirmLabel={t("ci.merge")}
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          if (confirm) merge.mutate({ sourceId: confirm.sourceId, targetId: confirm.targetId });
          setConfirm(null);
        }}
      />
    </Card>
  );
}

function Rules({ initial }: { initial: LifecycleRules }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [r, setR] = useState(initial);
  const save = useMutation({
    mutationFn: () => saveLifecycleRules(r),
    onSuccess: (saved) => {
      setR(saved);
      void qc.invalidateQueries({ queryKey: ["lifecycle"] });
      void qc.invalidateQueries({ queryKey: ["customer-list"] });
      showToast("success", t("ci.rulesSaved"));
    },
    onError: (e) => showToast("error", problemMessage(e, t("ci.error"))),
  });
  const field = (k: keyof LifecycleRules, money = false) => (
    <label className="flex flex-col gap-1 text-body2">
      {t(`ci.rule.${k}`)}
      <input type="number" min={0} value={money ? r[k] / 100 : r[k]}
        onChange={(e) => setR({ ...r, [k]: money ? Math.round(Number(e.target.value) * 100) : Number(e.target.value) })}
        className="h-10 rounded border border-ink-300 bg-surface px-2" />
    </label>
  );
  return (
    <Card className="space-y-4 p-4">
      <p className="text-body2 text-ink-600">{t("ci.rulesHint")}</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {field("vipOrders")}
        {field("vipSpendMinor", true)}
        {field("atRiskDays")}
        {field("lostDays")}
        {field("reorderFromDays")}
        {field("reorderToDays")}
      </div>
      <Button loading={save.isPending} onClick={() => save.mutate()}>{t("ci.save")}</Button>
    </Card>
  );
}
