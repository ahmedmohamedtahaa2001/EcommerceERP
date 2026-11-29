import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  disconnectShopify,
  getShopifyConnection,
  importShopifyOrders,
  listShopifyImports,
  listShopifyProductSyncs,
  retryShopifyImport,
  saveShopifyConnection,
  syncShopifyProducts,
  syncShopifyStock,
  testShopifyConnection,
  type ShopifyOrderImport,
} from "../../lib/api/shopify";
import { problemMessage } from "../../lib/api/problem-message";
import { useSession } from "../../lib/auth/store";
import { formatRelative } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { BostaCard } from "./BostaCard";
import {
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Input,
  PageHeader,
  Select,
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

function ShopifyConnectionCard() {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const canWrite = useCan("settings:write");
  const query = useQuery({
    queryKey: ["shopify-connection"],
    queryFn: getShopifyConnection,
  });
  const [shopDomain, setShopDomain] = useState("");
  const [secret, setSecret] = useState("");
  const [active, setActive] = useState(true);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [adminAuth, setAdminAuth] = useState<AdminAuthState>({
    authType: "",
    clientId: "",
    clientSecret: "",
    legacyToken: "",
  });

  const connection = query.data?.connection ?? null;
  useEffect(() => {
    if (connection) {
      setShopDomain(connection.shopDomain);
      setActive(connection.active);
      setAdminAuth((current) => ({
        ...current,
        authType: connection.authType ?? "",
        ...(connection.authType === "dev_dashboard"
          ? {
              clientId: connection.hasClientCredentials ? current.clientId : "",
            }
          : {}),
      }));
    }
  }, [connection]);

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ["shopify-connection"] });
  const adminBody = buildAdminAuth(adminAuth);
  const save = useMutation({
    mutationFn: () =>
      saveShopifyConnection({
        shopDomain,
        active,
        ...(secret.trim() ? { webhookSecret: secret.trim() } : {}),
        ...(adminBody ? { adminAuth: adminBody } : {}),
      }),
    onSuccess: async () => {
      setSecret("");
      setAdminAuth((current) => ({
        ...current,
        clientSecret: "",
        legacyToken: "",
      }));
      toast.showToast("success", t("shopify.saved"));
      await refresh();
    },
    onError: (error) =>
      toast.showToast("error", problemMessage(error, t("shopify.saveFailed"))),
  });
  const productSyncRuns = useQuery({
    queryKey: ["shopify-product-syncs"],
    queryFn: listShopifyProductSyncs,
    enabled: canWrite && query.data?.connection !== null && query.data?.connection !== undefined,
  });
  const syncProducts = useMutation({
    mutationFn: syncShopifyProducts,
    onSuccess: async (run) => {
      toast.showToast(
        run.status === "success" ? "success" : "error",
        run.status === "success"
          ? t("shopify.sync.done")
          : `${t("shopify.sync.failed")}${run.error ? `: ${run.error}` : ""}`,
      );
      await queryClient.invalidateQueries({ queryKey: ["shopify-product-syncs"] });
    },
    onError: (error) =>
      toast.showToast("error", problemMessage(error, t("state.error"))),
  });
  const lastRun = productSyncRuns.data?.runs[0];
  const syncStock = useMutation({
    mutationFn: syncShopifyStock,
    onSuccess: async (report) => {
      toast.showToast(
        report.status === "success" ? "success" : "error",
        report.status === "success"
          ? t("shopify.stock.done", {
              locations: report.locations,
              adjusted: report.adjusted,
              unchanged: report.unchanged,
            })
          : `${t("shopify.stock.failed")}${report.error ? `: ${report.error}` : ""}`,
      );
      await queryClient.invalidateQueries({ queryKey: ["locations"] });
    },
    onError: (error) =>
      toast.showToast("error", problemMessage(error, t("state.error"))),
  });
  const importOrders = useMutation({
    mutationFn: importShopifyOrders,
    onSuccess: async (report) => {
      toast.showToast(
        report.status === "success" ? "success" : "error",
        report.status === "success"
          ? t("shopify.orders.done", {
              fetched: report.fetched,
              imported: report.imported,
              failed: report.failed,
            })
          : `${t("shopify.orders.failed")}${report.error ? `: ${report.error}` : ""}`,
      );
      await queryClient.invalidateQueries();
    },
    onError: (error) =>
      toast.showToast("error", problemMessage(error, t("state.error"))),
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
  const disconnect = useMutation({
    mutationFn: disconnectShopify,
    onSuccess: async () => {
      setConfirmDisconnect(false);
      setShopDomain("");
      setSecret("");
      toast.showToast("success", t("shopify.disconnected"));
      await refresh();
    },
    onError: (error) => {
      setConfirmDisconnect(false);
      toast.showToast("error", problemMessage(error, t("state.error")));
    },
  });

  if (query.isLoading) return <Skeleton className="h-64 w-full" />;
  if (query.isError) {
    return <ErrorState error={query.error} onRetry={query.refetch} />;
  }

  const url = webhookUrl(window.location.origin, query.data?.webhookPath ?? "");
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.showToast("success", t("shopify.copied"));
    } catch {
      toast.showToast("error", t("shopify.copyFailed"));
    }
  };

  return (
    <Card className="flex flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-subtitle1 font-bold text-ink-900">Shopify</h2>
        {connection === null ? (
          <Tag tone="neutral">{t("shopify.status.notConnected")}</Tag>
        ) : connection.active ? (
          <Tag tone="success">{t("shopify.status.connected")}</Tag>
        ) : (
          <Tag tone="warning">{t("shopify.status.paused")}</Tag>
        )}
      </div>
      <p className="text-body2 text-ink-600">{t("shopify.intro")}</p>

      <ol className="flex list-decimal flex-col gap-1 ps-5 text-body2 text-ink-700">
        <li>{t("shopify.step1")}</li>
        <li>{t("shopify.step2")}</li>
        <li>
          {t("shopify.step3")}
          <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-center">
            <code
              dir="ltr"
              className="block overflow-x-auto whitespace-nowrap rounded bg-ink-100 px-3 py-2 font-mono text-caption text-ink-900"
            >
              {url}
            </code>
            <Button variant="outlined" size="sm" onClick={() => void copy()}>
              {t("shopify.copy")}
            </Button>
          </div>
        </li>
        <li>{t("shopify.step4")}</li>
        <li>{t("shopify.step5")}</li>
      </ol>

      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          label={t("shopify.shopDomain")}
          value={shopDomain}
          onChange={(event) => setShopDomain(event.target.value)}
          placeholder="my-store.myshopify.com"
          dir="ltr"
          disabled={!canWrite}
        />
        <Input
          label={t("shopify.secret")}
          type="password"
          autoComplete="off"
          value={secret}
          onChange={(event) => setSecret(event.target.value)}
          placeholder={
            connection?.hasWebhookSecret ? t("shopify.secretKept") : ""
          }
          hint={t("shopify.secretHint")}
          dir="ltr"
          disabled={!canWrite}
        />
      </div>
      {connection !== null ? (
        <Checkbox
          label={t("shopify.active")}
          checked={active}
          onChange={setActive}
          disabled={!canWrite}
        />
      ) : null}

      <div className="mt-1 flex flex-col gap-3 border-t border-ink-200 pt-4">
        <div className="flex flex-col gap-1">
          <h3 className="text-body1 font-bold text-ink-900">
            {t("shopify.admin.title")}
          </h3>
          <p className="text-body2 text-ink-600">{t("shopify.admin.intro")}</p>
        </div>
        <Select
          label={t("shopify.admin.authType")}
          value={adminAuth.authType}
          onChange={(event) =>
            setAdminAuth((current) => ({
              ...current,
              authType: event.target.value as AdminAuthState["authType"],
            }))
          }
          disabled={!canWrite}
          options={[
            { value: "", label: t("shopify.admin.authType.notConfigured") },
            {
              value: "dev_dashboard",
              label: t("shopify.admin.authType.devDashboard"),
            },
            {
              value: "legacy_token",
              label: t("shopify.admin.authType.legacyToken"),
            },
          ]}
        />
        {adminAuth.authType === "dev_dashboard" ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              label={t("shopify.admin.clientId")}
              value={adminAuth.clientId}
              onChange={(event) =>
                setAdminAuth((current) => ({
                  ...current,
                  clientId: event.target.value,
                }))
              }
              dir="ltr"
              autoComplete="off"
              disabled={!canWrite}
            />
            <Input
              label={t("shopify.admin.clientSecret")}
              type="password"
              autoComplete="off"
              value={adminAuth.clientSecret}
              onChange={(event) =>
                setAdminAuth((current) => ({
                  ...current,
                  clientSecret: event.target.value,
                }))
              }
              placeholder={
                connection?.hasClientCredentials
                  ? t("shopify.admin.clientSecretKept")
                  : ""
              }
              dir="ltr"
              disabled={!canWrite}
            />
          </div>
        ) : null}
        {adminAuth.authType === "legacy_token" ? (
          <Input
            label={t("shopify.admin.legacyToken")}
            type="password"
            autoComplete="off"
            value={adminAuth.legacyToken}
            onChange={(event) =>
              setAdminAuth((current) => ({
                ...current,
                legacyToken: event.target.value,
              }))
            }
            placeholder={
              connection?.hasAdminToken
                ? t("shopify.admin.legacyTokenKept")
                : ""
            }
            dir="ltr"
            disabled={!canWrite}
          />
        ) : null}
        {connection !== null &&
        (connection.scopes !== null ||
          connection.lastTestAt !== null ||
          connection.lastTestError !== null) ? (
          <div className="flex flex-col gap-1 text-body2 text-ink-700">
            {connection.scopes !== null ? (
              <span dir="ltr">
                {t("shopify.admin.scopes")}: {connection.scopes}
              </span>
            ) : null}
            {connection.lastTestError !== null ? (
              <Tag tone="alert">
                {t("shopify.admin.lastTestFailed")}: {connection.lastTestError}
              </Tag>
            ) : connection.lastTestAt !== null ? (
              <span>
                {t("shopify.admin.lastTest")}:{" "}
                {formatRelative(connection.lastTestAt)}
              </span>
            ) : null}
          </div>
        ) : null}
        {canWrite && adminAuth.authType !== "" ? (
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="outlined"
              size="sm"
              loading={testConnection.isPending}
              onClick={() => testConnection.mutate()}
            >
              {t("shopify.admin.test")}
            </Button>
            <Button
              size="sm"
              loading={syncProducts.isPending}
              onClick={() => syncProducts.mutate()}
            >
              {t("shopify.sync.button")}
            </Button>
            <Button
              variant="outlined"
              size="sm"
              loading={syncStock.isPending}
              onClick={() => syncStock.mutate()}
            >
              {t("shopify.stock.button")}
            </Button>
            <Button
              variant="outlined"
              size="sm"
              loading={importOrders.isPending}
              onClick={() => importOrders.mutate()}
            >
              {t("shopify.orders.button")}
            </Button>
          </div>
        ) : null}
        {lastRun ? (
          <div className="text-caption text-ink-600">
            {t("shopify.sync.lastRun")}: {formatRelative(lastRun.finishedAt)} ·{" "}
            {lastRun.status === "success"
              ? t("shopify.sync.summary", {
                  fetched: lastRun.fetched,
                  created: lastRun.createdProducts,
                  updated: lastRun.updatedProducts,
                  pushed: lastRun.pushed,
                  archived: lastRun.archived,
                })
              : `${t("shopify.sync.failed")}: ${lastRun.error ?? ""}`}
            {lastRun.problems.length > 0
              ? ` · ${t("shopify.sync.problems", { count: lastRun.problems.length })}`
              : ""}
          </div>
        ) : null}
      </div>

      {canWrite ? (
        <div className="flex flex-wrap justify-end gap-2">
          {connection !== null ? (
            <Button variant="ghost" onClick={() => setConfirmDisconnect(true)}>
              {t("shopify.disconnect")}
            </Button>
          ) : null}
          <Button
            loading={save.isPending}
            disabled={
              shopDomain.trim() === "" ||
              (connection === null && secret.trim() === "")
            }
            onClick={() => save.mutate()}
          >
            {connection === null ? t("shopify.connect") : t("action.save")}
          </Button>
        </div>
      ) : null}

      <ConfirmDialog
        open={confirmDisconnect}
        onClose={() => setConfirmDisconnect(false)}
        onConfirm={() => disconnect.mutate()}
        title={t("shopify.disconnectTitle")}
        body={t("shopify.disconnectBody")}
        confirmLabel={t("shopify.disconnect")}
        loading={disconnect.isPending}
      />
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
        <h2 className="text-subtitle1 font-bold text-ink-900">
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
                        className="text-info hover:underline"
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
      />
      <ShopifyConnectionCard />
      <BostaCard />
      {canSeeOrders ? <ShopifyImports /> : null}
    </div>
  );
}
