import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  disconnectShopify,
  getShopifyConnection,
  listShopifyImports,
  retryShopifyImport,
  saveShopifyConnection,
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

  const connection = query.data?.connection ?? null;
  useEffect(() => {
    if (connection) {
      setShopDomain(connection.shopDomain);
      setActive(connection.active);
    }
  }, [connection]);

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ["shopify-connection"] });
  const save = useMutation({
    mutationFn: () =>
      saveShopifyConnection({
        shopDomain,
        active,
        ...(secret.trim() ? { webhookSecret: secret.trim() } : {}),
      }),
    onSuccess: async () => {
      setSecret("");
      toast.showToast("success", t("shopify.saved"));
      await refresh();
    },
    onError: (error) =>
      toast.showToast("error", problemMessage(error, t("shopify.saveFailed"))),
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
