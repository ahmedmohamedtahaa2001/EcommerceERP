import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { getProductShopifyEdit, sendProductToShopify, type ProductShopifyEdit } from "../../lib/api/products";
import { problemMessage } from "../../lib/api/problem-message";
import { Button, useToast } from "../../components/ui";
import { useT } from "../../lib/i18n";

/** Reasons the page explains in the user's language; anything else shows only the server's text. */
const EXPLAINED = new Set([
  "variants-incomplete",
  "variants-missing-in-saturn",
  "variant-without-sku",
  "not-in-shopify",
  "push-no-variants",
  "push-no-price",
  "push-needs-options",
  "push-rejected",
  "shopify-product-sync-busy",
]);

const editKey = (productId: string) => ["product-shopify-edit", productId];

function useExplain() {
  const t = useT();
  return (edit: ProductShopifyEdit) =>
    t(`shopifyEdit.reason.${edit.code !== null && EXPLAINED.has(edit.code) ? edit.code : "other"}`);
}

/**
 * The message after a save: a success only when the change also reached
 * Shopify (or there was nothing to send); otherwise why it did not.
 */
export function useSavedToast(productId: string): (saved: string) => Promise<void> {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const explain = useExplain();
  return async (saved) => {
    try {
      const { edit } = await queryClient.fetchQuery({
        queryKey: editKey(productId),
        queryFn: () => getProductShopifyEdit(productId),
        staleTime: 0,
      });
      if (edit) toast.showToast("error", `${t("shopifyEdit.title")} ${explain(edit)}`);
      else toast.showToast("success", saved);
    } catch {
      // The save itself worked; only the Shopify state is unknown.
      toast.showToast("success", saved);
    }
  };
}

/** Shown while the product's latest change has not reached Shopify: why, and a button to send it again. */
export function ShopifyEditNotice({ productId, canWrite }: { productId: string; canWrite: boolean }) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const explain = useExplain();
  const query = useQuery({
    queryKey: editKey(productId),
    queryFn: () => getProductShopifyEdit(productId),
    enabled: productId !== "",
    // While it waits, SATURN tries again by itself.
    refetchInterval: (q) => (q.state.data?.edit?.status === "pending" ? 30_000 : false),
  });
  const retry = useMutation({
    mutationFn: () => sendProductToShopify(productId),
    onSuccess: async (report) => {
      if (report.status === "success") toast.showToast("success", t("shopifyEdit.sent"));
      else toast.showToast("error", t("shopifyEdit.stillNotSent"));
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: editKey(productId) }),
        queryClient.invalidateQueries({ queryKey: ["product", productId] }),
        queryClient.invalidateQueries({ queryKey: ["variants", productId] }),
      ]);
    },
    onError: (error) => toast.showToast("error", problemMessage(error, t("shopifyEdit.stillNotSent"))),
  });

  const edit = query.data?.edit;
  if (!edit) return null;
  return (
    <div role="alert" className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-alert bg-surface p-3">
      <div className="min-w-0 flex-1">
        <p className="text-body2 font-semibold text-alert">{t("shopifyEdit.title")}</p>
        <p className="mt-1 text-body2 text-ink-700">{explain(edit)}</p>
        {edit.reason ? (
          <p className="mt-1 break-words text-caption text-ink-600" dir="auto">
            {edit.reason}
          </p>
        ) : null}
        <p className="mt-1 text-caption text-ink-600">
          {t(edit.status === "pending" ? "shopifyEdit.pending" : "shopifyEdit.failed")}
        </p>
      </div>
      {canWrite ? (
        <Button size="sm" variant="outlined" loading={retry.isPending} onClick={() => retry.mutate()}>
          {t("shopifyEdit.retry")}
        </Button>
      ) : null}
    </div>
  );
}
