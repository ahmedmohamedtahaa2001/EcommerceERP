import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { Button, Input, Select, type SelectOption } from "../../components/ui";
import type { CustomerFilters } from "../../lib/api/customers";
import { listGovernorates } from "../../lib/api/meta";
import { dayEnd, dayStart, toMinor, toWhole } from "../../lib/filters";
import { useLocale, useT } from "../../lib/i18n";

export interface CustomerFilterValues {
  kind: string;
  minOrders: string;
  minSpent: string;
  gov: string;
  lastFrom: string;
  lastTo: string;
}

export const EMPTY_CUSTOMER_FILTERS: CustomerFilterValues = {
  kind: "",
  minOrders: "",
  minSpent: "",
  gov: "",
  lastFrom: "",
  lastTo: "",
};

/** Form values → API filters. Pure. */
export function toCustomerFilters(v: CustomerFilterValues): CustomerFilters {
  return {
    kind: v.kind === "none" || v.kind === "new" || v.kind === "repeat" ? v.kind : undefined,
    minOrders: toWhole(v.minOrders),
    minSpentMinor: toMinor(v.minSpent),
    governorate: v.gov || undefined,
    lastOrderSince: dayStart(v.lastFrom),
    lastOrderUntil: dayEnd(v.lastTo),
  };
}

export interface CustomerFiltersPanelProps {
  values: CustomerFilterValues;
  onChange: (values: CustomerFilterValues) => void;
}

/** Customer type, orders, spend, governorate and last-order filters. */
export function CustomerFiltersPanel({ values, onChange }: CustomerFiltersPanelProps) {
  const t = useT();
  const { locale } = useLocale();
  const active = Object.values(values).filter((v) => v.trim() !== "").length;
  const [open, setOpen] = useState(false);
  const govs = useQuery({ queryKey: ["governorates"], queryFn: listGovernorates, staleTime: Infinity, enabled: open });
  const set = (key: keyof CustomerFilterValues, value: string) => onChange({ ...values, [key]: value });

  const kindOptions: readonly SelectOption[] = [
    { value: "", label: t("customers.filter.all") },
    { value: "repeat", label: t("customers.filter.kindRepeat") },
    { value: "new", label: t("customers.filter.kindNew") },
    { value: "none", label: t("customers.filter.kindNone") },
  ];
  const govOptions: readonly SelectOption[] = [
    { value: "", label: t("customers.filter.all") },
    ...(govs.data?.governorates ?? [])
      .map((g) => ({ value: g.code, label: locale === "ar" ? g.nameAr : g.nameEn }))
      .sort((a, b) => a.label.localeCompare(b.label, locale)),
  ];
  // A quick "not ordered for 90 days": last order before today − 90 days.
  const inactiveSince = (days: number) => {
    const d = new Date();
    d.setDate(d.getDate() - days);
    return d.toISOString().slice(0, 10);
  };

  return (
    <div className="flex flex-col gap-3 px-4 pb-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outlined" size="sm" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {t("customers.filter.more")}
          {active > 0 ? ` · ${active}` : ""}
        </Button>
        <Button
          variant="text"
          size="sm"
          onClick={() => onChange({ ...values, lastFrom: "", lastTo: inactiveSince(90) })}
        >
          {t("customers.filter.inactive90")}
        </Button>
        {active > 0 ? (
          <Button variant="text" size="sm" onClick={() => onChange(EMPTY_CUSTOMER_FILTERS)}>
            {t("customers.filter.clear")}
          </Button>
        ) : null}
      </div>
      {open ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Select
            label={t("customers.filter.kind")}
            options={kindOptions}
            value={values.kind}
            onChange={(e) => set("kind", e.target.value)}
          />
          <Input
            inputMode="numeric"
            label={t("customers.filter.minOrders")}
            value={values.minOrders}
            onChange={(e) => set("minOrders", e.target.value)}
          />
          <Input
            inputMode="decimal"
            label={t("customers.filter.minSpent")}
            value={values.minSpent}
            onChange={(e) => set("minSpent", e.target.value)}
          />
          <Select
            label={t("customers.filter.governorate")}
            options={govOptions}
            value={values.gov}
            onChange={(e) => set("gov", e.target.value)}
          />
          <Input
            type="date"
            label={t("customers.filter.lastFrom")}
            value={values.lastFrom}
            onChange={(e) => set("lastFrom", e.target.value)}
          />
          <Input
            type="date"
            label={t("customers.filter.lastTo")}
            value={values.lastTo}
            onChange={(e) => set("lastTo", e.target.value)}
          />
        </div>
      ) : null}
    </div>
  );
}
