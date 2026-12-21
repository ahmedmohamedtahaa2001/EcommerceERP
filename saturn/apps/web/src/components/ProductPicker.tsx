import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { searchProductsPage, type Product, type ProductStatus } from "../lib/api/products";
import { useLocale, useT } from "../lib/i18n";
import { Button } from "./ui/Button";
import { Input } from "./ui/Input";

export type PickedProduct = Pick<Product, "id" | "nameAr" | "nameEn">;

/**
 * Search-as-you-type product choice: asks the server for a few matches
 * (name, SKU or barcode) instead of loading the whole catalogue.
 */
export function ProductPicker({
  value,
  onChange,
  status,
  label,
}: {
  value: PickedProduct | null;
  onChange: (product: PickedProduct | null) => void;
  /** Only products in this state (e.g. active for orders). */
  status?: ProductStatus;
  label?: string;
}) {
  const t = useT();
  const { locale } = useLocale();
  const [text, setText] = useState("");
  const [term, setTerm] = useState("");
  useEffect(() => {
    const id = setTimeout(() => setTerm(text.trim()), 250);
    return () => clearTimeout(id);
  }, [text]);
  const matches = useQuery({
    queryKey: ["product-picker", term, status ?? "any"],
    queryFn: ({ signal }) => searchProductsPage({ search: term, ...(status ? { status } : {}), signal }),
    enabled: value === null,
    staleTime: 30_000,
    placeholderData: (previous) => previous,
  });
  const nameOf = (p: PickedProduct) => (locale === "ar" ? p.nameAr || p.nameEn : p.nameEn || p.nameAr);

  if (value !== null) {
    return (
      <div className="flex min-h-11 items-center justify-between gap-2 rounded-sm border border-ink-300 bg-surface px-3">
        <span className="truncate font-semibold text-ink-900">{nameOf(value)}</span>
        <Button size="sm" variant="text" onClick={() => onChange(null)}>
          {t("productPicker.change")}
        </Button>
      </div>
    );
  }
  const items = matches.data?.products ?? [];
  return (
    <div className="flex flex-col gap-1">
      <Input
        label={label ?? t("productPicker.label")}
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder={t("productPicker.placeholder")}
      />
      {matches.isFetching && items.length === 0 ? (
        <p className="text-caption text-ink-600">{t("productPicker.searching")}</p>
      ) : items.length === 0 ? (
        <p className="text-caption text-ink-600">{t(status === "active" ? "productPicker.noneActive" : "productPicker.none")}</p>
      ) : (
        <ul className="flex max-h-60 flex-col gap-0.5 overflow-y-auto rounded-sm border border-ink-200 bg-surface p-1">
          {items.map((product) => (
            <li key={product.id}>
              <button
                type="button"
                className="w-full rounded-sm px-3 py-2 text-start text-body2 hover:bg-ink-100"
                onClick={() => {
                  onChange({ id: product.id, nameAr: product.nameAr, nameEn: product.nameEn });
                  setText("");
                }}
              >
                {nameOf(product)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
