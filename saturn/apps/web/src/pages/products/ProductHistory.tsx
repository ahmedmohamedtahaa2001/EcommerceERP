import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";

import { Button, ErrorState, Skeleton } from "../../components/ui";
import { getProductChanges, type CatalogChange } from "../../lib/api/products";
import { formatDate, formatMoney } from "../../lib/format";
import { useT } from "../../lib/i18n";

const moment = (iso: string) => formatDate(iso, undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** What changed on this product in the last 90 days: from what, to what, when and by whom. */
export function ProductHistory({ productId }: { productId: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const query = useInfiniteQuery({
    queryKey: ["product", productId, "changes"],
    enabled: open,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => getProductChanges(productId, pageParam),
    getNextPageParam: (page) => page.next ?? undefined,
  });
  const shown = (c: CatalogChange, value: string | null) => {
    if (value === null || value === "" || value === "[]" || value === "{}") return t("history.empty");
    if ((c.field === "price_minor" || c.field === "compare_at_price_minor") && c.currency) return formatMoney(Number(value), c.currency);
    if (c.field === "status" && ["active", "draft", "archived"].includes(value)) return t(`productStatus.${value}`);
    return value;
  };
  const changes = query.data?.pages.flatMap((p) => p.changes) ?? [];

  return (
    <section aria-labelledby="history-title" className="rounded-lg bg-surface p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="history-title" className="text-subtitle2 font-semibold text-ink-900">{t("history.title")}</h2>
          <p className="text-caption text-ink-600">{t("history.hint")}</p>
        </div>
        <Button size="sm" variant="outlined" aria-expanded={open} onClick={() => setOpen(!open)}>{t(open ? "history.hide" : "history.show")}</Button>
      </div>
      {!open ? null : query.isLoading ? <Skeleton className="mt-3 h-24" />
        : query.isError ? <ErrorState error={query.error} onRetry={() => void query.refetch()} />
          : changes.length === 0 ? <p className="mt-3 text-body2 text-ink-600">{t("history.none")}</p> : (
            <ul className="mt-3 divide-y divide-ink-200">
              {changes.map((c) => (
                <li key={c.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2 text-body2">
                  <span className="min-w-0 break-words">
                    <span className="font-semibold text-ink-900">{t(`history.field.${c.field}`)}</span>
                    {c.sku ? <span className="ms-2 font-mono text-caption text-ink-600" dir="ltr">{c.sku}</span> : null}
                    {c.field === "images" ? null : (
                      <span className="block text-ink-700">
                        <bdi>{shown(c, c.before)}</bdi> <span aria-label={t("history.to")} className="inline-block rtl:-scale-x-100">→</span> <bdi className="font-semibold">{shown(c, c.after)}</bdi>
                      </span>
                    )}
                  </span>
                  <span className="text-caption text-ink-600">{c.source === "person" ? (c.by ?? t("history.person")) : t(`history.source.${c.source}`)} · {moment(c.createdAt)}</span>
                </li>
              ))}
            </ul>
          )}
      {open && query.hasNextPage ? <Button className="mt-3" size="sm" variant="outlined" loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>{t("history.more")}</Button> : null}
    </section>
  );
}
