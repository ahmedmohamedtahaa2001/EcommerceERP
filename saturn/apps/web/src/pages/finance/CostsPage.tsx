import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CostImportCard, FeeEstimatesCard } from "./ProfitWidgets";
import { DepositsCard } from "./DepositsCard";

import {
  COST_CATEGORIES,
  listBusinessCosts,
  listUnitCosts,
  setBusinessCost,
  setUnitCost,
  type CostCategory,
  type UnitCostRow,
} from "../../lib/api/finance";
import { problemMessage } from "../../lib/api/problem-message";
import { useT } from "../../lib/i18n";
import { formatMoney, formatNumber } from "../../lib/format";
import { Button, Card, PageHeader, Skeleton, Table, TD, TH, THead, TR, useToast } from "../../components/ui";

/** "12.50" → 1250; empty or invalid → null. */
function toMinor(text: string): number | null {
  const v = text.trim().replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(v)) return null;
  return Math.round(Number(v) * 100);
}
const toText = (minor: number | null | undefined) =>
  minor === null || minor === undefined ? "" : (minor / 100).toFixed(2);

/**
 * Costs (Bosla comparison): what each product costs you, and the month's
 * business costs. A new unit cost counts for orders placed from now on;
 * orders already placed keep the cost they had, so past profit doesn't move.
 */
export function CostsPage() {
  const t = useT();
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));

  return (
    <div className="space-y-6">
      <PageHeader title={t("costs.title")} description={t("costs.description")} />
      <div className="grid gap-4 lg:grid-cols-2">
        <CostImportCard />
        <FeeEstimatesCard />
      </div>
      <DepositsCard />
      <BusinessCostsCard month={month} onMonth={setMonth} />
      <UnitCostsCard />
    </div>
  );
}

function BusinessCostsCard({ month, onMonth }: { month: string; onMonth: (m: string) => void }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const costs = useQuery({ queryKey: ["business-costs", month], queryFn: () => listBusinessCosts(month) });
  const [draft, setDraft] = useState<Partial<Record<CostCategory, string>>>({});

  const save = useMutation({
    mutationFn: async () => {
      const changed = COST_CATEGORIES.filter((c) => draft[c] !== undefined);
      for (const category of changed) {
        const amountMinor = toMinor(draft[category] === "" ? "0" : draft[category]!);
        if (amountMinor === null) throw new Error(t("costs.invalidAmount"));
        await setBusinessCost({ month, category, amountMinor });
      }
      return changed.length;
    },
    onSuccess: (n) => {
      setDraft({});
      void qc.invalidateQueries({ queryKey: ["business-costs", month] });
      void qc.invalidateQueries({ queryKey: ["money-chain"] });
      showToast("success", t("costs.saved", { n: formatNumber(n) }));
    },
    onError: (e) => showToast("error", problemMessage(e, (e as Error).message)),
  });

  const current = (c: CostCategory) => costs.data?.costs.find((x) => x.category === c)?.amountMinor;
  const total = COST_CATEGORIES.reduce((sum, c) => {
    const d = draft[c];
    const v = d !== undefined ? (toMinor(d === "" ? "0" : d) ?? 0) : (current(c) ?? 0);
    return sum + v;
  }, 0);
  const dirty = Object.keys(draft).length > 0;

  return (
    <Card className="p-4">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-heading6 font-semibold text-ink-900">{t("costs.business.title")}</h2>
          <p className="text-body2 text-ink-600">{t("costs.business.hint")}</p>
        </div>
        <label className="flex flex-col text-caption text-ink-600">
          {t("costs.month")}
          <input
            type="month"
            value={month}
            onChange={(e) => {
              setDraft({});
              onMonth(e.target.value);
            }}
            className="h-10 rounded border border-ink-300 bg-surface px-3 text-body2 text-ink-900"
          />
        </label>
      </div>
      {costs.isLoading ? (
        <Skeleton className="h-40" />
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {COST_CATEGORIES.map((c) => (
              <label key={c} className="flex flex-col gap-1 text-body2 text-ink-700">
                {t(`costs.cat.${c}`)}
                <input
                  inputMode="decimal"
                  dir="ltr"
                  placeholder="0.00"
                  value={draft[c] ?? toText(current(c))}
                  onChange={(e) => setDraft((d) => ({ ...d, [c]: e.target.value }))}
                  className="h-10 rounded border border-ink-300 bg-surface px-3 font-mono"
                />
              </label>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <p className="text-body2">
              {t("costs.business.total")}: <strong>{formatMoney(total)}</strong>
            </p>
            <Button disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
              {save.isPending ? t("costs.saving") : t("costs.save")}
            </Button>
          </div>
        </>
      )}
    </Card>
  );
}

function UnitCostsCard() {
  const t = useT();
  const units = useQuery({ queryKey: ["unit-costs"], queryFn: listUnitCosts });
  const [filter, setFilter] = useState("");
  const rows = (units.data?.variants ?? []).filter((r) => {
    const q = filter.trim().toLowerCase();
    return !q || r.sku.toLowerCase().includes(q) || r.productName.toLowerCase().includes(q);
  });
  const missing = (units.data?.variants ?? []).filter((r) => r.unitCostMinor === null).length;

  return (
    <Card className="p-4">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-heading6 font-semibold text-ink-900">{t("costs.unit.title")}</h2>
          <p className="text-body2 text-ink-600">{t("costs.unit.hint")}</p>
          {missing > 0 ? (
            <p className="mt-1 text-body2 font-semibold text-warning-dark">{t("costs.unit.missing", { n: formatNumber(missing) })}</p>
          ) : null}
        </div>
        <input
          aria-label={t("costs.unit.search")}
          placeholder={t("costs.unit.search")}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="h-10 rounded border border-ink-300 bg-surface px-3"
        />
      </div>
      {units.isLoading ? (
        <Skeleton className="h-40" />
      ) : rows.length === 0 ? (
        <p className="text-body2 text-ink-600">{t("costs.unit.empty")}</p>
      ) : (
        <Table ariaLabel={t("costs.unit.title")}>
          <THead>
            <TR>
              <TH>{t("costs.col.product")}</TH>
              <TH>{t("costs.col.sku")}</TH>
              <TH>{t("costs.col.price")}</TH>
              <TH>{t("costs.col.unitCost")}</TH>
              <TH>{t("costs.col.margin")}</TH>
            </TR>
          </THead>
          <tbody>
            {rows.map((r) => (
              <UnitCostRowView key={r.variantId} row={r} />
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

function UnitCostRowView({ row }: { row: UnitCostRow }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [text, setText] = useState<string | null>(null);
  const value = text ?? toText(row.unitCostMinor);
  const save = useMutation({
    mutationFn: (minor: number) => setUnitCost(row.variantId, minor),
    onSuccess: () => {
      setText(null);
      void qc.invalidateQueries({ queryKey: ["unit-costs"] });
      showToast("success", t("costs.unit.saved", { sku: row.sku }));
    },
    onError: (e) => showToast("error", problemMessage(e, t("costs.invalidAmount"))),
  });
  const commit = () => {
    if (text === null || save.isPending) return;
    const minor = toMinor(text);
    if (minor === null) {
      showToast("error", t("costs.invalidAmount"));
      return;
    }
    if (minor !== row.unitCostMinor) save.mutate(minor);
    else setText(null);
  };
  const cost = text !== null ? toMinor(text) : row.unitCostMinor;
  const margin =
    row.priceMinor && cost !== null ? Math.round(((row.priceMinor - cost) / row.priceMinor) * 1000) / 10 : null;

  return (
    <TR>
      <TD>{row.productName}</TD>
      <TD className="font-mono">{row.sku}</TD>
      <TD>{row.priceMinor === null ? "—" : formatMoney(row.priceMinor, row.currency)}</TD>
      <TD>
        <input
          aria-label={t("costs.unit.inputLabel", { sku: row.sku })}
          inputMode="decimal"
          dir="ltr"
          placeholder={t("costs.unit.notSet")}
          value={value}
          disabled={save.isPending}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            // Saving happens once, on blur; Enter just leaves the field.
            if (e.key === "Enter") e.currentTarget.blur();
          }}
          className={`h-9 w-28 rounded border bg-surface px-2 font-mono ${
            row.unitCostMinor === null && text === null ? "border-warning" : "border-ink-300"
          }`}
        />
      </TD>
      <TD className={margin !== null && margin < 0 ? "text-alert" : ""}>{margin === null ? "—" : `${formatNumber(margin)}%`}</TD>
    </TR>
  );
}
