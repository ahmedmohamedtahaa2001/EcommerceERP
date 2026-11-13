import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  disconnectBosta,
  getBostaConnection,
  saveBostaConnection,
  syncBosta,
} from "../../lib/api/bosta";
import { problemMessage } from "../../lib/api/problem-message";
import { useSession } from "../../lib/auth/store";
import { formatRelative } from "../../lib/format";
import { useT } from "../../lib/i18n";
import {
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  ErrorState,
  Input,
  Skeleton,
  Tag,
  useToast,
} from "../../components/ui";

function useCan(permission: string): boolean {
  const { session } = useSession();
  return session?.user.permissions?.includes(permission) ?? false;
}

function CopyField({ label, value }: { label: string; value: string }) {
  const t = useT();
  const toast = useToast();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.showToast("success", t("bosta.copied"));
    } catch {
      toast.showToast("error", t("shopify.copyFailed"));
    }
  };
  return (
    <div className="flex flex-col gap-1">
      <span className="text-caption font-semibold text-ink-700">{label}</span>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <code
          dir="ltr"
          className="block overflow-x-auto whitespace-nowrap rounded bg-ink-100 px-3 py-2 font-mono text-caption text-ink-900"
        >
          {value}
        </code>
        <Button variant="outlined" size="sm" onClick={() => void copy()}>
          {t("shopify.copy")}
        </Button>
      </div>
    </div>
  );
}

/** Links the business's Bosta account so deliveries update their orders. */
export function BostaCard() {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const canWrite = useCan("settings:write");
  const canSync = useCan("orders:write");
  const query = useQuery({
    queryKey: ["bosta-connection"],
    queryFn: getBostaConnection,
  });
  const [apiKey, setApiKey] = useState("");
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const connection = query.data?.connection ?? null;
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: ["bosta-connection"] });

  const save = useMutation({
    mutationFn: (active?: boolean) =>
      saveBostaConnection({
        ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
        ...(active === undefined ? {} : { active }),
      }),
    onSuccess: async () => {
      setApiKey("");
      toast.showToast("success", t("bosta.saved"));
      await refresh();
    },
    onError: (error) =>
      toast.showToast("error", problemMessage(error, t("bosta.saveFailed"))),
  });
  const sync = useMutation({
    mutationFn: syncBosta,
    onSuccess: async (summary) => {
      toast.showToast("success", t("bosta.syncDone", { ...summary }));
      await refresh();
      await queryClient.invalidateQueries({ queryKey: ["orders"] });
    },
    onError: async (error) => {
      toast.showToast("error", problemMessage(error, t("bosta.syncFailed")));
      await refresh();
    },
  });
  const disconnect = useMutation({
    mutationFn: disconnectBosta,
    onSuccess: async () => {
      setConfirmDisconnect(false);
      toast.showToast("success", t("bosta.disconnected"));
      await refresh();
    },
    onError: (error) => {
      setConfirmDisconnect(false);
      toast.showToast("error", problemMessage(error, t("state.error")));
    },
  });

  if (query.isLoading) return <Skeleton className="h-64 w-full" />;
  if (query.isError)
    return <ErrorState error={query.error} onRetry={query.refetch} />;

  const webhookUrl = `${window.location.origin}${query.data?.webhookPath ?? ""}`;

  return (
    <Card className="flex flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-subtitle1 font-bold text-ink-900">Bosta</h2>
        {connection === null ? (
          <Tag tone="neutral">{t("shopify.status.notConnected")}</Tag>
        ) : connection.active ? (
          <Tag tone="success">{t("shopify.status.connected")}</Tag>
        ) : (
          <Tag tone="warning">{t("shopify.status.paused")}</Tag>
        )}
      </div>
      <p className="text-body2 text-ink-600">{t("bosta.intro")}</p>

      {canWrite ? (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <Input
            label={t("bosta.apiKey")}
            type="password"
            autoComplete="off"
            dir="ltr"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            placeholder={connection?.hasApiKey ? t("shopify.secretKept") : ""}
            hint={t("bosta.apiKeyHint")}
          />
          <Button
            loading={save.isPending}
            disabled={apiKey.trim() === ""}
            onClick={() => save.mutate(undefined)}
          >
            {connection === null ? t("bosta.connect") : t("bosta.replaceKey")}
          </Button>
        </div>
      ) : null}

      {connection !== null ? (
        <>
          <div className="flex flex-col gap-1 rounded-lg bg-ink-100/60 p-3 text-body2">
            <span>
              {connection.lastSyncedAt
                ? t("bosta.lastSync", {
                    when: formatRelative(connection.lastSyncedAt),
                  })
                : t("bosta.neverSynced")}
            </span>
            {connection.lastSyncError ? (
              <span className="font-semibold text-alert">
                {t("bosta.lastSyncFailed")}:{" "}
                <span dir="ltr">{connection.lastSyncError}</span>
              </span>
            ) : null}
            <span className="text-caption text-ink-600">
              {t("bosta.autoSync")}
            </span>
          </div>

          {connection.webhookSecret !== null ? (
            <div className="flex flex-col gap-3">
              <p className="text-body2 font-semibold text-ink-800">
                {t("bosta.webhookTitle")}
              </p>
              <ol className="flex list-decimal flex-col gap-1 ps-5 text-body2 text-ink-700">
                <li>{t("bosta.webhookStep1")}</li>
                <li>{t("bosta.webhookStep2")}</li>
                <li>{t("bosta.webhookStep3")}</li>
              </ol>
              <CopyField label={t("bosta.webhookUrl")} value={webhookUrl} />
              <CopyField
                label={t("bosta.webhookKeyName")}
                value="Authorization"
              />
              <CopyField
                label={t("bosta.webhookKeyValue")}
                value={connection.webhookSecret}
              />
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2">
            {canWrite ? (
              <Checkbox
                label={t("bosta.active")}
                checked={connection.active}
                onChange={(active) => save.mutate(active)}
              />
            ) : (
              <span />
            )}
            <div className="flex flex-wrap gap-2">
              {canWrite ? (
                <Button
                  variant="ghost"
                  onClick={() => setConfirmDisconnect(true)}
                >
                  {t("shopify.disconnect")}
                </Button>
              ) : null}
              {canSync ? (
                <Button
                  variant="outlined"
                  loading={sync.isPending}
                  disabled={!connection.active}
                  onClick={() => sync.mutate()}
                >
                  {t("bosta.syncNow")}
                </Button>
              ) : null}
            </div>
          </div>
        </>
      ) : null}

      <ConfirmDialog
        open={confirmDisconnect}
        onClose={() => setConfirmDisconnect(false)}
        onConfirm={() => disconnect.mutate()}
        title={t("bosta.disconnectTitle")}
        body={t("bosta.disconnectBody")}
        confirmLabel={t("shopify.disconnect")}
        loading={disconnect.isPending}
      />
    </Card>
  );
}
