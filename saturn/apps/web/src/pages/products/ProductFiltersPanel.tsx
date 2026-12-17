import { useMemo, useState } from "react";

import { ActiveFilters, Button, Input, Select, type ActiveFilter, type SelectOption } from "../../components/ui";
import type { Product, ProductFilters } from "../../lib/api/products";
import { toMinor, toWhole } from "../../lib/filters";
import { useT } from "../../lib/i18n";

export interface ProductFilterValues {
  stock: string;
  minPrice: string;
  maxPrice: string;
  brand: string;
  category: string;
  tag: string;
  sale: string;
  variants: string;
  minUnits: string;
  maxUnits: string;
}

export const EMPTY_PRODUCT_FILTERS: ProductFilterValues = {
  stock: "",
  minPrice: "",
  maxPrice: "",
  brand: "",
  category: "",
  tag: "",
  sale: "",
  variants: "",
  minUnits: "",
  maxUnits: "",
};

/** Form values → API filters (invalid numbers are left out, not sent). Pure. */
export function toProductFilters(v: ProductFilterValues): ProductFilters {
  return {
    stock: v.stock === "in" || v.stock === "low" || v.stock === "out" ? v.stock : undefined,
    minPriceMinor: toMinor(v.minPrice),
    maxPriceMinor: toMinor(v.maxPrice),
    brand: v.brand || undefined,
    category: v.category || undefined,
    tag: v.tag || undefined,
    sale: v.sale === "on" || v.sale === "none" ? v.sale : undefined,
    variants: v.variants === "single" || v.variants === "multiple" ? v.variants : undefined,
    minUnits: toWhole(v.minUnits),
    maxUnits: toWhole(v.maxUnits),
  };
}

/** True when any filter is set. Pure. */
export function hasProductFilters(f: ProductFilters): boolean {
  return Object.values(f).some((v) => v !== undefined);
}

/** The distinct values of one product field, sorted. Pure. */
export function distinctValues(products: readonly Product[], pick: (p: Product) => readonly string[]): string[] {
  const set = new Set<string>();
  for (const p of products) for (const v of pick(p)) if (v.trim() !== "") set.add(v);
  return [...set].sort((a, b) => a.localeCompare(b));
}

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** One chip per filter in force, with its value in words. Pure (given `t`). */
export function activeProductFilters(v: ProductFilterValues, t: Translate): ActiveFilter[] {
  const chips: ActiveFilter[] = [];
  // The value is worked out only for a filter that is set.
  const add = (key: keyof ProductFilterValues, label: string, value: (raw: string) => string = (raw) => raw) => {
    if (v[key].trim() !== "") chips.push({ key, label: t(label), value: value(v[key]) });
  };
  const stockWords: Record<string, string> = {
    in: "products.filter.stockIn",
    low: "products.filter.stockLow",
    out: "products.filter.stockOut",
  };
  add("stock", "products.filter.stock", (raw) => (stockWords[raw] ? t(stockWords[raw]) : raw));
  add("sale", "products.filter.sale", (raw) => t(raw === "on" ? "products.filter.saleOn" : "products.filter.saleNone"));
  add("variants", "products.filter.variants", (raw) =>
    t(raw === "single" ? "products.filter.variantsSingle" : "products.filter.variantsMultiple"),
  );
  add("minPrice", "products.filter.minPrice");
  add("maxPrice", "products.filter.maxPrice");
  add("minUnits", "products.filter.minUnits");
  add("maxUnits", "products.filter.maxUnits");
  add("brand", "products.filter.brand");
  add("category", "products.filter.category");
  add("tag", "products.filter.tag");
  return chips;
}

export interface ProductFiltersPanelProps {
  values: ProductFilterValues;
  onChange: (values: ProductFilterValues) => void;
  /** The whole catalog, for the brand, category and tag choices. */
  catalog: readonly Product[];
}

/** Stock, price, sale, variants, brand, category and tag filters for the catalog. */
export function ProductFiltersPanel({ values, onChange, catalog }: ProductFiltersPanelProps) {
  const t = useT();
  const chips = activeProductFilters(values, t);
  const [open, setOpen] = useState(false);
  const set = (key: keyof ProductFilterValues, value: string) => onChange({ ...values, [key]: value });

  const choices = useMemo(
    () => ({
      brand: distinctValues(catalog, (p) => (p.brand ? [p.brand] : [])),
      category: distinctValues(catalog, (p) => (p.category ? [p.category] : [])),
      tag: distinctValues(catalog, (p) => p.tags),
    }),
    [catalog],
  );
  const options = (list: string[]): SelectOption[] => [
    { value: "", label: t("products.filter.all") },
    ...list.map((value) => ({ value, label: value })),
  ];
  const all = { value: "", label: t("products.filter.all") };
  const stockOptions: readonly SelectOption[] = [
    all,
    { value: "in", label: t("products.filter.stockIn") },
    { value: "low", label: t("products.filter.stockLow") },
    { value: "out", label: t("products.filter.stockOut") },
  ];
  const saleOptions: readonly SelectOption[] = [
    all,
    { value: "on", label: t("products.filter.saleOn") },
    { value: "none", label: t("products.filter.saleNone") },
  ];
  const variantOptions: readonly SelectOption[] = [
    all,
    { value: "single", label: t("products.filter.variantsSingle") },
    { value: "multiple", label: t("products.filter.variantsMultiple") },
  ];
  const badNumber = (text: string, ok: (s: string) => unknown) =>
    text.trim() !== "" && ok(text) === undefined ? t("products.filter.badNumber") : null;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outlined" size="sm" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {t("products.filter.more")}
          {chips.length > 0 ? ` · ${chips.length}` : ""}
        </Button>
        <ActiveFilters
          filters={chips}
          onRemove={(key) => set(key as keyof ProductFilterValues, "")}
          onClearAll={() => onChange(EMPTY_PRODUCT_FILTERS)}
        />
      </div>
      {open ? (
        <div className="grid gap-3 rounded-lg bg-surface p-4 shadow-sm sm:grid-cols-2 lg:grid-cols-4">
          <Select
            label={t("products.filter.stock")}
            options={stockOptions}
            value={values.stock}
            onChange={(e) => set("stock", e.target.value)}
          />
          <Input
            inputMode="numeric"
            label={t("products.filter.minUnits")}
            value={values.minUnits}
            error={badNumber(values.minUnits, toWhole)}
            onChange={(e) => set("minUnits", e.target.value)}
          />
          <Input
            inputMode="numeric"
            label={t("products.filter.maxUnits")}
            value={values.maxUnits}
            error={badNumber(values.maxUnits, toWhole)}
            onChange={(e) => set("maxUnits", e.target.value)}
          />
          <Select
            label={t("products.filter.variants")}
            options={variantOptions}
            value={values.variants}
            onChange={(e) => set("variants", e.target.value)}
          />
          <Input
            inputMode="decimal"
            label={t("products.filter.minPrice")}
            value={values.minPrice}
            error={badNumber(values.minPrice, toMinor)}
            onChange={(e) => set("minPrice", e.target.value)}
          />
          <Input
            inputMode="decimal"
            label={t("products.filter.maxPrice")}
            value={values.maxPrice}
            error={badNumber(values.maxPrice, toMinor)}
            onChange={(e) => set("maxPrice", e.target.value)}
          />
          <Select
            label={t("products.filter.sale")}
            options={saleOptions}
            value={values.sale}
            onChange={(e) => set("sale", e.target.value)}
          />
          <Select
            label={t("products.filter.brand")}
            options={options(choices.brand)}
            value={values.brand}
            onChange={(e) => set("brand", e.target.value)}
          />
          <Select
            label={t("products.filter.category")}
            options={options(choices.category)}
            value={values.category}
            onChange={(e) => set("category", e.target.value)}
          />
          <Select
            label={t("products.filter.tag")}
            options={options(choices.tag)}
            value={values.tag}
            onChange={(e) => set("tag", e.target.value)}
          />
        </div>
      ) : null}
    </div>
  );
}
