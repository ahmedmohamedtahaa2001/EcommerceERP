import { useMemo, useState } from "react";

import { Button, Input, Select, type SelectOption } from "../../components/ui";
import type { Product, ProductFilters } from "../../lib/api/products";
import { toMinor } from "../../lib/filters";
import { useT } from "../../lib/i18n";

export interface ProductFilterValues {
  stock: string;
  minPrice: string;
  maxPrice: string;
  brand: string;
  category: string;
  tag: string;
}

export const EMPTY_PRODUCT_FILTERS: ProductFilterValues = {
  stock: "",
  minPrice: "",
  maxPrice: "",
  brand: "",
  category: "",
  tag: "",
};

/** Form values → API filters. Pure. */
export function toProductFilters(v: ProductFilterValues): ProductFilters {
  return {
    stock: v.stock === "in" || v.stock === "low" || v.stock === "out" ? v.stock : undefined,
    minPriceMinor: toMinor(v.minPrice),
    maxPriceMinor: toMinor(v.maxPrice),
    brand: v.brand || undefined,
    category: v.category || undefined,
    tag: v.tag || undefined,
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

export interface ProductFiltersPanelProps {
  values: ProductFilterValues;
  onChange: (values: ProductFilterValues) => void;
  /** The whole catalog, for the brand, category and tag choices. */
  catalog: readonly Product[];
}

/** Stock level, price range, brand, category and tag filters for the catalog. */
export function ProductFiltersPanel({ values, onChange, catalog }: ProductFiltersPanelProps) {
  const t = useT();
  const active = Object.values(values).filter((v) => v.trim() !== "").length;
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
  const stockOptions: readonly SelectOption[] = [
    { value: "", label: t("products.filter.all") },
    { value: "in", label: t("products.filter.stockIn") },
    { value: "low", label: t("products.filter.stockLow") },
    { value: "out", label: t("products.filter.stockOut") },
  ];

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <Button variant="outlined" size="sm" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {t("products.filter.more")}
          {active > 0 ? ` · ${active}` : ""}
        </Button>
        {active > 0 ? (
          <Button variant="text" size="sm" onClick={() => onChange(EMPTY_PRODUCT_FILTERS)}>
            {t("products.filter.clear")}
          </Button>
        ) : null}
      </div>
      {open ? (
        <div className="grid gap-3 rounded-lg bg-surface p-4 shadow-sm sm:grid-cols-2 lg:grid-cols-3">
          <Select
            label={t("products.filter.stock")}
            options={stockOptions}
            value={values.stock}
            onChange={(e) => set("stock", e.target.value)}
          />
          <Input
            inputMode="decimal"
            label={t("products.filter.minPrice")}
            value={values.minPrice}
            onChange={(e) => set("minPrice", e.target.value)}
          />
          <Input
            inputMode="decimal"
            label={t("products.filter.maxPrice")}
            value={values.maxPrice}
            onChange={(e) => set("maxPrice", e.target.value)}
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
