import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { Button, Input, Select, type SelectOption } from "../../components/ui";
import { listGovernorates } from "../../lib/api/meta";
import { useLocale, useT } from "../../lib/i18n";

/** URL keys of the extra order filters (all optional). */
export const MORE_FILTER_KEYS = ["from", "to", "gov", "pay", "min", "max", "product"] as const;
export type MoreFilterKey = (typeof MORE_FILTER_KEYS)[number];
export type MoreFilterValues = Record<MoreFilterKey, string>;

/** How many extra filters are set. Pure. */
export function activeMoreFilters(values: MoreFilterValues): number {
  return MORE_FILTER_KEYS.filter((key) => values[key].trim() !== "").length;
}

export { dayEnd, dayStart, toMinor } from "../../lib/filters";

export interface OrdersMoreFiltersProps {
  values: MoreFilterValues;
  onChange: (key: MoreFilterKey, value: string) => void;
  onClear: () => void;
}

/** Date range, governorate, payment, total range and product filters for the orders list. */
export function OrdersMoreFilters({ values, onChange, onClear }: OrdersMoreFiltersProps) {
  const t = useT();
  const { locale } = useLocale();
  const active = activeMoreFilters(values);
  const [open, setOpen] = useState(active > 0);
  const govs = useQuery({ queryKey: ["governorates"], queryFn: listGovernorates, staleTime: Infinity, enabled: open });

  const govOptions: readonly SelectOption[] = [
    { value: "", label: t("orders.filter.all") },
    ...(govs.data?.governorates ?? [])
      .map((g) => ({ value: g.code, label: locale === "ar" ? g.nameAr : g.nameEn }))
      .sort((a, b) => a.label.localeCompare(b.label, locale)),
  ];
  const payOptions: readonly SelectOption[] = [
    { value: "", label: t("orders.filter.all") },
    { value: "cod", label: t("orders.filter.payCod") },
    { value: "prepaid", label: t("orders.filter.payPrepaid") },
  ];

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <Button variant="outlined" size="sm" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {t("orders.filter.more")}
          {active > 0 ? ` · ${active}` : ""}
        </Button>
        {active > 0 ? (
          <Button variant="text" size="sm" onClick={onClear}>
            {t("orders.filter.clear")}
          </Button>
        ) : null}
      </div>
      {open ? (
        <div className="grid gap-3 rounded-lg bg-surface p-4 shadow-sm sm:grid-cols-2 lg:grid-cols-4">
          <Input
            type="date"
            label={t("orders.filter.from")}
            value={values.from}
            max={values.to || undefined}
            onChange={(e) => onChange("from", e.target.value)}
          />
          <Input
            type="date"
            label={t("orders.filter.to")}
            value={values.to}
            min={values.from || undefined}
            onChange={(e) => onChange("to", e.target.value)}
          />
          <Select
            label={t("orders.filter.governorate")}
            options={govOptions}
            value={values.gov}
            onChange={(e) => onChange("gov", e.target.value)}
          />
          <Select
            label={t("orders.filter.payment")}
            options={payOptions}
            value={values.pay}
            onChange={(e) => onChange("pay", e.target.value)}
          />
          <Input
            inputMode="decimal"
            label={t("orders.filter.minTotal")}
            value={values.min}
            onChange={(e) => onChange("min", e.target.value)}
          />
          <Input
            inputMode="decimal"
            label={t("orders.filter.maxTotal")}
            value={values.max}
            onChange={(e) => onChange("max", e.target.value)}
          />
          <div className="sm:col-span-2">
            <Input
              label={t("orders.filter.product")}
              placeholder={t("orders.filter.productHint")}
              value={values.product}
              onChange={(e) => onChange("product", e.target.value)}
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
