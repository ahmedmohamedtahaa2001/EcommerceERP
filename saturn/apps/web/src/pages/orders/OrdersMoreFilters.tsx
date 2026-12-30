import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { ActiveFilters, Button, Input, Select, type ActiveFilter, type SelectOption } from "../../components/ui";
import { listGovernorates } from "../../lib/api/meta";
import { listOrderTags } from "../../lib/api/order-tags";
import { useLocale, useT } from "../../lib/i18n";

/** URL keys of the extra order filters (all optional). */
export const MORE_FILTER_KEYS = [
  "from",
  "to",
  "gov",
  "pay",
  "fin",
  "courier",
  "notes",
  "min",
  "max",
  "product",
  "tag",
] as const;
export type MoreFilterKey = (typeof MORE_FILTER_KEYS)[number];
export type MoreFilterValues = Record<MoreFilterKey, string>;

/** How many extra filters are set. Pure. */
export function activeMoreFilters(values: MoreFilterValues): number {
  return MORE_FILTER_KEYS.filter((key) => values[key].trim() !== "").length;
}

export { dayEnd, dayStart, toMinor } from "../../lib/filters";

/** Shopify payment statuses the filter offers (as Shopify names them). */
export const FINANCIAL_OPTIONS = ["paid", "pending", "partially_refunded", "refunded", "voided"] as const;
export const COURIER_OPTIONS = ["bosta", "other", "none"] as const;

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** One chip per extra filter in force, its value in words. Pure (given `t` and the governorate names). */
export function activeMoreFilterChips(
  values: MoreFilterValues,
  t: Translate,
  governorateName: (code: string) => string,
  tagName: (id: string) => string = (id) => id,
): ActiveFilter[] {
  const words: Record<MoreFilterKey, [string, (v: string) => string]> = {
    from: ["orders.filter.from", (v) => v],
    to: ["orders.filter.to", (v) => v],
    gov: ["orders.filter.governorate", governorateName],
    pay: ["orders.filter.payment", (v) => t(v === "cod" ? "orders.filter.payCod" : "orders.filter.payPrepaid")],
    fin: ["orders.filter.financial", (v) => t(`orders.filter.fin.${v}`)],
    courier: ["orders.filter.courier", (v) => t(`orders.filter.courier.${v}`)],
    notes: ["orders.filter.notes", (v) => t(v === "yes" ? "orders.filter.notesYes" : "orders.filter.notesNo")],
    min: ["orders.filter.minTotal", (v) => v],
    max: ["orders.filter.maxTotal", (v) => v],
    product: ["orders.filter.product", (v) => v],
    tag: ["orders.filter.tag", tagName],
  };
  return MORE_FILTER_KEYS.filter((key) => values[key].trim() !== "").map((key) => ({
    key,
    label: t(words[key][0]),
    value: words[key][1](values[key]),
  }));
}

export interface OrdersMoreFiltersProps {
  values: MoreFilterValues;
  onChange: (key: MoreFilterKey, value: string) => void;
  onClear: () => void;
}

/** Date range, governorate, payment, Shopify payment status, courier, notes, total and product filters. */
export function OrdersMoreFilters({ values, onChange, onClear }: OrdersMoreFiltersProps) {
  const t = useT();
  const { locale } = useLocale();
  const active = activeMoreFilters(values);
  const [open, setOpen] = useState(active > 0);
  const govs = useQuery({
    queryKey: ["governorates"],
    queryFn: listGovernorates,
    staleTime: Infinity,
    enabled: open || values.gov !== "",
  });

  const tags = useQuery({ queryKey: ["order-tags"], queryFn: listOrderTags, enabled: open || values.tag !== "" });
  const tagOptions: readonly SelectOption[] = [
    { value: "", label: t("orders.filter.all") },
    ...(tags.data?.tags ?? []).map((x) => ({ value: x.id, label: x.name })),
  ];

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
  const finOptions: readonly SelectOption[] = [
    { value: "", label: t("orders.filter.all") },
    ...FINANCIAL_OPTIONS.map((value) => ({ value, label: t(`orders.filter.fin.${value}`) })),
  ];
  const courierOptions: readonly SelectOption[] = [
    { value: "", label: t("orders.filter.all") },
    ...COURIER_OPTIONS.map((value) => ({ value, label: t(`orders.filter.courier.${value}`) })),
  ];
  const notesOptions: readonly SelectOption[] = [
    { value: "", label: t("orders.filter.all") },
    { value: "yes", label: t("orders.filter.notesYes") },
    { value: "no", label: t("orders.filter.notesNo") },
  ];
  const govName = (code: string) => govOptions.find((o) => o.value === code)?.label ?? code;
  const chips = activeMoreFilterChips(values, t, govName, (id) => tagOptions.find((o) => o.value === id)?.label ?? "…");

  return (
    <div className="contents">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outlined" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {t("orders.filter.more")}
          {active > 0 ? ` · ${active}` : ""}
        </Button>
        <ActiveFilters filters={chips} onRemove={(key) => onChange(key as MoreFilterKey, "")} onClearAll={onClear} />
      </div>
      {open ? (
        <div className="grid basis-full animate-fade-in gap-3 rounded-lg bg-surface p-4 shadow-sm sm:grid-cols-2 lg:grid-cols-4">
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
          <Select
            label={t("orders.filter.financial")}
            options={finOptions}
            value={values.fin}
            onChange={(e) => onChange("fin", e.target.value)}
          />
          <Select
            label={t("orders.filter.courier")}
            options={courierOptions}
            value={values.courier}
            onChange={(e) => onChange("courier", e.target.value)}
          />
          <Select
            label={t("orders.filter.notes")}
            options={notesOptions}
            value={values.notes}
            onChange={(e) => onChange("notes", e.target.value)}
          />
          <Select
            label={t("orders.filter.tag")}
            options={tagOptions}
            value={values.tag}
            onChange={(e) => onChange("tag", e.target.value)}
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
