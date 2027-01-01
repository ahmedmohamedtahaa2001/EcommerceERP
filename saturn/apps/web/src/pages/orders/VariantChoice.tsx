import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { ProductPicker, type PickedProduct } from "../../components/ProductPicker";
import { Button, ErrorState, Skeleton } from "../../components/ui";
import { listVariants } from "../../lib/api/products";
import { useLocale, useT } from "../../lib/i18n";

export interface ChosenVariant { id: string; sku: string; name: string }

/** Finds a product on sale by name or SKU, then which one of it (size, colour). */
export function VariantChoice({ label, onChoose }: { label: string; onChoose: (variant: ChosenVariant) => void }) {
  const t = useT();
  const { locale } = useLocale();
  const [product, setProduct] = useState<PickedProduct | null>(null);
  const variants = useQuery({ queryKey: ["product-variants", product?.id], queryFn: () => listVariants(product!.id), enabled: product !== null });
  const name = product ? (locale === "ar" ? product.nameAr || product.nameEn : product.nameEn || product.nameAr) : "";
  return (
    <div className="flex flex-col gap-2">
      <ProductPicker label={label} status="active" value={product} onChange={setProduct} />
      {product === null ? null : variants.isLoading ? <Skeleton className="h-11 w-full" />
        : variants.isError ? <ErrorState error={variants.error} onRetry={() => void variants.refetch()} />
        : (
          <ul className="flex flex-col gap-1" aria-label={t("orders.match.which")}>
            {(variants.data?.variants ?? []).map((v) => {
              const options = Object.values(v.attributes ?? {}).filter((x) => x && x !== "Default Title").join(" / ");
              return (
                <li key={v.id}>
                  <Button variant="outlined" className="w-full justify-between" onClick={() => onChoose({ id: v.id, sku: v.sku, name: options ? `${name} · ${options}` : name })}>
                    <span dir="auto">{options || name}</span><span className="font-mono text-caption" dir="ltr">{v.sku}</span>
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
    </div>
  );
}
