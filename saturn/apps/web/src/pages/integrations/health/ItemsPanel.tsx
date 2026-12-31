import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";

import type { HealthItem } from "@saturn/contracts/integration-health";
import { listHealthItems, retryOrderImport } from "../../../lib/api/integration-health";
import { importProblem } from "../../../lib/held-orders";
import { problemMessage } from "../../../lib/api/problem-message";
import { formatNumber } from "../../../lib/format";
import { useT } from "../../../lib/i18n";
import { useSession } from "../../../lib/auth/store";
import { Button, Card, CardHeader, EmptyState, ErrorState, Skeleton, Table, Tag, TD, TH, THead, TR, useToast } from "../../../components/ui";
import { labelOr, When } from "./bits";

/** What a person would look for: the order's number, or the provider's own. */
const nameOf = (x: HealthItem) => x.label ?? x.externalId?.split("@")[0]!.split("/").at(-1) ?? "—";

/**
 * Each record that is not in step: which one, why, and what happens next.
 * Edits and webhooks have their own lists below, with their own buttons.
 */
export function ItemsPanel({ provider }: { provider?: "shopify" | "bosta" }) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { session } = useSession();
  const mayRetry = (session?.user.permissions ?? []).includes("orders:write");
  const list = useQuery({ queryKey: ["integration-health", "items", provider ?? "all"], queryFn: ({ signal }) => listHealthItems(provider, signal) });
  const retry = useMutation({
    mutationFn: retryOrderImport,
    onSuccess: (r) => {
      if (r.status === "imported") toast.showToast("success", t("hc.items.imported"));
      else toast.showToast("error", t("hc.items.stillFailed"));
      void queryClient.invalidateQueries({ queryKey: ["integration-health"] });
    },
    onError: (error: unknown) => toast.showToast("error", problemMessage(error, t("health.retryFailed"))),
  });
  const rows = list.data?.items ?? [];
  return (
    <Card id="items" className="flex flex-col gap-3 py-5">
      <CardHeader className="px-5" title={t("hc.items.title")} hint={t("hc.items.hint")} />
      {list.isLoading ? <Skeleton className="mx-5 h-20" /> : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} className="mx-5" />
      ) : rows.length === 0 ? <EmptyState title={t("hc.items.empty")} className="mx-5" /> : (
        <Table ariaLabel={t("hc.items.title")}>
          <THead><tr>
            <TH>{t("hc.items.what")}</TH><TH>{t("hc.items.which")}</TH><TH>{t("health.edits.error")}</TH>
            <TH numeric>{t("health.edits.attempts")}</TH><TH>{t("hc.items.last")}</TH><TH>{t("hc.items.next")}</TH>
          </tr></THead>
          <tbody>
            {rows.map((x) => (
              <TR key={`${x.source}:${x.entity}:${x.operation}:${x.externalId ?? x.id}`}>
                <TD>
                  {labelOr(t, `hc.items.entity.${x.entity}`, x.entity)}
                  {x.state === "unclear" ? <span className="block"><Tag tone="warning">{t("hc.items.unclear")}</Tag></span> : null}
                </TD>
                <TD>
                  {x.internalId && (x.entity === "order" || x.entity === "parcel")
                    ? <Link className="text-primary underline" to={`/orders/${x.internalId}`}><bdi dir="ltr">{nameOf(x)}</bdi></Link>
                    : <bdi dir="ltr">{nameOf(x)}</bdi>}
                </TD>
                <TD className="min-w-56 max-w-md"><bdi>{x.source === "parcel" ? t("hc.items.parcel") : x.source === "import" ? importProblem({ errorCode: x.code, errorDetail: x.error }, t) : (x.error ?? "—")}</bdi></TD>
                <TD numeric>{x.attempts === null ? "—" : formatNumber(x.attempts)}</TD>
                <TD><When at={x.lastAttemptAt ?? x.firstFailedAt} /></TD>
                <TD>
                  {x.source === "import" && mayRetry && x.id ? (
                    <Button size="sm" variant="secondary" loading={retry.isPending && retry.variables === x.id} onClick={() => retry.mutate(x.id!)}>{t("health.retry")}</Button>
                  ) : (
                    <span className="text-body2 text-ink-600">{t(x.next === "person" ? "hc.items.person" : x.state === "unclear" || x.mayPass ? "hc.items.auto" : "hc.items.autoData")}</span>
                  )}
                </TD>
              </TR>
            ))}
          </tbody>
        </Table>
      )}
      {(list.data?.total ?? 0) > (list.data?.items.length ?? 0) ? <p className="px-5 text-caption text-ink-600">{t("hc.items.more", { shown: formatNumber(list.data!.items.length), total: formatNumber(list.data!.total) })}</p> : null}
    </Card>
  );
}
