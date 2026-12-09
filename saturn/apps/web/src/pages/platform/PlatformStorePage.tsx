import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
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
  disconnectStore,
  getStore,
  setStoreMemberPassword,
  updateStoreLink,
  updateStoreMember,
  type StoreDetail,
} from "../../lib/api/platform";
import { problemMessage } from "../../lib/api/problem-message";
import type { MemberRole, TeamMember } from "../../lib/api/users";
import { formatDate, formatRelative } from "../../lib/format";
import { useT } from "../../lib/i18n";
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
      <PageHeader title={store.name} description={`${store.slug} · ${formatDate(store.createdAt)}`} />
      <StoreLinkCard store={store} />
      <AccountsCard store={store} />
    </div>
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
    webhookSecret: "",
    clientId: "",
    clientSecret: "",
    active: true,
  });
  useEffect(() => {
    setValues({
      shopDomain: connection?.shopDomain ?? "",
      webhookSecret: "",
      clientId: connection?.clientId ?? "",
      clientSecret: "",
      active: connection?.active ?? true,
    });
  }, [connection]);

  const save = useMutation({
    mutationFn: () =>
      updateStoreLink(store.id, {
        shopDomain: values.shopDomain.trim(),
        webhookSecret: values.webhookSecret.trim(),
        clientId: values.clientId.trim(),
        clientSecret: values.clientSecret.trim(),
        active: values.active,
      }),
    onSuccess: async () => {
      toast.showToast("success", t("platform.store.linkSaved"));
      await refresh();
    },
    onError: (error) => toast.showToast("error", problemMessage(error, t("platform.store.linkFailed"))),
  });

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

  const url = `${window.location.origin}${store.webhookPath}`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.showToast("success", t("platform.store.copied"));
    } catch {
      toast.showToast("error", t("platform.store.copyFailed"));
    }
  };
  const missingSecret = connection === null && values.webhookSecret.trim() === "";
  const missingClient = values.clientId.trim() === "" || (!connection?.hasClientCredentials && values.clientSecret.trim() === "");

  return (
    <Card className="flex flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-subtitle1 font-bold text-ink-900">{t("platform.store.link")}</h2>
        {connection === null ? (
          <Tag tone="neutral">{t("platform.status.notLinked")}</Tag>
        ) : connection.lastTestError !== null ? (
          <Tag tone="alert">{t("platform.status.testFailed")}</Tag>
        ) : connection.active ? (
          <Tag tone="success">{t("platform.status.linked")}</Tag>
        ) : (
          <Tag tone="warning">{t("platform.status.paused")}</Tag>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-body2 text-ink-700">{t("platform.store.webhookUrl")}</span>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <code
            dir="ltr"
            className="block overflow-x-auto whitespace-nowrap rounded bg-ink-100 px-3 py-2 font-mono text-caption text-ink-900"
          >
            {url}
          </code>
          <Button variant="outlined" size="sm" onClick={() => void copy()}>
            {t("platform.store.copy")}
          </Button>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          label={t("platform.form.shopDomain")}
          value={values.shopDomain}
          onChange={(e) => setValues((v) => ({ ...v, shopDomain: e.target.value }))}
          placeholder="my-store.myshopify.com"
          dir="ltr"
        />
        <Input
          label={t("platform.form.webhookSecret")}
          type="password"
          autoComplete="off"
          value={values.webhookSecret}
          onChange={(e) => setValues((v) => ({ ...v, webhookSecret: e.target.value }))}
          placeholder={connection?.hasWebhookSecret ? t("platform.form.keepSecret") : ""}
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
            variant="outlined"
            className="border-alert text-alert"
            onClick={() => setConfirmingDisconnect(true)}
          >
            {t("platform.store.disconnect")}
          </Button>
        ) : null}
        <Button
          loading={save.isPending}
          disabled={values.shopDomain.trim() === "" || missingSecret || missingClient}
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

function AccountsCard({ store }: { store: StoreDetail }) {
  const t = useT();
  const toast = useToast();
  const refresh = useRefreshStore(store.id);
  const [adding, setAdding] = useState(false);
  const [toggling, setToggling] = useState<TeamMember | null>(null);
  const [resetting, setResetting] = useState<TeamMember | null>(null);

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
        <h2 className="text-subtitle1 font-bold text-ink-900">{t("platform.store.accounts")}</h2>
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
                    <Button variant="text" size="sm" onClick={() => setResetting(member)}>
                      {t("platform.store.setPassword")}
                    </Button>
                    <Button variant="text" size="sm" onClick={() => setToggling(member)}>
                      {member.active ? t("platform.store.deactivate") : t("platform.store.activate")}
                    </Button>
                  </div>
                </TD>
              </TR>
            ))}
          </tbody>
        </Table>
      )}

      <AddAccountModal storeId={store.id} open={adding} onClose={() => setAdding(false)} />
      {resetting ? (
        <PasswordModal storeId={store.id} member={resetting} onClose={() => setResetting(null)} />
      ) : null}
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
  const empty = { email: "", fullName: "", role: "manager", password: "" };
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
            className="h-11 rounded-sm border border-ink-300 bg-surface px-3 text-body1"
          >
            {ROLES.map((role) => (
              <option key={role} value={role}>
                {t(`role.${role}`)}
              </option>
            ))}
          </select>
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
