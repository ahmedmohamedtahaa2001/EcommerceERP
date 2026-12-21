import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  getShopifyConnection,
  listShopifyImports,
  retryShopifyImport,
  testShopifyConnection,
  type ShopifyOrderImport,
} from "../../lib/api/shopify";
import { problemMessage } from "../../lib/api/problem-message";
import { runSync } from "../../lib/api/sync";
import { SESSION_QUERY_KEY, useSession } from "../../lib/auth/store";
import { formatRelative } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { BostaCard } from "./BostaCard";
import {
  Button,
  Card,
  Checkbox,
  EmptyState,
  ErrorState,
  PageHeader,
  Skeleton,
  Table,
  Tag,
  TD,
  TH,
  THead,
  useToast,
} from "../../components/ui";

function useCan(permission: string): boolean {
  const { session } = useSession();
  return session?.user.permissions?.includes(permission) ?? false;
}

/** The address Shopify should send orders to: this console's origin plus the business's webhook path. */
export function webhookUrl(origin: string, path: string): string {
  return `${origin.replace(/\/$/, "")}${path}`;
}

/** Why an import failed, in the reader's language, keeping the SKU when the server named one. */
export function importProblem(
  item: Pick<ShopifyOrderImport, "errorCode" | "errorDetail">,
  t: (key: string, params?: Record<string, string | number>) => string,
): string {
  if (item.errorCode === null) return "";
  const key = `problem.${item.errorCode}`;
  const label = t(key);
  const base = label === key ? t("shopify.imports.unknownProblem") : label;
  const sku = /sku: (.+)$/.exec(item.errorDetail ?? "")?.[1];
  return sku ? `${base} (SKU: ${sku})` : base;
}

/** The Admin API part of the connection form, in the select's own words. */
export interface AdminAuthState {
  /** Empty = not configured; the Admin API part of the save is then omitted. */
  authType: "" | "dev_dashboard" | "legacy_token";
  clientId: string;
  clientSecret: string;
  legacyToken: string;
}

/**
 * The `adminAuth` part of the save body. An empty secret/token is left out so
 * the stored one is kept — the same keep-what-I-have rule as the webhook
 * secret. Returns nothing when the Admin API is not configured.
 */
export function buildAdminAuth(
  state: AdminAuthState,
):
  | { authType: "dev_dashboard"; clientId: string; clientSecret?: string }
  | { authType: "legacy_token"; legacyToken: string }
  | undefined {
  if (state.authType === "dev_dashboard") {
    return {
      authType: "dev_dashboard",
      clientId: state.clientId.trim(),
      ...(state.clientSecret.trim()
        ? { clientSecret: state.clientSecret.trim() }
        : {}),
    };
  }
  if (state.authType === "legacy_token") {
    return {
      authType: "legacy_token",
      legacyToken: state.legacyToken.trim(),
    };
  }
  return undefined;
}

/** One saved value in the connection summary; secrets show only whether they are saved. */
function SummaryRow({ label, value, ok }: { label: string; value: string; ok?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-caption text-ink-600">{label}</dt>
      <dd
        dir="auto"
        className={`truncate font-medium ${ok === false ? "text-alert" : ok ? "text-success" : "text-ink-900"}`}
      >
        {ok ? "✓ " : ""}
        {value}
      </dd>
    </div>
  );
}

function ShopifyConnectionCard() {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const canWrite = useCan("settings:write");
  const query = useQuery({
    queryKey: ["shopify-connection"],
    queryFn: getShopifyConnection,
  });
  const connection = query.data?.connection ?? null;
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["shopify-connection"] }),
      // The account menu shows the linked store from the session.
      queryClient.invalidateQueries({ queryKey: SESSION_QUERY_KEY }),
    ]);
  const syncAll = useMutation({
    mutationFn: runSync,
    onSuccess: async (r) => {
      toast.showToast("success", r.started ? t("sync.started") : t("sync.alreadyRunning"));
      await queryClient.invalidateQueries({ queryKey: ["sync-status"] });
    },
    onError: (error) =>
      toast.showToast("error", problemMessage(error, t("sync.failed"))),
  });
  const testConnection = useMutation({
    mutationFn: testShopifyConnection,
    onSuccess: async (result) => {
      toast.showToast(
        "success",
        `${t("shopify.admin.testOk")} — ${result.shopName}`,
      );
      await refresh();
    },
    onError: (error) =>
      toast.showToast("error", problemMessage(error, t("state.error"))),
  });
  if (query.isLoading) return <Skeleton className="h-64 w-full" />;
  if (query.isError) {
    return <ErrorState error={query.error} onRetry={query.refetch} />;
  }

  return (
    <Card className="flex flex-col gap-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-subtitle1 font-semibold text-ink-900">Shopify</h2>
        {connection === null ? (
          <Tag tone="neutral">{t("shopify.status.notConnected")}</Tag>
        ) : connection.uninstalledAt ? (
          <Tag tone="alert">{t("shopify.status.uninstalled")}</Tag>
        ) : connection.active ? (
          <Tag tone="success">{t("shopify.status.connected")}</Tag>
        ) : (
          <Tag tone="warning">{t("shopify.status.paused")}</Tag>
        )}
      </div>
      {connection === null ? <p className="text-body2 text-ink-600">{t("shopify.intro")}</p> : null}
      {connection?.uninstalledAt ? <p className="text-body2 text-alert">{t("shopify.uninstalledNote")}</p> : null}

      {connection !== null ? (
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-md bg-ink-100/60 px-4 py-3">
          <dl className="flex flex-wrap gap-x-8 gap-y-2 text-body2">
            <div className="flex flex-col">
              <dt className="text-caption text-ink-600">{t("shopify.shopDomain")}</dt>
              <dd className="font-medium text-ink-900" dir="ltr">{connection.shopDomain}</dd>
            </div>
            <div className="flex flex-col">
              <dt className="text-caption text-ink-600">{t("shopify.admin.lastTest")}</dt>
              <dd className={connection.lastTestError !== null ? "font-medium text-alert-dark" : "font-medium text-ink-900"}>
                {connection.lastTestError !== null
                  ? t("shopify.admin.lastTestFailed")
                  : connection.lastTestAt !== null
                    ? formatRelative(connection.lastTestAt)
                    : "—"}
              </dd>
            </div>
            <div className="flex flex-col">
              <dt className="text-caption text-ink-600">{t("sync.title")}</dt>
              <dd className="text-ink-800">{t("sync.auto")}</dd>
            </div>
          </dl>
          {canWrite && connection.authType ? (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outlined"
                size="sm"
                loading={testConnection.isPending}
                onClick={() => testConnection.mutate()}
              >
                {t("shopify.admin.test")}
              </Button>
              <Button size="sm" loading={syncAll.isPending} onClick={() => syncAll.mutate()}>
                {t("sync.now")}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}

      {connection !== null && connection.lastTestError !== null ? (
        <p role="alert" className="rounded-md border border-alert/30 bg-alert-light px-3 py-2 text-body2 text-alert-dark">
          {t("shopify.admin.lastTestFailed")}: {connection.lastTestError}
        </p>
      ) : null}

      {connection !== null ? (
        <details className="group rounded-md border border-ink-200 text-body2 text-ink-700">
          <summary className="flex cursor-pointer select-none list-none items-center justify-between px-4 py-2.5 font-medium text-ink-800 hover:bg-ink-100/50 [&::-webkit-details-marker]:hidden">
            {t("shopify.details")}
            <span aria-hidden="true" className="text-ink-500 transition-transform group-open:rotate-180">⌄</span>
          </summary>
          <div className="flex flex-col gap-3 border-t border-ink-200 p-4">
            <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
              {/* App links are signed with the app's client secret: no separate webhook secret. */}
              {connection.authType !== "dev_dashboard" ? (
                <SummaryRow
                  label={t("shopify.secret")}
                  value={connection.hasWebhookSecret ? t("shopify.summary.saved") : t("shopify.summary.missing")}
                  ok={connection.hasWebhookSecret}
                />
              ) : null}
              <SummaryRow
                label={t("shopify.admin.authType")}
                value={
                  connection.authType === "dev_dashboard"
                    ? t("shopify.admin.authType.devDashboard")
                    : connection.authType === "legacy_token"
                      ? t("shopify.admin.authType.legacyToken")
                      : t("shopify.admin.authType.notConfigured")
                }
              />
              {connection.authType === "dev_dashboard" ? (
                <>
                  <SummaryRow label={t("shopify.admin.clientId")} value={connection.clientId ?? "—"} />
                  <SummaryRow
                    label={t("shopify.admin.clientSecret")}
                    value={connection.hasClientCredentials ? t("shopify.summary.saved") : t("shopify.summary.missing")}
                    ok={connection.hasClientCredentials}
                  />
                </>
              ) : null}
              {connection.authType === "legacy_token" ? (
                <SummaryRow
                  label={t("shopify.admin.legacyToken")}
                  value={connection.hasAdminToken ? t("shopify.summary.saved") : t("shopify.summary.missing")}
                  ok={connection.hasAdminToken}
                />
              ) : null}
            </dl>
            {connection.scopes !== null ? (
              <details className="min-w-0">
                <summary className="cursor-pointer select-none">
                  {t("shopify.admin.scopes")} ({connection.scopes.split(",").filter(Boolean).length})
                </summary>
                <ul dir="ltr" className="mt-2 flex flex-wrap gap-1">
                  {connection.scopes.split(",").filter(Boolean).map((scope) => (
                    <li key={scope} className="max-w-full break-all rounded-sm bg-ink-100 px-1.5 py-0.5 font-code text-caption text-ink-700">
                      {scope.trim()}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}
            {/* Linking and changing the store is for the SATURN administrator. */}
            <p className="text-caption text-ink-600">{t("shopify.managed.linked")}</p>
          </div>
        </details>
      ) : (
        <p className="rounded-md border border-ink-200 bg-ink-100 px-3 py-2 text-body2 text-ink-700">
          {t("shopify.managed.notLinked")}
        </p>
      )}

      {connection !== null && query.data?.changesWebhookPath ? (
        <details className="group rounded-md border border-ink-200 text-body2 text-ink-700">
          <summary className="flex cursor-pointer select-none list-none items-center justify-between px-4 py-2.5 font-medium text-ink-800 hover:bg-ink-100/50 [&::-webkit-details-marker]:hidden">
            {t("shopify.instant.title")}
            <span aria-hidden="true" className="text-ink-500 transition-transform group-open:rotate-180">⌄</span>
          </summary>
          <div className="border-t border-ink-200 px-4 pb-3">
          <p className="mt-2">{t("shopify.instant.body")}</p>
          <label className="mt-2 flex flex-col gap-1">
            <span className="text-caption font-semibold text-ink-600">{t("shopify.instant.url")}</span>
            <input
              readOnly
              dir="ltr"
              className="h-9 rounded-md border border-ink-300 bg-ink-100 px-2 font-mono text-caption text-ink-900"
              value={webhookUrl(window.location.origin, query.data.changesWebhookPath)}
              onFocus={(event) => event.currentTarget.select()}
            />
          </label>
        </div>
        </details>
      ) : null}

    </Card>
  );
}

function ShopifyImports() {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const canRetry = useCan("orders:write");
  const [onlyFailed, setOnlyFailed] = useState(false);
  const query = useQuery({
    queryKey: ["shopify-imports", onlyFailed],
    queryFn: () => listShopifyImports(onlyFailed ? "failed" : undefined),
    refetchInterval: 30_000,
  });
  const retry = useMutation({
    mutationFn: retryShopifyImport,
    onSuccess: async (result) => {
      toast.showToast(
        result.status === "imported" ? "success" : "warning",
        result.status === "imported"
          ? t("shopify.imports.retryOk")
          : t("shopify.imports.retryStillFailing"),
      );
      await queryClient.invalidateQueries({ queryKey: ["shopify-imports"] });
      await queryClient.invalidateQueries({ queryKey: ["orders"] });
    },
    onError: (error) =>
      toast.showToast("error", problemMessage(error, t("state.error"))),
  });

  const rows = query.data?.imports ?? [];
  return (
    <Card className="flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-subtitle1 font-semibold text-ink-900">
          {t("shopify.imports.title")}
        </h2>
        <Checkbox
          label={t("shopify.imports.onlyFailed")}
          checked={onlyFailed}
          onChange={setOnlyFailed}
        />
      </div>
      {query.isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={query.refetch} />
      ) : rows.length === 0 ? (
        <EmptyState
          title={t("shopify.imports.emptyTitle")}
          description={t("shopify.imports.emptyHint")}
        />
      ) : (
        <div className="overflow-x-auto">
          <Table ariaLabel={t("shopify.imports.title")} zebra>
            <THead>
              <tr>
                <TH>{t("shopify.imports.col.order")}</TH>
                <TH>{t("shopify.imports.col.received")}</TH>
                <TH>{t("shopify.imports.col.result")}</TH>
                <TH>{t("shopify.imports.col.action")}</TH>
              </tr>
            </THead>
            <tbody>
              {rows.map((item) => (
                <tr key={item.id} className="border-b border-ink-200">
                  <TD className="font-mono font-semibold" dir="ltr">
                    {item.shopifyOrderName ?? item.shopifyOrderId}
                  </TD>
                  <TD>{formatRelative(item.receivedAt)}</TD>
                  <TD>
                    {item.status === "imported" ? (
                      <Tag tone="success">{t("shopify.imports.imported")}</Tag>
                    ) : (
                      <div className="flex flex-col gap-1">
                        <Tag tone="alert">{t("shopify.imports.failed")}</Tag>
                        <span className="text-caption text-ink-700">
                          {importProblem(item, t)}
                        </span>
                      </div>
                    )}
                  </TD>
                  <TD>
                    {item.orderId !== null ? (
                      <Link
                        to={`/orders/${item.orderId}`}
                        className="text-primary hover:underline"
                      >
                        {t("shopify.imports.openOrder")}
                      </Link>
                    ) : canRetry ? (
                      <Button
                        size="sm"
                        variant="outlined"
                        loading={retry.isPending && retry.variables === item.id}
                        onClick={() => retry.mutate(item.id)}
                      >
                        {t("shopify.imports.retry")}
                      </Button>
                    ) : null}
                  </TD>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
    </Card>
  );
}

/** Links to outside systems. Shopify sends its orders here. */
export function IntegrationsPage() {
  const t = useT();
  const canSeeOrders = useCan("orders:read");
  return (
    <div className="mx-auto flex w-full max-w-content flex-col gap-4">
      <PageHeader
        title={t("integrations.title")}
        description={t("integrations.description")}
        actions={
          <Link
            to="/integrations/health"
            className="inline-flex h-10 items-center rounded-md border border-ink-300 bg-surface px-4 text-body2 font-semibold text-ink-800 shadow-xs transition-colors hover:border-ink-400 hover:bg-ink-100"
          >
            {t("health.link")}
          </Link>
        }
      />
      <ShopifyConnectionCard />
      <BostaCard />
      {canSeeOrders ? <ShopifyImports /> : null}
    </div>
  );
}
