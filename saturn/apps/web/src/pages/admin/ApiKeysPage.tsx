"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  createApiKey,
  listApiKeys,
  revokeApiKey,
  type ApiKey,
  type CreatedApiKey,
} from "../../lib/api/admin";
import { problemMessage } from "../../lib/api/problem-message";
import { useT } from "../../lib/i18n";
import { formatRelative } from "../../lib/format";
import { Breadcrumbs, PageHeader } from "../../components/ui/Breadcrumbs";
import { Button } from "../../components/ui/Button";
import { ErrorState } from "../../components/ui/ErrorState";
import { Checkbox } from "../../components/ui/Checkbox";
import { ConfirmDialog } from "../../components/ui/ConfirmDialog";
import { DataTable } from "../../components/ui/DataTable";
import { EmptyState } from "../../components/ui/EmptyState";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Skeleton } from "../../components/ui/Skeleton";
import { Tag } from "../../components/ui/Tag";
import { useToast } from "../../components/ui/Toast";

/** Static scope catalog (matched to the API's scope checks). */
const SCOPES = [
  "orders:read",
  "orders:write",
  "products:read",
  "products:write",
  "inventory:read",
  "inventory:write",
  "audit:read",
  "admin:write",
] as const;

type ModalStep = "form" | "reveal";

/** One-time secret reveal shown after a key is created. */
function SecretReveal({
  created,
  onDone,
}: {
  created: CreatedApiKey;
  onDone: () => void;
}) {
  const t = useT();
  const toast = useToast();

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(created.secret);
      toast.showToast("success", t("apiKeys.toast.copied"));
    } catch {
      toast.showToast("error", t("apiKeys.toast.copyFailed"));
    }
  };

  return (
    <>
      <div
        role="alert"
        className="flex items-start gap-2 rounded-sm bg-warning-light px-3 py-2.5 text-caption font-semibold text-ink-900"
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="rgb(var(--color-status-warning-icon))"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="mt-0.5 shrink-0"
          aria-hidden="true"
        >
          <path d="m21.7 18.3-8-14.3a2 2 0 0 0-3.4 0l-8 14.3A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-2.7Z" />
          <path d="M12 9v4" />
          <path d="M12 17h.01" />
        </svg>
        {t("apiKeys.reveal.warning")}
      </div>
      <div className="mt-3 flex items-stretch gap-2">
        <code
          dir="ltr"
          className="min-w-0 flex-1 overflow-x-auto rounded-sm bg-ink-100 px-3 py-2.5 font-mono text-body2 text-ink-900"
        >
          {created.secret}
        </code>
        <Button
          variant="outlined"
          size="sm"
          className="shrink-0 self-center"
          onClick={() => void copy()}
        >
          {t("apiKeys.reveal.copy")}
        </Button>
      </div>
      <div className="mt-4 flex justify-end">
        <Button onClick={onDone}>{t("apiKeys.reveal.confirm")}</Button>
      </div>
    </>
  );
}

export function ApiKeysPage() {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const keys = useQuery({ queryKey: ["api-keys"], queryFn: listApiKeys });

  const [modalOpen, setModalOpen] = useState(false);
  const [step, setStep] = useState<ModalStep>("form");
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<string[]>(["orders:read"]);
  const [created, setCreated] = useState<CreatedApiKey | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<ApiKey | null>(null);

  const createMutation = useMutation({
    mutationFn: () => createApiKey({ name: name.trim(), scopes }),
    onSuccess: (key) => {
      setCreated(key);
      setStep("reveal");
      toast.showToast("success", t("apiKeys.toast.created"));
      void queryClient.invalidateQueries({ queryKey: ["api-keys"] });
    },
    onError: (error) => {
      toast.showToast(
        "error",
        problemMessage(error, t("apiKeys.toast.createFailed")),
      );
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (id: string) => revokeApiKey(id),
    onSuccess: () => {
      toast.showToast("success", t("apiKeys.toast.revoked"));
      setRevokeTarget(null);
      void queryClient.invalidateQueries({ queryKey: ["api-keys"] });
    },
    onError: (error) => {
      toast.showToast("error", problemMessage(error, t("general.error")));
    },
  });

  const openCreate = (): void => {
    setName("");
    setScopes(["orders:read"]);
    setCreated(null);
    setStep("form");
    setModalOpen(true);
  };

  const closeModal = (): void => {
    setModalOpen(false);
    setCreated(null);
  };

  const toggleScope = (scope: string, on: boolean): void => {
    setScopes((prev) =>
      on ? [...new Set([...prev, scope])] : prev.filter((s) => s !== scope),
    );
  };

  const canCreate = name.trim().length > 0 && scopes.length > 0;
  const rows = keys.data?.keys ?? [];

  return (
    <div className="space-y-6 p-6">
      <Breadcrumbs
        items={[
          { label: t("breadcrumbs.home"), to: "/" },
          { label: t("nav.apiKeys") },
        ]}
      />

      <PageHeader
        title={t("nav.apiKeys")}
        description={t("apiKeys.description")}
      />

      <div className="mb-6">
        <Button onClick={openCreate}>{t("apiKeys.action.new")}</Button>
      </div>

      {keys.isError && keys.data === undefined ? (
<ErrorState error={keys.error} onRetry={() => void keys.refetch()} />
) : keys.isLoading ? (
        <Skeleton className="h-64" />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={
            <svg
              width="48"
              height="48"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              className="mx-auto mb-4 text-ink-300"
            >
              <path d="M12 5v14M5 12h14" />
            </svg>
          }
          title={t("apiKeys.emptyTitle")}
          description={t("apiKeys.emptyHint")}
        />
      ) : (
        <DataTable
          ariaLabel={t("nav.apiKeys")}
          state={keys}
          rows={rows}
          getRowKey={(key) => key.id}
          columns={[
            {
              key: "name",
              header: t("apiKeys.table.name"),
              render: (key) => key.name,
            },
            {
              key: "keyPrefix",
              header: t("apiKeys.table.keyPrefix"),
              render: (key) => key.keyPrefix,
            },
            {
              key: "scopes",
              header: t("apiKeys.table.scopes"),
              render: (key) => key.scopes.join(", "),
            },
            {
              key: "lastUsedAt",
              header: t("apiKeys.table.lastUsedAt"),
              render: (key) =>
                key.lastUsedAt
                  ? formatRelative(key.lastUsedAt)
                  : t("apiKeys.neverUsed"),
            },
            {
              key: "status",
              header: t("apiKeys.table.status"),
              render: (key) =>
                key.revokedAt ? (
                  <Tag tone="alert">{t("apiKeys.status.revoked")}</Tag>
                ) : (
                  <Tag tone="success">{t("apiKeys.status.active")}</Tag>
                ),
            },
            {
              key: "createdAt",
              header: t("apiKeys.table.createdAt"),
              render: (key) => formatRelative(key.createdAt),
            },
            {
              key: "actions",
              header: t("apiKeys.table.actions"),
              render: (key) =>
                key.revokedAt ? null : (
                  <Button
                    variant="outlined"
                    size="sm"
                    onClick={() => setRevokeTarget(key)}
                    aria-label={t("apiKeys.revoke")}
                  >
                    {t("apiKeys.revoke")}
                  </Button>
                ),
            },
          ]}
        />
      )}

      <div className="mt-6 text-caption text-ink-500">
        {t("apiKeys.securityNote")}
      </div>

      <Modal
        open={modalOpen}
        onClose={closeModal}
        title={t("apiKeys.modal.title")}
        footer={
          step === "form" ? (
            <Button
              onClick={() => createMutation.mutate()}
              disabled={!canCreate || createMutation.isPending}
            >
              {t("apiKeys.modal.create")}
            </Button>
          ) : null
        }
      >
        {step === "form" ? (
          <div className="space-y-4">
            <Input
              label={t("apiKeys.modal.name")}
              placeholder={t("apiKeys.modal.namePlaceholder")}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <fieldset className="space-y-2">
              <legend className="text-caption font-semibold">
                {t("apiKeys.modal.scopes")}
              </legend>
              <p className="text-caption text-ink-500">
                {t("apiKeys.modal.scopesHint")}
              </p>
              {SCOPES.map((scope) => (
                <Checkbox
                  key={scope}
                  label={t(`apiKeys.scope.${scope}`)}
                  checked={scopes.includes(scope)}
                  onChange={(on) => toggleScope(scope, on)}
                />
              ))}
            </fieldset>
          </div>
        ) : created ? (
          <SecretReveal created={created} onDone={closeModal} />
        ) : null}
      </Modal>

      <ConfirmDialog
        open={revokeTarget !== null}
        onClose={() => setRevokeTarget(null)}
        onConfirm={() => {
          if (revokeTarget) revokeMutation.mutate(revokeTarget.id);
        }}
        title={t("apiKeys.revokeConfirmTitle")}
        body={t("apiKeys.revokeConfirmBody", { name: revokeTarget?.name ?? "" })}
        confirmLabel={t("apiKeys.revokeAction")}
        loading={revokeMutation.isPending}
      />
    </div>
  );
}
