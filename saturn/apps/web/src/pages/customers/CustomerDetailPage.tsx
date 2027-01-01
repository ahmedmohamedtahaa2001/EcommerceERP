import { isHiddenPhone } from "../../components/PhoneLink";
import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { CustomerPhones } from "./CustomerPhones";
import { OpenChatButton } from "../inbox/OpenChatButton";
import { CustomerTimeline } from "./CustomerTimeline";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import {
  Breadcrumbs,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Input,
  Modal,
  PageHeader,
  Skeleton,
  StatCard,
  StatusPill,
  Table,
  TD,
  TH,
  THead,
  TR,
  Tag,
  useToast,
} from "../../components/ui";
import type { CustomerRecord } from "../../lib/api/customers";
import { updateCustomer } from "../../lib/api/customers";
import type { OrderListItem } from "../../lib/api/orders";
import { formatDate, formatMoney, formatNumber, formatRelative } from "../../lib/format";
import { useT } from "../../lib/i18n";
import {
  buildCustomerPayload,
  validateCustomerForm,
  type CustomerFormValues,
} from "./customer-form";
import { useCustomerOrdersQuery, useCustomerQuery } from "./hooks";

export function CustomerDetailPage() {
  const t = useT();
  const { customerId = "" } = useParams();
  const query = useCustomerQuery(customerId);
  const customer = query.data?.customer;
  const addresses = query.data?.addresses ?? [];
  const orders = useCustomerOrdersQuery(customer?.phone);
  // "Edit" on the customers list opens the profile with the editor open.
  const [params] = useSearchParams();
  const [editOpen, setEditOpen] = useState(() => params.get("edit") === "1");

  if (query.isLoading) {
    return <Skeleton className="h-64" />;
  }
  if (query.isError || !customer) {
    return (
      <div className="flex flex-col gap-4">
        <BackLink />
        {query.isError ? (
          <ErrorState
            error={query.error}
            onRetry={() => void query.refetch()}
          />
        ) : (
          <EmptyState title={t("customers.notFound")} />
        )}
      </div>
    );
  }

  const orderList = orders.data?.orders ?? [];
  const sold = orderList.filter((o) => o.status !== "cancelled" && !o.status.startsWith("returned"));
  const spentMinor = sold.reduce((sum, o) => sum + o.totalMinor, 0);
  const currency = orderList[0]?.currency ?? "EGP";
  const lastOrder = [...orderList].sort((x, y) => y.createdAt.localeCompare(x.createdAt))[0];
  const returned = orderList.filter((o) => o.status.startsWith("returned")).length;

  return (
    <div className="mx-auto flex w-full max-w-content flex-col gap-4">
      <BackLink />
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-4">
          <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-primary to-primary-dark text-heading6 font-semibold text-on-accent shadow-sm" aria-hidden="true">
            {(customer.fullName ?? customer.phone).trim().slice(0, 1).toUpperCase()}
          </span>
          <PageHeader
            title={customer.fullName ?? t("customers.noName")}
            meta={
              <>
                <span dir="ltr" className="font-mono">{customer.phone}</span>
                {customer.email ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <a href={`mailto:${customer.email}`} className="text-primary hover:underline">{customer.email}</a>
                  </>
                ) : null}
                <span aria-hidden="true">·</span>
                <span>{t("customers.detail.since", { date: formatDate(customer.createdAt, undefined, { year: "numeric", month: "short" }) })}</span>
                {sold.length > 1 ? <Tag tone="primary">{t("customers.detail.repeat")}</Tag> : null}
              </>
            }
          />
        </div>
        <div className="flex flex-wrap gap-2">
          {isHiddenPhone(customer.phone) ? null : (
            <a href={`https://wa.me/${customer.phone.replace(/\D/g, "")}`} target="_blank" rel="noreferrer">
              <Button variant="outlined">{t("customers.detail.whatsapp")}</Button>
            </a>
          )}
          <OpenChatButton by={{ customerId: customer.id }} />
          <Button variant="outlined" onClick={() => setEditOpen(true)}>
            {t("customers.detail.edit")}
          </Button>
        </div>
      </div>

      <div className="kpi-strip grid grid-cols-2 lg:grid-cols-4">
        <StatCard label={t("customers.detail.kpi.orders")} value={formatNumber(orderList.length)} loading={orders.isLoading}
          hint={returned > 0 ? t("customers.detail.kpi.returned", { count: returned }) : undefined} />
        <StatCard label={t("customers.detail.kpi.spent")} value={<span dir="ltr">{formatMoney(spentMinor, currency)}</span>} loading={orders.isLoading} />
        <StatCard label={t("customers.detail.kpi.average")} value={<span dir="ltr">{formatMoney(sold.length ? Math.round(spentMinor / sold.length) : 0, currency)}</span>} loading={orders.isLoading} />
        <StatCard label={t("customers.detail.kpi.last")} value={lastOrder ? formatRelative(lastOrder.createdAt) : "—"} loading={orders.isLoading}
          hint={lastOrder ? lastOrder.orderNumber : undefined} to={lastOrder ? `/orders/${lastOrder.id}` : undefined} />
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-3">
        <div className="flex flex-col gap-4 lg:col-span-2">
          <section aria-labelledby="customer-orders" className="rounded-lg bg-surface shadow-sm">
            <h2 id="customer-orders" className="px-4 pb-2 pt-4 text-subtitle2 font-semibold text-ink-900">
              {t("customers.detail.orders")}
            </h2>
            {orders.isLoading ? (
              <Skeleton className="m-4 h-32" />
            ) : orders.isError ? (
              <ErrorState error={orders.error} onRetry={() => void orders.refetch()} />
            ) : orderList.length === 0 ? (
              <p className="px-4 pb-6 text-body2 text-ink-600">{t("customers.detail.noOrders")}</p>
            ) : (
              <OrdersTable orders={orderList} />
            )}
          </section>
          <CustomerTimeline customerId={customer.id} />
        </div>

        <aside className="flex flex-col gap-4">
          <Card className="p-4">
            <h2 className="text-subtitle2 font-semibold text-ink-900">{t("customers.detail.profile")}</h2>
            <dl className="mt-3 flex flex-col gap-3 text-body2">
              <Field label={t("customers.form.phone")} value={customer.phone} mono />
              <Field label={t("customers.form.email")} value={customer.email ?? "—"} />
              <Field label={t("customers.detail.created")} value={formatDate(customer.createdAt)} />
              <Field label={t("customers.detail.updated")} value={formatDate(customer.updatedAt)} />
            </dl>
          </Card>
          <CustomerPhones customerId={customer.id} />
          <Card className="p-4" aria-labelledby="customer-addresses">
            <h2 id="customer-addresses" className="text-subtitle2 font-semibold text-ink-900">
              {t("customers.detail.addresses")}
            </h2>
            {addresses.length === 0 ? (
              <p className="mt-2 text-body2 text-ink-600">{t("customers.detail.noAddresses")}</p>
            ) : (
              <ul className="mt-3 flex flex-col gap-2">
                {addresses.map((address) => (
                  <li key={address.id} className="rounded-md border border-ink-200 bg-ink-100/40 p-3 text-body2 text-ink-800">
                    {[address.line1, address.line2, address.city, address.rawGovernorate].filter(Boolean).join("، ")}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </aside>
      </div>

      <EditCustomerModal
        customer={customer}
        open={editOpen}
        onClose={() => setEditOpen(false)}
      />
    </div>
  );
}

function BackLink() {
  const t = useT();
  return <Breadcrumbs items={[{ label: t("nav.customers"), to: "/customers" }, { label: t("customers.detail.profile") }]} />;
}

function Field({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div>
      <dt className="text-caption text-ink-500">{label}</dt>
      <dd
        className={`mt-1 font-semibold text-ink-800 ${mono ? "font-mono" : ""}`}
        dir="ltr"
      >
        {value}
      </dd>
    </div>
  );
}

function OrdersTable({ orders }: { orders: OrderListItem[] }) {
  const t = useT();
  return (
    <div className="rounded-lg bg-surface shadow-sm">
      <Table ariaLabel={t("customers.detail.orders")} zebra>
        <THead>
          <tr>
            <TH>{t("customers.detail.orderNumber")}</TH>
            <TH>{t("customers.detail.status")}</TH>
            <TH>{t("customers.detail.total")}</TH>
            <TH>{t("customers.detail.date")}</TH>
          </tr>
        </THead>
        <tbody>
          {orders.map((order) => (
            <TR key={order.id}>
              <TD>
                <Link
                  to={`/orders/${order.id}`}
                  className="font-mono font-semibold text-primary hover:underline"
                  dir="ltr"
                >
                  {order.orderNumber}
                </Link>
              </TD>
              <TD>
                <StatusPill kind={{ type: "order", status: order.status }} />
              </TD>
              <TD dir="ltr" className="tabular-nums">{formatMoney(order.totalMinor, order.currency)}</TD>
              <TD className="text-ink-600">{formatDate(order.createdAt)}</TD>
            </TR>
          ))}
        </tbody>
      </Table>
    </div>
  );
}

function EditCustomerModal({
  customer,
  open,
  onClose,
}: {
  customer: CustomerRecord;
  open: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [values, setValues] = useState<CustomerFormValues>({
    phone: customer.phone,
    fullName: customer.fullName ?? "",
    email: customer.email ?? "",
  });
  const [touched, setTouched] = useState(false);
  const errors = validateCustomerForm(values);

  const mutation = useMutation({
    mutationFn: () => updateCustomer(customer.id, buildCustomerPayload(values)),
    onSuccess: async () => {
      // Undo puts back the details as they were before this save.
      const before = { phone: customer.phone, fullName: customer.fullName, email: customer.email };
      toast.showToast("success", t("customers.detail.saved"), {
        action: {
          label: t("toast.undo"),
          onClick: () =>
            void updateCustomer(customer.id, before)
              .then(async () => {
                toast.showToast("success", t("toast.undone"));
                await queryClient.invalidateQueries({ queryKey: ["customer", customer.id] });
                await queryClient.invalidateQueries({ queryKey: ["customers"] });
              })
              .catch(() => toast.showToast("error", t("customers.detail.saveFailed"))),
        },
      });
      await queryClient.invalidateQueries({
        queryKey: ["customer", customer.id],
      });
      await queryClient.invalidateQueries({ queryKey: ["customers"] });
      setTouched(false);
      onClose();
    },
    onError: () => toast.showToast("error", t("customers.detail.saveFailed")),
  });

  const fieldError = (field: keyof CustomerFormValues) => {
    if (!touched) return null;
    const code = errors[field];
    if (code === "required") return t("customers.form.required");
    if (code === "invalid") return t("customers.form.invalidEmail");
    return null;
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t("customers.detail.editTitle")}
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
            {t("action.save")}
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => event.preventDefault()}
      >
        <Input
          label={t("customers.form.name")}
          value={values.fullName}
          onChange={(event) =>
            setValues((current) => ({
              ...current,
              fullName: event.target.value,
            }))
          }
        />
        <Input
          label={t("customers.form.phone")}
          value={values.phone}
          onChange={(event) =>
            setValues((current) => ({ ...current, phone: event.target.value }))
          }
          error={fieldError("phone")}
          dir="ltr"
          required
        />
        <Input
          label={t("customers.form.email")}
          value={values.email}
          onChange={(event) =>
            setValues((current) => ({ ...current, email: event.target.value }))
          }
          error={fieldError("email")}
          dir="ltr"
        />
      </form>
    </Modal>
  );
}
