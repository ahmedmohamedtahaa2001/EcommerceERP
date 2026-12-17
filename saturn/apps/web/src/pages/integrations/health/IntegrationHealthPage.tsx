import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  getIntegrationHealth,
  listFailedEdits,
  listStuckWebhooks,
  retryFailedEdit,
  retryWebhook,
  type HealthLevel,
  type ProviderHealth,
} from "../../../lib/api/integration-health";
import { problemMessage } from "../../../lib/api/problem-message";
import { useSession } from "../../../lib/auth/store";
import { formatRelative } from "../../../lib/format";
import { useT } from "../../../lib/i18n";
import {
  Button,
  Card,
  EmptyState,
  ErrorState,
  PageHeader,
  Skeleton,
  Table,
  Tag,
  type TagTone,
  TD,
  TH,
  THead,
  useToast,
} from "../../../components/ui";

const TONE: Record<HealthLevel, TagTone> = { off: "neutral", ok: "success", delayed: "warning", attention: "alert" };

/** The text for a translation key, or the raw value when no text exists for it. */
function labelOr(t: (key: string) => string, key: string, raw: string): string {
  const label = t(key);
  return label === key ? raw : label;
}

function ProviderCard({ health }: { health: ProviderHealth }) {
  const t = useT();
  const when = (iso: string | null) => (iso ? formatRelative(iso) : t("health.fact.never"));
  const facts: Array<[string, string | number]> = health.connected
    ? [
        ["health.fact.lastSuccess", when(health.lastSuccessAt)],
        ["health.fact.lastWebhook", when(health.lastWebhookAt)],
        ...(health.provider === "shopify"
          ? ([
              ["health.fact.pendingEdits", health.pendingEdits],
              ["health.fact.failedEdits", health.failedEdits],
              ["health.fact.failedImports", health.failedImports],
            ] as Array<[string, number]>)
          : []),
        ["health.fact.waitingWebhooks", health.waitingWebhooks],
        ["health.fact.deadWebhooks", health.deadWebhooks],
      ]
    : [];
  return (
    <Card className="flex flex-col gap-3 p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-heading6 font-semibold text-ink-900">{t(`health.provider.${health.provider}`)}</h2>
        <Tag tone={TONE[health.level]}>{t(`health.level.${health.level}`)}</Tag>
      </div>
      {health.reasons.length > 0 ? (
        <ul className="list-disc ps-5 text-body2 text-ink-700">
          {health.reasons.map((r) => (
            <li key={r}>{labelOr(t, `health.reason.${r}`, r)}</li>
          ))}
        </ul>
      ) : null}
      {facts.length > 0 ? (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-body2">
          {facts.map(([key, value]) => (
            <div key={key} className="flex flex-col">
              <dt className="text-caption text-ink-500">{t(key)}</dt>
              <dd className="font-semibold text-ink-900">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {health.connected && health.lastError ? (
        <p className="text-body2 text-ink-700">
          <span className="font-semibold">{t("health.fact.lastError")}: </span>
          {health.lastError}
        </p>
      ) : null}
    </Card>
  );
}

export function IntegrationHealthPage() {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { session } = useSession();
  const canWrite = session?.user.permissions?.includes("settings:write") ?? false;

  const health = useQuery({
    queryKey: ["integration-health"],
    queryFn: ({ signal }) => getIntegrationHealth(signal),
    refetchInterval: 60_000,
  });
  const edits = useQuery({
    queryKey: ["integration-health", "failed-edits"],
    queryFn: ({ signal }) => listFailedEdits(signal),
  });
  const webhooks = useQuery({
    queryKey: ["integration-health", "dead-webhooks"],
    queryFn: ({ signal }) => listStuckWebhooks(signal),
  });

  const onRetried = {
    onSuccess: () => {
      toast.showToast("success", t("health.retried"));
      void queryClient.invalidateQueries({ queryKey: ["integration-health"] });
    },
    onError: (error: unknown) => toast.showToast("error", problemMessage(error, t("health.retryFailed"))),
  };
  const retryEdit = useMutation({ mutationFn: retryFailedEdit, ...onRetried });
  const retryHook = useMutation({ mutationFn: retryWebhook, ...onRetried });

  return (
    <div className="mx-auto flex w-full max-w-content flex-col gap-4">
      <PageHeader
        title={t("health.title")}
        description={t("health.description")}
        actions={
          <div className="flex gap-2">
            <Link to="/integrations" className="text-body2 font-semibold text-primary-700 underline-offset-2 hover:underline">
              {t("health.back")}
            </Link>
            <Button variant="secondary" onClick={() => void queryClient.invalidateQueries({ queryKey: ["integration-health"] })}>
              {t("health.refresh")}
            </Button>
          </div>
        }
      />

      {health.isLoading ? (
        <Skeleton className="h-40" />
      ) : health.isError ? (
        <ErrorState error={health.error} onRetry={() => void health.refetch()} />
      ) : health.data ? (
        <>
          <p className="text-caption text-ink-500">{t("health.checkedAt", { when: formatRelative(health.data.checkedAt) })}</p>
          <div className="grid gap-4 md:grid-cols-2">
            {health.data.providers.map((p) => (
              <ProviderCard key={p.provider} health={p} />
            ))}
          </div>
          <Card className="flex flex-col gap-1 p-4">
            <h2 className="text-heading6 font-semibold text-ink-900">{t("health.run.title")}</h2>
            {health.data.lastRun ? (
              <p className="text-body2 text-ink-700">
                {labelOr(t, `health.run.status.${health.data.lastRun.status}`, health.data.lastRun.status)} ·{" "}
                {formatRelative(health.data.lastRun.startedAt)}
                {health.data.lastRun.failedSteps.length > 0
                  ? ` · ${t("health.run.failedSteps", {
                      steps: health.data.lastRun.failedSteps.map((s) => labelOr(t, `sync.step.${s}`, s)).join("، "),
                    })}`
                  : ""}
              </p>
            ) : (
              <p className="text-body2 text-ink-600">{t("health.run.none")}</p>
            )}
          </Card>
        </>
      ) : null}

      <Card className="flex flex-col gap-3 p-4">
        <h2 className="text-heading6 font-semibold text-ink-900">{t("health.edits.title")}</h2>
        {edits.isLoading ? (
          <Skeleton className="h-20" />
        ) : (edits.data?.items.length ?? 0) === 0 ? (
          <EmptyState title={t("health.edits.empty")} />
        ) : (
          <Table ariaLabel={t("health.edits.title")}>
            <THead>
              <tr>
                <TH>{t("health.edits.kind")}</TH>
                <TH>{t("health.edits.attempts")}</TH>
                <TH>{t("health.edits.error")}</TH>
                <TH>{t("health.edits.when")}</TH>
                {canWrite ? <TH /> : null}
              </tr>
            </THead>
            <tbody>
              {edits.data!.items.map((item) => (
                <tr key={item.id}>
                  <TD>{labelOr(t, `health.kind.${item.kind}`, item.kind)}</TD>
                  <TD>{item.attempts}</TD>
                  <TD className="max-w-md truncate" title={item.lastError ?? ""}>{item.lastError ?? ""}</TD>
                  <TD>{formatRelative(item.createdAt)}</TD>
                  {canWrite ? (
                    <TD>
                      <Button size="sm" variant="secondary" disabled={retryEdit.isPending} onClick={() => retryEdit.mutate(item.id)}>
                        {t("health.retry")}
                      </Button>
                    </TD>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      <Card className="flex flex-col gap-3 p-4">
        <h2 className="text-heading6 font-semibold text-ink-900">{t("health.webhooks.title")}</h2>
        {webhooks.isLoading ? (
          <Skeleton className="h-20" />
        ) : (webhooks.data?.items.length ?? 0) === 0 ? (
          <EmptyState title={t("health.webhooks.empty")} />
        ) : (
          <Table ariaLabel={t("health.webhooks.title")}>
            <THead>
              <tr>
                <TH>{t("health.webhooks.source")}</TH>
                <TH>{t("health.webhooks.reference")}</TH>
                <TH>{t("health.edits.attempts")}</TH>
                <TH>{t("health.edits.error")}</TH>
                <TH>{t("health.edits.when")}</TH>
                {canWrite ? <TH /> : null}
              </tr>
            </THead>
            <tbody>
              {webhooks.data!.items.map((item) => (
                <tr key={item.id}>
                  <TD>{t(`health.provider.${item.provider}`)}</TD>
                  <TD>{item.externalResourceId ?? ""}</TD>
                  <TD>{item.attempts}</TD>
                  <TD className="max-w-md truncate" title={item.lastError ?? ""}>{item.lastError ?? ""}</TD>
                  <TD>{formatRelative(item.receivedAt)}</TD>
                  {canWrite ? (
                    <TD>
                      <Button size="sm" variant="secondary" disabled={retryHook.isPending} onClick={() => retryHook.mutate(item.id)}>
                        {t("health.retry")}
                      </Button>
                    </TD>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
    </div>
  );
}
