import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  Button,
  Card,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Input,
  Modal,
  PageHeader,
  Skeleton,
  Table,
  Tag,
  TD,
  TH,
  THead,
  TR,
  useToast,
} from "../../components/ui";
import {
  addStoreMember,
  deleteStore,
  disconnectStore,
  checkWebhooks,
  getInstantUpdates,
  getStore,
  setInstantUpdates,
  removeStoreMember,
  renameStore,
  setStoreMemberPassword,
  updateStoreLink,
  updateStoreMember,
  type StoreDetail,
} from "../../lib/api/platform";
import { problemMessage } from "../../lib/api/problem-message";
import type { MemberRole, TeamMember } from "../../lib/api/users";
import { formatDate, formatRelative } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { useRoleName } from "../../lib/role-name";
import { EditMemberModal } from "../users/EditMemberModal";
import { MIN_PASSWORD_LENGTH, validateInvite } from "../users/member-form";
import { STORES_QUERY_KEY } from "./PlatformPage";

const ROLES: MemberRole[] = [
  "owner",
  "manager",
  "warehouse_supervisor",
  "sales_agent",
  "warehouse",
  "finance",
  "support",
  "viewer",
  "production_manager",
  "production_supervisor",
  "production_operator",
];

const storeKey = (id: string) => ["platform-store", id] as const;

/** One business as the super admin sees it: its Shopify link and its accounts. */
export function PlatformStorePage() {
  const t = useT();
  const { storeId = "" } = useParams();
  const query = useQuery({ queryKey: storeKey(storeId), queryFn: () => getStore(storeId) });

  if (query.isLoading) return <Skeleton className="h-64 w-full" />;
  if (query.isError || !query.data) {
    return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  }
  const store = query.data.store;

  return (
    <div className="mx-auto flex w-full max-w-content flex-col gap-4">
      <Link to="/platform" className="text-body2 font-semibold text-primary hover:underline">
        {t("platform.store.back")}
      </Link>
      <PageHeader
        title={store.name}
        description={`${store.slug} · ${formatDate(store.createdAt)}`}
        actions={<RenameStoreButton store={store} />}
      />
      <StoreLinkCard store={store} />
      {store.connection?.active ? <InstantUpdatesCard storeId={store.id} /> : null}
      {store.connection?.active ? <WebhooksCard storeId={store.id} /> : null}
      <AccountsCard store={store} />
      <DangerZoneCard store={store} />
    </div>
  );
}

function RenameStoreButton({ store }: { store: StoreDetail }) {
  const t = useT();
  const toast = useToast();
  const refresh = useRefreshStore(store.id);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(store.name);
  useEffect(() => setName(store.name), [store.name]);
  const mutation = useMutation({
    mutationFn: () => renameStore(store.id, name.trim()),
    onSuccess: async () => {
      toast.showToast("success", t("platform.store.renamed"));
      setOpen(false);
      await refresh();
    },
    onError: (error) => toast.showToast("error", problemMessage(error, t("platform.store.saveFailed"))),
  });
  const invalid = name.trim() === "" || name.trim().length > 120;
  return (
    <>
      <Button variant="outlined" onClick={() => setOpen(true)}>
        {t("platform.store.rename")}
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={t("platform.store.rename")}
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              {t("action.cancel")}
            </Button>
            <Button loading={mutation.isPending} disabled={invalid} onClick={() => mutation.mutate()}>
              {t("action.save")}
            </Button>
          </>
        }
      >
        <Input
          label={t("platform.form.business")}
          value={name}
          onChange={(e) => setName(e.target.value)}
          error={invalid ? t("platform.form.required") : null}
        />
      </Modal>
    </>
  );
}

/** Deleting a business: everything goes, so the name must be typed to confirm. */
function DangerZoneCard({ store }: { store: StoreDetail }) {
  const t = useT();
  const toast = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const mutation = useMutation({
    mutationFn: () => deleteStore(store.id, typed),
    onSuccess: async () => {
      toast.showToast("success", t("platform.store.deleted", { name: store.name }));
      queryClient.removeQueries({ queryKey: storeKey(store.id) });
      await queryClient.invalidateQueries({ queryKey: STORES_QUERY_KEY });
      navigate("/platform");
    },
    onError: (error) => toast.showToast("error", problemMessage(error, t("platform.store.deleteFailed"))),
  });
  const matches = typed.trim() === store.name.trim();
  return (
    <Card className="flex flex-col gap-3 border border-alert/40 p-4">
      <h2 className="text-subtitle1 font-semibold text-alert">{t("platform.store.dangerZone")}</h2>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-body2 text-ink-700">{t("platform.store.deleteHint")}</p>
        <Button
          variant="danger-outlined"
          onClick={() => {
            setTyped("");
            setOpen(true);
          }}
        >
          {t("platform.store.delete")}
        </Button>
      </div>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={t("platform.store.deleteTitle", { name: store.name })}
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              {t("action.cancel")}
            </Button>
            <Button
              loading={mutation.isPending}
              disabled={!matches}
              variant="danger"
              onClick={() => mutation.mutate()}
            >
              {t("platform.store.deleteConfirm")}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <p className="text-body2 text-ink-700">{t("platform.store.deleteBody")}</p>
          <ul className="list-disc ps-5 text-body2 text-ink-700">
            <li>{t("platform.store.deleteItemData")}</li>
            <li>{t("platform.store.deleteItemAccounts", { count: store.members.length })}</li>
            {store.connection ? (
              <li>{t("platform.store.deleteItemShopify", { shop: store.connection.shopDomain })}</li>
            ) : null}
          </ul>
          <Input
            label={t("platform.store.deleteType", { name: store.name })}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            autoComplete="off"
          />
        </div>
      </Modal>
    </Card>
  );
}

function useRefreshStore(storeId: string) {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: storeKey(storeId) }),
      queryClient.invalidateQueries({ queryKey: STORES_QUERY_KEY }),
    ]);
}

function StoreLinkCard({ store }: { store: StoreDetail }) {
  const t = useT();
  const toast = useToast();
  const refresh = useRefreshStore(store.id);
  const connection = store.connection;
  const [values, setValues] = useState({
    shopDomain: "",
    clientId: "",
    clientSecret: "",
    active: true,
  });
  useEffect(() => {
    setValues({
      shopDomain: connection?.shopDomain ?? "",
      clientId: connection?.clientId ?? "",
      clientSecret: "",
      // After an uninstall, saving the link again is the reinstall: active.
      active: connection ? connection.active || !!connection.uninstalledAt : true,
    });
  }, [connection]);

  const save = useMutation({
    mutationFn: () =>
      updateStoreLink(store.id, {
        shopDomain: values.shopDomain.trim(),
        clientId: values.clientId.trim(),
        clientSecret: values.clientSecret.trim(),
        active: values.active,
      }),
    onSuccess: async ({ store: saved }) => {
      toast.showToast("success", t("platform.store.linkSaved"));
      setWebhook(saved.webhook ?? null);
      await refresh();
    },
    onError: (error) => toast.showToast("error", problemMessage(error, t("platform.store.linkFailed"))),
  });

  // The result of the last save: was the order webhook registered in Shopify?
  const [webhook, setWebhook] = useState<StoreDetail["webhook"] | null>(null);
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);
  const disconnect = useMutation({
    mutationFn: () => disconnectStore(store.id),
    onSuccess: async () => {
      setConfirmingDisconnect(false);
      toast.showToast("success", t("platform.store.disconnected"));
      await refresh();
    },
    onError: (error) => {
      setConfirmingDisconnect(false);
      toast.showToast("error", problemMessage(error, t("platform.store.disconnectFailed")));
    },
  });

  const missingClient = values.clientId.trim() === "" || (!connection?.hasClientCredentials && values.clientSecret.trim() === "");

  return (
    <Card className="flex flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-subtitle1 font-semibold text-ink-900">{t("platform.store.link")}</h2>
        {connection === null ? (
          <Tag tone="neutral">{t("platform.status.notLinked")}</Tag>
        ) : connection.uninstalledAt ? (
          <Tag tone="alert">{t("platform.status.uninstalled")}</Tag>
        ) : connection.lastTestError !== null ? (
          <Tag tone="alert">{t("platform.status.testFailed")}</Tag>
        ) : connection.active ? (
          <Tag tone="success">{t("platform.status.linked")}</Tag>
        ) : (
          <Tag tone="warning">{t("platform.status.paused")}</Tag>
        )}
      </div>

      {connection?.uninstalledAt ? (
        <p className="text-body2 text-alert">
          {t("platform.store.uninstalledNote", { when: formatRelative(connection.uninstalledAt) })}
        </p>
      ) : null}
      <p className="text-body2 text-ink-700">{t("platform.store.webhookAuto")}</p>
      {webhook ? (
        webhook.registered ? (
          <p className="text-body2 text-success">{t("platform.store.webhookRegistered")}</p>
        ) : (
          <p className="text-body2 text-warning-dark">
            {t("platform.store.webhookNotRegistered", { error: webhook.error ?? "" })}
          </p>
        )
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          label={t("platform.form.shopDomain")}
          value={values.shopDomain}
          onChange={(e) => setValues((v) => ({ ...v, shopDomain: e.target.value }))}
          placeholder="my-store.myshopify.com"
          dir="ltr"
        />
        <Input
          label={t("platform.form.clientId")}
          value={values.clientId}
          onChange={(e) => setValues((v) => ({ ...v, clientId: e.target.value }))}
          dir="ltr"
          autoComplete="off"
        />
        <Input
          label={t("platform.form.clientSecret")}
          type="password"
          autoComplete="off"
          value={values.clientSecret}
          onChange={(e) => setValues((v) => ({ ...v, clientSecret: e.target.value }))}
          placeholder={connection?.hasClientCredentials ? t("platform.form.keepSecret") : ""}
          dir="ltr"
        />
      </div>
      {connection !== null ? (
        <Checkbox
          label={t("platform.form.active")}
          checked={values.active}
          onChange={(active) => setValues((v) => ({ ...v, active }))}
        />
      ) : null}
      {connection?.lastTestError ? (
        <Tag tone="alert">{connection.lastTestError}</Tag>
      ) : connection?.lastTestAt ? (
        <span className="text-body2 text-ink-600">
          {t("platform.store.lastTest")}: {formatRelative(connection.lastTestAt)}
        </span>
      ) : null}
      <p className="text-caption text-ink-600">{t("platform.form.verifyNote")}</p>
      <div className="flex flex-wrap justify-end gap-2">
        {connection !== null ? (
          <Button
            variant="danger-outlined"
            onClick={() => setConfirmingDisconnect(true)}
          >
            {t("platform.store.disconnect")}
          </Button>
        ) : null}
        <Button
          loading={save.isPending}
          disabled={values.shopDomain.trim() === "" || missingClient}
          onClick={() => save.mutate()}
        >
          {t("platform.store.saveLink")}
        </Button>
      </div>
      <ConfirmDialog
        open={confirmingDisconnect}
        onClose={() => setConfirmingDisconnect(false)}
        onConfirm={() => disconnect.mutate()}
        title={t("platform.store.disconnectTitle", { shop: connection?.shopDomain ?? "" })}
        body={t("platform.store.disconnectBody")}
        confirmLabel={t("platform.store.disconnect")}
        loading={disconnect.isPending}
      />
    </Card>
  );
}

/**
 * Optional: Shopify sends product, stock, order and customer changes to
 * SATURN as they happen, each starting a sync within seconds. The hourly
 * and after-change sync stays the main path either way.
 */
function InstantUpdatesCard({ storeId }: { storeId: string }) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const key = ["platform-instant-updates", storeId];
  const query = useQuery({ queryKey: key, queryFn: () => getInstantUpdates(storeId) });
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => setInstantUpdates(storeId, enabled),
    onSuccess: (r) => {
      queryClient.setQueryData(key, r);
      if (r.instantUpdates.errors.length > 0) {
        toast.showToast("error", `${t("platform.instant.partial")}: ${r.instantUpdates.errors[0] ?? ""}`);
      } else {
        toast.showToast("success", r.instantUpdates.enabled ? t("platform.instant.turnedOn") : t("platform.instant.turnedOff"));
      }
    },
    onError: (error) => toast.showToast("error", problemMessage(error, t("platform.instant.failed"))),
  });
  const state = query.data?.instantUpdates;

  return (
    <Card className="flex flex-col gap-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-subtitle1 font-semibold text-ink-900">{t("platform.instant.title")}</h2>
        {state ? (
          <Tag tone={state.enabled ? "success" : "neutral"}>
            {state.enabled ? t("platform.instant.on") : t("platform.instant.off")}
          </Tag>
        ) : null}
      </div>
      <p className="text-body2 text-ink-600">{t("platform.instant.body")}</p>
      {state && state.topics.length > 0 ? (
        <ul dir="ltr" className="flex flex-wrap gap-1">
          {state.topics.map((topic) => (
            <li key={topic} className="rounded-sm bg-ink-100 px-1.5 py-0.5 font-mono text-caption text-ink-700">
              {topic}
            </li>
          ))}
        </ul>
      ) : null}
      {state && state.errors.length > 0 ? <Tag tone="alert">{state.errors[0]}</Tag> : null}
      <div className="flex justify-end">
        <Button
          size="sm"
          variant={state?.enabled ? "outlined" : "primary"}
          loading={toggle.isPending || query.isLoading}
          onClick={() => toggle.mutate(!state?.enabled)}
        >
          {state?.enabled ? t("platform.instant.turnOff") : t("platform.instant.turnOn")}
        </Button>
      </div>
    </Card>
  );
}

/** Shopify drops a webhook after failed deliveries and tells nobody: look, and put lost ones back. */
function WebhooksCard({ storeId }: { storeId: string }) {
  const t = useT();
  const toast = useToast();
  const check = useMutation({
    mutationFn: (repair: boolean) => checkWebhooks(storeId, repair),
    onError: (error) => toast.showToast("error", problemMessage(error, t("platform.hooks.failed"))),
  });
  const r = check.data?.webhooks;
  return (
    <Card className="flex flex-col gap-3 p-4">
      <h2 className="text-subtitle1 font-semibold text-ink-900">{t("platform.hooks.title")}</h2>
      <p className="text-body2 text-ink-600">{t("platform.hooks.body")}</p>
      {r ? (
        <div role="status" className="flex flex-wrap items-center gap-2">
          <Tag tone={r.state === "whole" ? "success" : "warning"}>{t(`platform.hooks.${r.state}`)}</Tag>
          {r.missing.length > 0 ? <span dir="ltr" className="font-mono text-caption text-ink-700">{r.missing.join(", ")}</span> : null}
        </div>
      ) : null}
      {r && r.refused.length > 0 ? <p role="alert" className="text-body2 text-danger">{t("platform.hooks.refused")} <bdi dir="ltr">{r.refused.join(" · ")}</bdi></p> : null}
      <div className="flex flex-wrap justify-end gap-2">
        {r && (r.state === "missing" || r.state === "unknown") ? <Button size="sm" loading={check.isPending} onClick={() => check.mutate(true)}>{t("platform.hooks.repair")}</Button> : null}
        <Button size="sm" variant="outlined" loading={check.isPending} onClick={() => check.mutate(false)}>{t("platform.hooks.check")}</Button>
      </div>
    </Card>
  );
}

function AccountsCard({ store }: { store: StoreDetail }) {
  const roleName = useRoleName();
  const t = useT();
  const toast = useToast();
  const refresh = useRefreshStore(store.id);
  const [adding, setAdding] = useState(false);
  const [toggling, setToggling] = useState<TeamMember | null>(null);
  const [resetting, setResetting] = useState<TeamMember | null>(null);
  const [editing, setEditing] = useState<TeamMember | null>(null);
  const [removing, setRemoving] = useState<TeamMember | null>(null);
  const details = useMutation({
    mutationFn: ({ id, change }: { id: string; change: { fullName: string | null; email: string } }) =>
      updateStoreMember(store.id, id, change),
    onSuccess: async () => {
      toast.showToast("success", t("platform.store.saved"));
      await refresh();
    },
  });
  const remove = useMutation({
    mutationFn: (member: TeamMember) => removeStoreMember(store.id, member.id),
    onSuccess: async () => {
      setRemoving(null);
      toast.showToast("success", t("platform.store.accountRemoved"));
      await refresh();
    },
    onError: (error) => {
      setRemoving(null);
      toast.showToast("error", problemMessage(error, t("platform.store.saveFailed")));
    },
  });

  const update = useMutation({
    mutationFn: (change: { member: TeamMember; role?: MemberRole; active?: boolean }) =>
      updateStoreMember(store.id, change.member.id, {
        ...(change.role !== undefined ? { role: change.role } : {}),
        ...(change.active !== undefined ? { active: change.active } : {}),
      }),
    onSuccess: async () => {
      setToggling(null);
      toast.showToast("success", t("platform.store.saved"));
      await refresh();
    },
    onError: (error) => {
      setToggling(null);
      toast.showToast("error", problemMessage(error, t("platform.store.saveFailed")));
    },
  });

  return (
    <Card className="flex flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-subtitle1 font-semibold text-ink-900">{t("platform.store.accounts")}</h2>
        <Button size="sm" onClick={() => setAdding(true)}>
          {t("platform.store.addAccount")}
        </Button>
      </div>
      {store.members.length === 0 ? (
        <EmptyState title={t("users.empty")} />
      ) : (
        <Table ariaLabel={t("platform.store.accounts")} zebra>
          <THead>
            <tr>
              <TH>{t("users.col.name")}</TH>
              <TH>{t("users.col.email")}</TH>
              <TH>{t("platform.store.role")}</TH>
              <TH>{t("users.col.status")}</TH>
              <TH>
                <span className="sr-only">{t("users.col.actions")}</span>
              </TH>
            </tr>
          </THead>
          <tbody>
            {store.members.map((member) => (
              <TR key={member.id}>
                <TD>{member.fullName ?? "—"}</TD>
                <TD dir="ltr" className="font-mono">
                  {member.email}
                </TD>
                <TD>
                  <select
                    aria-label={t("platform.store.role")}
                    value={member.role}
                    onChange={(event) =>
                      update.mutate({ member, role: event.target.value as MemberRole })
                    }
                    className="h-9 rounded-sm border border-ink-300 bg-surface px-2 text-body2"
                  >
                    {/* A role only the business's owner gives; shown, not offered. */}
                    {(ROLES as string[]).includes(member.role) ? null : (
                      <option value={member.role} disabled>{roleName({ role: member.role, nameAr: member.roleNameAr, nameEn: member.roleNameEn })}</option>
                    )}
                    {ROLES.map((role) => (
                      <option key={role} value={role}>
                        {t(`role.${role}`)}
                      </option>
                    ))}
                  </select>
                </TD>
                <TD>
                  <Tag tone={member.active ? "success" : "neutral"}>
                    {member.active ? t("platform.store.active") : t("platform.store.inactive")}
                  </Tag>
                </TD>
                <TD>
                  <div className="flex flex-wrap gap-1">
                    <Button variant="text" size="sm" onClick={() => setEditing(member)}>
                      {t("platform.store.edit")}
                    </Button>
                    <Button variant="text" size="sm" onClick={() => setResetting(member)}>
                      {t("platform.store.setPassword")}
                    </Button>
                    <Button variant="text" size="sm" onClick={() => setToggling(member)}>
                      {member.active ? t("platform.store.deactivate") : t("platform.store.activate")}
                    </Button>
                    <Button
                      variant="danger-text"
                      size="sm"
                      onClick={() => setRemoving(member)}
                    >
                      {t("platform.store.remove")}
                    </Button>
                  </div>
                </TD>
              </TR>
            ))}
          </tbody>
        </Table>
      )}

      {adding ? <AddAccountModal storeId={store.id} open onClose={() => setAdding(false)} /> : null}
      {resetting ? (
        <PasswordModal storeId={store.id} member={resetting} onClose={() => setResetting(null)} />
      ) : null}
      <EditMemberModal
        member={editing}
        onClose={() => setEditing(null)}
        saving={details.isPending}
        onSave={(change) => details.mutateAsync({ id: editing!.id, change })}
      />
      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        onConfirm={() => removing && remove.mutate(removing)}
        title={t("platform.store.removeTitle")}
        body={t("platform.store.removeBody", { email: removing?.email ?? "" })}
        confirmLabel={t("platform.store.remove")}
        loading={remove.isPending}
      />
      <ConfirmDialog
        open={toggling !== null}
        onClose={() => setToggling(null)}
        onConfirm={() => toggling && update.mutate({ member: toggling, active: !toggling.active })}
        title={toggling?.active ? t("platform.store.deactivate") : t("platform.store.activate")}
        body={toggling?.email ?? ""}
        confirmLabel={toggling?.active ? t("platform.store.deactivate") : t("platform.store.activate")}
        loading={update.isPending}
      />
    </Card>
  );
}

function AddAccountModal({
  storeId,
  open,
  onClose,
}: {
  storeId: string;
  open: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const toast = useToast();
  const refresh = useRefreshStore(storeId);
  const empty = { email: "", fullName: "", role: "", password: "" };
  const [values, setValues] = useState(empty);
  const [touched, setTouched] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const errors = validateInvite(values);

  const mutation = useMutation({
    mutationFn: () =>
      addStoreMember(storeId, {
        email: values.email.trim(),
        fullName: values.fullName.trim() || undefined,
        role: values.role as MemberRole,
        password: values.password,
      }),
    onSuccess: async () => {
      toast.showToast("success", t("platform.store.accountAdded"));
      await refresh();
      setValues(empty);
      setTouched(false);
      setServerError(null);
      onClose();
    },
    onError: (error) => setServerError(problemMessage(error, t("platform.store.accountFailed"))),
  });

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t("platform.store.addAccount")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("action.cancel")}
          </Button>
          <Button
            loading={mutation.isPending}
            onClick={() => {
              setTouched(true);
              if (Object.keys(errors).length === 0) mutation.mutate();
            }}
          >
            {t("platform.store.addAccount")}
          </Button>
        </>
      }
    >
      <form className="flex flex-col gap-3" onSubmit={(event) => event.preventDefault()}>
        <Input
          label={t("platform.form.email")}
          value={values.email}
          onChange={(e) => setValues((v) => ({ ...v, email: e.target.value }))}
          error={
            touched && errors.email
              ? t(errors.email === "invalid" ? "platform.form.emailInvalid" : "platform.form.required")
              : null
          }
          dir="ltr"
          inputMode="email"
          autoComplete="off"
        />
        <Input
          label={t("users.col.name")}
          value={values.fullName}
          onChange={(e) => setValues((v) => ({ ...v, fullName: e.target.value }))}
        />
        <label className="flex flex-col gap-1 text-body2 text-ink-800">
          {t("platform.store.role")}
          <select
            value={values.role}
            onChange={(e) => setValues((v) => ({ ...v, role: e.target.value }))}
            aria-invalid={touched && errors.role ? true : undefined}
            className="h-11 rounded-sm border border-ink-300 bg-surface px-3 text-body1"
          >
            <option value="" disabled>
              {t("platform.store.chooseRole")}
            </option>
            {ROLES.map((role) => (
              <option key={role} value={role}>
                {t(`role.${role}`)}
              </option>
            ))}
          </select>
          {touched && errors.role ? (
            <span role="alert" className="text-caption text-alert">
              {t("platform.form.required")}
            </span>
          ) : null}
        </label>
        <Input
          label={t("platform.form.password")}
          type="password"
          value={values.password}
          onChange={(e) => setValues((v) => ({ ...v, password: e.target.value }))}
          error={touched && errors.password ? t("platform.form.passwordShort") : null}
          hint={t("platform.form.passwordHint", { min: MIN_PASSWORD_LENGTH })}
          dir="ltr"
          autoComplete="new-password"
        />
        {serverError ? (
          <p role="alert" className="text-body2 text-alert">
            {serverError}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}

function PasswordModal({
  storeId,
  member,
  onClose,
}: {
  storeId: string;
  member: TeamMember;
  onClose: () => void;
}) {
  const t = useT();
  const toast = useToast();
  const [password, setPassword] = useState("");
  const [touched, setTouched] = useState(false);
  const tooShort = password.length < MIN_PASSWORD_LENGTH;
  const mutation = useMutation({
    mutationFn: () => setStoreMemberPassword(storeId, member.id, password),
    onSuccess: () => {
      toast.showToast("success", t("platform.store.passwordSaved"));
      onClose();
    },
    onError: (error) => toast.showToast("error", problemMessage(error, t("platform.store.saveFailed"))),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={t("platform.store.passwordFor", { email: member.email })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("action.cancel")}
          </Button>
          <Button
            loading={mutation.isPending}
            onClick={() => {
              setTouched(true);
              if (!tooShort) mutation.mutate();
            }}
          >
            {t("action.save")}
          </Button>
        </>
      }
    >
      <Input
        label={t("platform.form.password")}
        type="password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        error={touched && tooShort ? t("platform.form.passwordShort") : null}
        hint={t("platform.form.passwordHint", { min: MIN_PASSWORD_LENGTH })}
        dir="ltr"
        autoComplete="new-password"
      />
    </Modal>
  );
}
