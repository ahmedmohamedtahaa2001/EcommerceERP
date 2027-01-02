import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  closeArrivedEdit,
  listFailedEdits,
  listStuckWebhooks,
  retryFailedEdit,
  retryWebhook,
} from "../../../lib/api/integration-health";
import { problemMessage } from "../../../lib/api/problem-message";
import { formatNumber } from "../../../lib/format";
import { useT } from "../../../lib/i18n";
import {
  Button,
  Card,
  CardHeader,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Skeleton,
  Table,
  TD,
  TH,
  THead,
  TR,
  useToast,
} from "../../../components/ui";
import { labelOr, ProviderMark, When } from "./bits";

type Pending = { kind: "edit" | "arrived" | "webhook"; id: string; label: string } | null;

/**
 * The two things a person can safely retry, each through its existing API:
 * an edit that did not reach Shopify (sent again at the next sync), and a
 * webhook that stopped retrying (processed again now). Both ask first,
 * because both change data. Shown only to roles that may retry
 * (settings:write); webhooks are listed only for roles that may read them.
 */
export function RecoveryPanels({ canWrite, canSeeWebhooks, provider }: { canWrite: boolean; canSeeWebhooks: boolean; provider?: "shopify" | "bosta" }) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<Pending>(null);

  const showEdits = provider !== "bosta";
  const edits = useQuery({
    queryKey: ["integration-health", "failed-edits"],
    queryFn: ({ signal }) => listFailedEdits(signal),
    enabled: showEdits,
  });
  const webhooks = useQuery({
    queryKey: ["integration-health", "dead-webhooks"],
    queryFn: ({ signal }) => listStuckWebhooks(signal),
    enabled: canSeeWebhooks,
  });
  const finished = (message: string) => {
    toast.showToast("success", message);
    setPending(null);
    void queryClient.invalidateQueries({ queryKey: ["integration-health"] });
  };
  const done = {
    onSuccess: () => finished(t("health.retried")),
    onError: (error: unknown) => {
      setPending(null);
      toast.showToast("error", problemMessage(error, t("health.retryFailed")));
    },
  };
  const retryEdit = useMutation({ mutationFn: retryFailedEdit, ...done });
  const closeEdit = useMutation({ mutationFn: closeArrivedEdit, ...done, onSuccess: () => finished(t("hc.recovery.arrivedDone")) });
  const retryHook = useMutation({ mutationFn: retryWebhook, ...done });
  const hooks = (webhooks.data?.items ?? []).filter((w) => !provider || w.provider === provider);

  return (
    <>
      {showEdits ? (
        <Card id="failed-edits" className="flex flex-col gap-3 py-5">
          <CardHeader className="px-5" title={t("health.edits.title")} hint={t("hc.recovery.editsHint")} />
          {edits.isLoading ? (
            <Skeleton className="mx-5 h-20" />
          ) : edits.isError ? (
            <ErrorState error={edits.error} onRetry={() => void edits.refetch()} className="mx-5" />
          ) : (edits.data?.items.length ?? 0) === 0 ? (
            <EmptyState title={t("health.edits.empty")} className="mx-5" />
          ) : (
            <Table ariaLabel={t("health.edits.title")}>
              <THead>
                <tr>
                  <TH>{t("health.edits.kind")}</TH>
                  <TH numeric>{t("health.edits.attempts")}</TH>
                  <TH>{t("health.edits.error")}</TH>
                  <TH>{t("health.edits.when")}</TH>
                  {canWrite ? <TH><span className="sr-only">{t("health.retry")}</span></TH> : null}
                </tr>
              </THead>
              <tbody>
                {edits.data!.items.map((item) => (
                  <TR key={item.id}>
                    <TD>
                      {labelOr(t, `health.kind.${item.kind}`, item.kind)}
                      {item.stock ? (
                        <span className="block text-caption text-ink-600">
                          <bdi>{item.stock.sku ?? ""}</bdi> <bdi dir="ltr">{item.stock.delta > 0 ? "+" : ""}{formatNumber(item.stock.delta)}</bdi>
                          {item.stock.location ? <> · <bdi>{item.stock.location}</bdi></> : null}
                        </span>
                      ) : null}
                    </TD>
                    <TD numeric>{formatNumber(item.attempts)}</TD>
                    {item.maybeSent ? (
                      <TD className="min-w-56 max-w-md">{t("hc.recovery.maybe")}</TD>
                    ) : (
                      <TD className="max-w-md truncate" title={item.lastError ?? ""}>{item.lastError ?? ""}</TD>
                    )}
                    <TD>
                      <When at={item.createdAt} />
                    </TD>
                    {canWrite ? (
                      <TD className="whitespace-nowrap">
                        {item.maybeSent ? (
                          <Button size="sm" variant="secondary" className="me-2"
                            onClick={() => setPending({ kind: "arrived", id: item.id, label: item.stock?.sku ?? "" })}>
                            {t("hc.recovery.arrived")}
                          </Button>
                        ) : null}
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => setPending({ kind: "edit", id: item.id, label: item.stock?.sku ?? labelOr(t, `health.kind.${item.kind}`, item.kind) })}
                        >
                          {t("health.retry")}
                        </Button>
                      </TD>
                    ) : null}
                  </TR>
                ))}
              </tbody>
            </Table>
          )}
        </Card>
      ) : null}

      <Card id="dead-webhooks" className="flex flex-col gap-3 py-5">
        <CardHeader className="px-5" title={t("health.webhooks.title")} hint={t("hc.recovery.webhooksHint")} />
        {!canSeeWebhooks ? (
          <p className="px-5 text-body2 text-ink-600">{t("hc.hiddenHelp")}</p>
        ) : webhooks.isLoading ? (
          <Skeleton className="mx-5 h-20" />
        ) : webhooks.isError ? (
          <ErrorState error={webhooks.error} onRetry={() => void webhooks.refetch()} className="mx-5" />
        ) : hooks.length === 0 ? (
          <EmptyState title={t("health.webhooks.empty")} className="mx-5" />
        ) : (
          <Table ariaLabel={t("health.webhooks.title")}>
            <THead>
              <tr>
                <TH>{t("health.webhooks.source")}</TH>
                <TH>{t("hc.recovery.topic")}</TH>
                <TH>{t("health.webhooks.reference")}</TH>
                <TH numeric>{t("health.edits.attempts")}</TH>
                <TH>{t("health.edits.error")}</TH>
                <TH>{t("health.edits.when")}</TH>
                {canWrite ? <TH><span className="sr-only">{t("health.retry")}</span></TH> : null}
              </tr>
            </THead>
            <tbody>
              {hooks.map((item) => (
                <TR key={item.id}>
                  <TD>
                    <span className="flex items-center gap-2">
                      <ProviderMark provider={item.provider} size="sm" />
                      {labelOr(t, `health.provider.${item.provider}`, item.provider)}
                    </span>
                  </TD>
                  <TD>
                    <code className="text-caption" dir="ltr">
                      {item.topic}
                    </code>
                  </TD>
                  <TD dir="ltr">{item.externalResourceId ?? ""}</TD>
                  <TD numeric>{formatNumber(item.attempts)}</TD>
                  <TD className="max-w-md truncate" title={item.lastError ?? ""}>
                    {item.lastError ?? ""}
                  </TD>
                  <TD>
                    <When at={item.receivedAt} />
                  </TD>
                  {canWrite ? (
                    <TD>
                      <Button size="sm" variant="secondary" onClick={() => setPending({ kind: "webhook", id: item.id, label: item.topic })}>
                        {t("health.retry")}
                      </Button>
                    </TD>
                  ) : null}
                </TR>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      <ConfirmDialog
        open={pending !== null}
        onClose={() => setPending(null)}
        title={pending?.kind === "arrived" ? t("hc.recovery.confirmArrivedTitle") : pending?.kind === "edit" ? t("hc.recovery.confirmEditTitle") : t("hc.recovery.confirmHookTitle")}
        body={
          <p>
            {pending?.kind === "arrived"
              ? t("hc.recovery.confirmArrived", { what: pending.label })
              : pending?.kind === "edit"
              ? t("hc.recovery.confirmEdit", { what: pending.label })
              : t("hc.recovery.confirmHook", { what: pending?.label ?? "" })}
          </p>
        }
        confirmLabel={pending?.kind === "arrived" ? t("hc.recovery.arrived") : t("health.retry")}
        loading={retryEdit.isPending || closeEdit.isPending || retryHook.isPending}
        onConfirm={() => {
          if (!pending) return;
          if (pending.kind === "arrived") closeEdit.mutate(pending.id);
          else if (pending.kind === "edit") retryEdit.mutate(pending.id);
          else retryHook.mutate(pending.id);
        }}
      />
    </>
  );
}
