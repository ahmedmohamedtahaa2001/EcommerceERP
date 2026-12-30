import { useState } from "react";
import { Link } from "react-router-dom";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { HELD_QUERY } from "../../components/held-orders/HeldOrdersNotice";
import { retryShopifyImport, type ShopifyOrderImport } from "../../lib/api/shopify";
import { ApiError } from "../../lib/api/client";
import { problemMessage } from "../../lib/api/problem-message";
import { useCan } from "../../lib/auth/use-can";
import { formatNumber, formatRelative } from "../../lib/format";
import { heldFix, importProblem } from "../../lib/held-orders";
import { useT } from "../../lib/i18n";
import { Button, Card, EmptyState, ErrorState, PageHeader, Skeleton, useToast } from "../../components/ui";

/**
 * Shopify orders that did not become SATURN orders (`/orders/held`): why, where
 * to fix each one, and try again: one, or all, one after the other.
 */
export function HeldOrdersPage() {
  const t = useT();
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const canRetry = useCan("orders:write");
  const query = useQuery(HELD_QUERY);
  const [running, setRunning] = useState<{ done: number; of: number; id: string } | null>(null);
  const rows = query.data?.imports ?? [];
  const total = query.data?.total ?? 0;

  /** In turn, oldest first. One order that cannot be tried is counted and passed; no access or no connection stops the rest. */
  const work = async (items: readonly ShopifyOrderImport[]) => {
    let entered = 0;
    let tried = 0;
    try {
      for (const item of items) {
        setRunning({ done: tried, of: items.length, id: item.id });
        const imported = await retryShopifyImport(item.id).then((r) => r.status === "imported").catch((error: unknown) => {
          if (items.length > 1 && error instanceof ApiError && ![0, 401, 403, 429, 502, 503, 504].includes(error.status)) return false;
          throw error;
        });
        tried += 1;
        if (imported) entered += 1;
      }
      showToast(entered === tried ? "success" : "warning",
        t("held.result", { entered: formatNumber(entered), left: formatNumber(tried - entered) }));
    } catch (error) {
      const why = problemMessage(error, t("held.stopped"));
      showToast("error", items.length === 1 ? why
        : `${t("held.stoppedAt", { tried: formatNumber(tried), of: formatNumber(items.length), entered: formatNumber(entered) })} ${why}`);
    } finally {
      setRunning(null);
      await queryClient.invalidateQueries({ queryKey: ["shopify-imports"] });
      await queryClient.invalidateQueries({ queryKey: ["orders"] });
    }
  };

  // Leaving the page does not stop the work; the shared key keeps a second run from starting.
  const { mutate: retry } = useMutation({ mutationKey: ["held-retry"], mutationFn: work });
  const busy = useIsMutating({ mutationKey: ["held-retry"] }) > 0;

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={t("held.title")}
        description={t("held.description")}
        actions={
          <>
            <Link to="/orders"><Button variant="outlined">{t("held.back")}</Button></Link>
            {canRetry && rows.length > 1 ? (
              <Button loading={running !== null && running.of > 1} disabled={busy} onClick={() => retry(rows)}>
                {t("held.retryAll", { count: formatNumber(rows.length) })}
              </Button>
            ) : null}
          </>
        }
      />
      {running && running.of > 1 ? (
        <p role="status" className="text-ink-700">{t("held.progress", { done: formatNumber(running.done), of: formatNumber(running.of) })}</p>
      ) : null}
      <Card className="flex flex-col gap-3 p-4">
        {query.isLoading ? <Skeleton className="h-24 w-full" />
          : query.isError ? <ErrorState error={query.error} onRetry={query.refetch} />
          : rows.length === 0 ? <EmptyState title={t("held.empty")} description={t("held.empty.hint")} />
          : (
            <>
              {total > rows.length ? (
                <p className="text-caption text-ink-600">{t("held.capped", { shown: formatNumber(rows.length), total: formatNumber(total) })}</p>
              ) : null}
              <ul aria-label={t("held.title")} className="divide-y divide-ink-200">
                {rows.map((item) => (
                  <li key={item.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
                    <div className="shrink-0 sm:w-44">
                      <p className="font-mono font-semibold text-ink-900"><bdi>{item.shopifyOrderName ?? item.shopifyOrderId}</bdi></p>
                      <p className="text-caption text-ink-600">{t("held.meta", { when: formatRelative(item.receivedAt), n: formatNumber(item.attempts) })}</p>
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold text-ink-900">{importProblem(item, t)}</p>
                      <p className="text-caption text-ink-700">{t(`held.fix.${heldFix(item)}`)}</p>
                    </div>
                    {canRetry ? (
                      <Button size="sm" variant="outlined" className="self-start" disabled={busy} loading={running?.id === item.id}
                        aria-label={t("held.retryOne", { order: item.shopifyOrderName ?? item.shopifyOrderId })} onClick={() => retry([item])}>
                        {t("shopify.imports.retry")}
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            </>
          )}
      </Card>
    </div>
  );
}
