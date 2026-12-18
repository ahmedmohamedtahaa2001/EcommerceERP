import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  Button,
  EmptyState,
  ErrorState,
  Input,
  Modal,
  PageHeader,
  SearchBar,
  Skeleton,
  StatCard,
  Table,
  Tag,
  TD,
  TH,
  THead,
  TR,
  useToast,
} from "../../components/ui";
import { createStore, listStores, type StoreSummary } from "../../lib/api/platform";
import { problemMessage } from "../../lib/api/problem-message";
import { formatDate, formatRelative } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { MIN_PASSWORD_LENGTH } from "../users/member-form";
import { validateNewStore, type NewStoreValues } from "./store-form";

export const STORES_QUERY_KEY = ["platform-stores"] as const;

function StoreStatus({ store }: { store: StoreSummary["store"] }) {
  const t = useT();
  if (store === null) return <Tag tone="neutral">{t("platform.status.notLinked")}</Tag>;
  if (store.lastTestError !== null) return <Tag tone="alert">{t("platform.status.testFailed")}</Tag>;
  if (!store.active) return <Tag tone="warning">{t("platform.status.paused")}</Tag>;
  return <Tag tone="success">{t("platform.status.linked")}</Tag>;
}

/** Super admin home: every business, its Shopify store, and "create store". */
export function PlatformPage() {
  const t = useT();
  const query = useQuery({ queryKey: STORES_QUERY_KEY, queryFn: listStores });
  const [creating, setCreating] = useState(false);
  const stores = query.data?.stores ?? [];
  const [search, setSearch] = useState("");
  const needle = search.trim().toLowerCase();
  const visible = stores.filter(
    (s) =>
      needle === "" ||
      s.name.toLowerCase().includes(needle) ||
      (s.store?.shopDomain ?? "").toLowerCase().includes(needle),
  );
  const linked = stores.filter((s) => s.store?.active && s.store.lastTestError === null).length;

  return (
    <div className="mx-auto flex w-full max-w-content flex-col gap-4">
      <PageHeader
        title={t("platform.title")}
        description={t("platform.description")}
        actions={<Button onClick={() => setCreating(true)}>{t("platform.create")}</Button>}
      />

      {stores.length > 0 ? (
        <>
          <div className="grid gap-3 sm:grid-cols-4">
            <StatCard label={t("platform.stats.businesses")} value={stores.length} />
            <StatCard label={t("platform.stats.linked")} value={linked} />
            <StatCard
              label={t("platform.stats.accounts")}
              value={stores.reduce((sum, s) => sum + s.activeMembers, 0)}
            />
            <StatCard
              label={t("platform.stats.orders")}
              value={stores.reduce((sum, s) => sum + s.orders, 0).toLocaleString()}
            />
          </div>
          <SearchBar
            value={search}
            onChange={setSearch}
            placeholder={t("platform.searchPlaceholder")}
            className="max-w-md"
          />
        </>
      ) : null}

      {query.isLoading ? (
        <Skeleton className="h-40" />
      ) : query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : stores.length === 0 ? (
        <EmptyState title={t("platform.empty")} description={t("platform.emptyHint")} />
      ) : (
        <div className="rounded-lg bg-surface shadow-sm">
          <Table ariaLabel={t("platform.title")} zebra>
            <THead>
              <tr>
                <TH>{t("platform.col.business")}</TH>
                <TH>{t("platform.col.store")}</TH>
                <TH>{t("platform.col.status")}</TH>
                <TH>{t("platform.col.accounts")}</TH>
                <TH>{t("platform.col.products")}</TH>
                <TH>{t("platform.col.orders")}</TH>
                <TH>{t("platform.col.created")}</TH>
              </tr>
            </THead>
            <tbody>
              {visible.map((store) => (
                <TR key={store.id}>
                  <TD>
                    <Link
                      to={`/platform/${store.id}`}
                      className="font-semibold text-primary hover:underline"
                    >
                      {store.name}
                    </Link>
                  </TD>
                  <TD dir="ltr" className="font-mono">
                    {store.store?.shopDomain ?? "—"}
                  </TD>
                  <TD>
                    <StoreStatus store={store.store} />
                  </TD>
                  <TD>{store.activeMembers}</TD>
                  <TD>{store.products.toLocaleString()}</TD>
                  <TD>
                    {store.orders.toLocaleString()}
                    {store.lastOrderAt ? (
                      <span className="ms-2 text-caption text-ink-500">
                        {formatRelative(store.lastOrderAt)}
                      </span>
                    ) : null}
                  </TD>
                  <TD className="text-ink-600">{formatDate(store.createdAt)}</TD>
                </TR>
              ))}
            </tbody>
          </Table>
        </div>
      )}

      {creating ? <CreateStoreModal open onClose={() => setCreating(false)} /> : null}
    </div>
  );
}

const EMPTY: NewStoreValues = {
  businessName: "",
  ownerName: "",
  email: "",
  password: "",
  shopDomain: "",
  clientId: "",
  clientSecret: "",
};

function CreateStoreModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT();
  const toast = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [values, setValues] = useState<NewStoreValues>(EMPTY);
  const [touched, setTouched] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const errors = validateNewStore(values);

  const mutation = useMutation({
    mutationFn: () =>
      createStore({
        businessName: values.businessName.trim(),
        owner: {
          email: values.email.trim(),
          fullName: values.ownerName.trim() || undefined,
          password: values.password,
        },
        shopify: {
          shopDomain: values.shopDomain.trim(),
          clientId: values.clientId.trim(),
          clientSecret: values.clientSecret.trim(),
        },
      }),
    onSuccess: async ({ store }) => {
      toast.showToast("success", t("platform.created"));
      await queryClient.invalidateQueries({ queryKey: STORES_QUERY_KEY });
      setValues(EMPTY);
      setTouched(false);
      setServerError(null);
      onClose();
      navigate(`/platform/${store.id}`);
    },
    onError: (error) => setServerError(problemMessage(error, t("platform.createFailed"))),
  });

  const set = (field: keyof NewStoreValues) => (event: { target: { value: string } }) =>
    setValues((current) => ({ ...current, [field]: event.target.value }));
  const fieldError = (field: keyof NewStoreValues): string | null => {
    const code = touched ? errors[field] : undefined;
    if (!code) return null;
    if (code === "invalid") return t("platform.form.emailInvalid");
    if (code === "tooShort") return t("platform.form.passwordShort");
    return t("platform.form.required");
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t("platform.create")}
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
            {t("platform.create")}
          </Button>
        </>
      }
    >
      <form className="flex flex-col gap-3" onSubmit={(event) => event.preventDefault()}>
        <Input
          label={t("platform.form.business")}
          value={values.businessName}
          onChange={set("businessName")}
          error={fieldError("businessName")}
        />

        <h3 className="mt-2 text-body1 font-semibold text-ink-900">{t("platform.form.ownerSection")}</h3>
        <Input label={t("platform.form.ownerName")} value={values.ownerName} onChange={set("ownerName")} />
        <Input
          label={t("platform.form.email")}
          value={values.email}
          onChange={set("email")}
          error={fieldError("email")}
          dir="ltr"
          inputMode="email"
          autoComplete="off"
        />
        <Input
          label={t("platform.form.password")}
          type="password"
          value={values.password}
          onChange={set("password")}
          error={fieldError("password")}
          hint={t("platform.form.passwordHint", { min: MIN_PASSWORD_LENGTH })}
          dir="ltr"
          autoComplete="new-password"
        />

        <h3 className="mt-2 text-body1 font-semibold text-ink-900">{t("platform.form.shopSection")}</h3>
        <Input
          label={t("platform.form.shopDomain")}
          value={values.shopDomain}
          onChange={set("shopDomain")}
          error={fieldError("shopDomain")}
          placeholder="my-store.myshopify.com"
          dir="ltr"
        />
        <Input
          label={t("platform.form.clientId")}
          value={values.clientId}
          onChange={set("clientId")}
          error={fieldError("clientId")}
          dir="ltr"
          autoComplete="off"
        />
        <Input
          label={t("platform.form.clientSecret")}
          type="password"
          value={values.clientSecret}
          onChange={set("clientSecret")}
          error={fieldError("clientSecret")}
          dir="ltr"
          autoComplete="off"
        />
        <p className="text-caption text-ink-600">{t("platform.form.verifyNote")}</p>
        {serverError ? (
          <p role="alert" className="text-body2 text-alert">
            {serverError}
          </p>
        ) : null}
      </form>
    </Modal>
  );
}
