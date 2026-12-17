import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { ActiveFilters, Button, Input, Select, type ActiveFilter, type SelectOption } from "../../components/ui";
import type { CustomerFilters } from "../../lib/api/customers";
import { listGovernorates } from "../../lib/api/meta";
import { dayEnd, dayStart, toMinor, toWhole } from "../../lib/filters";
import { useLocale, useT } from "../../lib/i18n";

export interface CustomerFilterValues {
  kind: string;
  minOrders: string;
  maxOrders: string;
  minSpent: string;
  maxSpent: string;
  minAvg: string;
  maxAvg: string;
  gov: string;
  firstFrom: string;
  firstTo: string;
  lastFrom: string;
  lastTo: string;
  /** "cancelled" | "refunded" | "" */
  history: string;
}

export const EMPTY_CUSTOMER_FILTERS: CustomerFilterValues = {
  kind: "",
  minOrders: "",
  maxOrders: "",
  minSpent: "",
  maxSpent: "",
  minAvg: "",
  maxAvg: "",
  gov: "",
  firstFrom: "",
  firstTo: "",
  lastFrom: "",
  lastTo: "",
  history: "",
};

/** Form values → API filters (unreadable numbers and dates are left out). Pure. */
export function toCustomerFilters(v: CustomerFilterValues): CustomerFilters {
  return {
    kind: v.kind === "none" || v.kind === "new" || v.kind === "repeat" ? v.kind : undefined,
    minOrders: toWhole(v.minOrders),
    maxOrders: toWhole(v.maxOrders),
    minSpentMinor: toMinor(v.minSpent),
    maxSpentMinor: toMinor(v.maxSpent),
    minAvgMinor: toMinor(v.minAvg),
    maxAvgMinor: toMinor(v.maxAvg),
    governorate: v.gov || undefined,
    firstOrderSince: dayStart(v.firstFrom),
    firstOrderUntil: dayEnd(v.firstTo),
    lastOrderSince: dayStart(v.lastFrom),
    lastOrderUntil: dayEnd(v.lastTo),
    has: v.history === "cancelled" || v.history === "refunded" ? v.history : undefined,
  };
}

type Translate = (key: string, params?: Record<string, string | number>) => string;

const LABELS: Record<keyof CustomerFilterValues, string> = {
  kind: "customers.filter.kind",
  minOrders: "customers.filter.minOrders",
  maxOrders: "customers.filter.maxOrders",
  minSpent: "customers.filter.minSpent",
  maxSpent: "customers.filter.maxSpent",
  minAvg: "customers.filter.minAvg",
  maxAvg: "customers.filter.maxAvg",
  gov: "customers.filter.governorate",
  firstFrom: "customers.filter.firstFrom",
  firstTo: "customers.filter.firstTo",
  lastFrom: "customers.filter.lastFrom",
  lastTo: "customers.filter.lastTo",
  history: "customers.filter.history",
};

/** One chip per filter in force, with its value in words. Pure (given `t`). */
export function activeCustomerFilters(
  v: CustomerFilterValues,
  t: Translate,
  governorateName: (code: string) => string,
): ActiveFilter[] {
  const kindWords: Record<string, string> = {
    repeat: "customers.filter.kindRepeat",
    new: "customers.filter.kindNew",
    none: "customers.filter.kindNone",
  };
  const valueOf = (key: keyof CustomerFilterValues): string => {
    const value = v[key];
    if (key === "kind") return t(kindWords[value] ?? value);
    if (key === "gov") return governorateName(value);
    if (key === "history") return t(value === "cancelled" ? "customers.filter.hasCancelled" : "customers.filter.hasRefunded");
    return value;
  };
  return (Object.keys(LABELS) as Array<keyof CustomerFilterValues>)
    .filter((key) => v[key].trim() !== "")
    .map((key) => ({ key, label: t(LABELS[key]), value: valueOf(key) }));
}

export interface CustomerFiltersPanelProps {
  values: CustomerFilterValues;
  onChange: (values: CustomerFilterValues) => void;
}

/** Customer type, orders, spend, average order, governorate, order dates and history filters. */
export function CustomerFiltersPanel({ values, onChange }: CustomerFiltersPanelProps) {
  const t = useT();
  const { locale } = useLocale();
  const [open, setOpen] = useState(false);
  const govs = useQuery({
    queryKey: ["governorates"],
    queryFn: listGovernorates,
    staleTime: Infinity,
    enabled: open || values.gov !== "",
  });
  const set = (key: keyof CustomerFilterValues, value: string) => onChange({ ...values, [key]: value });

  const all = { value: "", label: t("customers.filter.all") };
  const kindOptions: readonly SelectOption[] = [
    all,
    { value: "repeat", label: t("customers.filter.kindRepeat") },
    { value: "new", label: t("customers.filter.kindNew") },
    { value: "none", label: t("customers.filter.kindNone") },
  ];
  const historyOptions: readonly SelectOption[] = [
    all,
    { value: "cancelled", label: t("customers.filter.hasCancelled") },
    { value: "refunded", label: t("customers.filter.hasRefunded") },
  ];
  const govOptions: readonly SelectOption[] = [
    all,
    ...(govs.data?.governorates ?? [])
      .map((g) => ({ value: g.code, label: locale === "ar" ? g.nameAr : g.nameEn }))
      .sort((a, b) => a.label.localeCompare(b.label, locale)),
  ];
  const govName = (code: string) => govOptions.find((o) => o.value === code)?.label ?? code;
  const chips = activeCustomerFilters(values, t, govName);
  // A quick "not ordered for 90 days": last order before today − 90 days.
  const inactiveSince = (days: number) => {
    const d = new Date();
    d.setDate(d.getDate() - days);
    return d.toISOString().slice(0, 10);
  };
  const bad = (text: string, read: (s: string) => unknown) =>
    text.trim() !== "" && read(text) === undefined ? t("customers.filter.badNumber") : null;
  const number = (key: keyof CustomerFilterValues, read: (s: string) => unknown, decimal: boolean) => (
    <Input
      inputMode={decimal ? "decimal" : "numeric"}
      label={t(LABELS[key])}
      value={values[key]}
      error={bad(values[key], read)}
      onChange={(e) => set(key, e.target.value)}
    />
  );
  const date = (key: keyof CustomerFilterValues) => (
    <Input type="date" label={t(LABELS[key])} value={values[key]} onChange={(e) => set(key, e.target.value)} />
  );

  return (
    <div className="flex flex-col gap-3 px-4 pb-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outlined" size="sm" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {t("customers.filter.more")}
          {chips.length > 0 ? ` · ${chips.length}` : ""}
        </Button>
        <Button
          variant="text"
          size="sm"
          onClick={() => onChange({ ...values, lastFrom: "", lastTo: inactiveSince(90) })}
        >
          {t("customers.filter.inactive90")}
        </Button>
        <ActiveFilters
          filters={chips}
          onRemove={(key) => set(key as keyof CustomerFilterValues, "")}
          onClearAll={() => onChange(EMPTY_CUSTOMER_FILTERS)}
        />
      </div>
      {open ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Select
            label={t("customers.filter.kind")}
            options={kindOptions}
            value={values.kind}
            onChange={(e) => set("kind", e.target.value)}
          />
          <Select
            label={t("customers.filter.governorate")}
            options={govOptions}
            value={values.gov}
            onChange={(e) => set("gov", e.target.value)}
          />
          <Select
            label={t("customers.filter.history")}
            options={historyOptions}
            value={values.history}
            onChange={(e) => set("history", e.target.value)}
          />
          <div className="hidden lg:block" />
          {number("minOrders", toWhole, false)}
          {number("maxOrders", toWhole, false)}
          {number("minSpent", toMinor, true)}
          {number("maxSpent", toMinor, true)}
          {number("minAvg", toMinor, true)}
          {number("maxAvg", toMinor, true)}
          {date("firstFrom")}
          {date("firstTo")}
          {date("lastFrom")}
          {date("lastTo")}
        </div>
      ) : null}
    </div>
  );
}
