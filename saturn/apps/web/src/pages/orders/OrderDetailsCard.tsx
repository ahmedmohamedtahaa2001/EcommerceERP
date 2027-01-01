import { useState } from "react";

import { useLocale, useT } from "../../lib/i18n";
import { formatMoney } from "../../lib/format";
import { mayDo, type OrderDetail } from "../../lib/api/orders";
import { Button, Card, Table, TD, TH, THead, TR, Tag } from "../../components/ui";
import { codState } from "./payment-state";
import { EditAddressDialog, EditItemsDialog } from "./EditOrderDialogs";
import { lineName } from "./order-lines";

export interface OrderDetailsCardProps {
  detail: OrderDetail;
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-caption font-semibold text-ink-500">{label}</dt>
      <dd className="text-body2 text-ink-900">{children}</dd>
    </div>
  );
}

function AddressLine({ detail }: { detail: OrderDetail }) {
  const t = useT();
  const { locale } = useLocale();
  const { address } = detail;
  if (address === null) {
    return <span className="text-ink-500">{t(detail.order.addressId ? "orders.detail.addressHidden" : "orders.detail.noAddress")}</span>;
  }
  const parts = [address.line1, address.line2, address.city].filter(
    (part): part is string => part !== null && part !== "",
  );
  return <span dir="auto">{parts.join(locale === "ar" ? "، " : ", ")}</span>;
}

function PaymentTag({ detail }: { detail: OrderDetail }) {
  const t = useT();
  const { method } = detail.payment;
  if (method === "cod" || method === "prepaid") {
    return (
      <Tag tone={method === "cod" ? "info" : "secondary"}>
        {t(`orders.payment.${method}`)}
      </Tag>
    );
  }
  return <Tag tone="neutral">{method}</Tag>;
}

/**
 * Two-thirds column of the detail page: customer/contact/address fields,
 * payment tag, the order lines table, and the order total — all money in
 * integer minor units via formatMoney.
 */
export function OrderDetailsCard({ detail }: OrderDetailsCardProps) {
  const t = useT();
  const { order, customer, address, payment } = detail;
  const cod = codState(payment);
  const deposit = payment.prepaidMinor ?? 0;
  const [editing, setEditing] = useState<"address" | "items" | null>(null);
  const { locale } = useLocale();
  // Whoever may not see the address may not write over it either.
  const canEditAddress = mayDo(detail, "edit_address") && !(address === null && order.addressId !== null);
  const canEditItems = mayDo(detail, "edit_items");

  const linesMinor = detail.lines.reduce(
    (sum, line) => sum + line.unitPriceMinor * line.quantity,
    0,
  );
  // The stored total is the real one (for Shopify orders, Shopify's own,
  // after discounts and shipping); the line sum is only a fallback.
  const amounts = order.amounts;
  const totalMinor = amounts?.totalMinor ?? linesMinor;
  // Shopify's subtotal is already AFTER discounts, so the items line is
  // subtotal + discount: items − discount + shipping + tax = total, as in
  // the Shopify admin.
  const itemsMinor = amounts ? amounts.subtotalMinor + amounts.discountMinor : linesMinor;
  // Items changed in Shopify after the order reached SATURN (an item removed
  // or refunded): the lines above no longer add up to Shopify's figures.
  const linesDiffer = amounts !== undefined && itemsMinor !== linesMinor;
  const breakdown = amounts
    ? [
        { key: "subtotal", minor: itemsMinor, sign: "" },
        { key: "discount", minor: amounts.discountMinor, sign: "− " },
        { key: "shipping", minor: amounts.shippingMinor, sign: "" },
        { key: "tax", minor: amounts.taxMinor, sign: "" },
      ].filter((row) => row.key === "subtotal" || row.minor !== 0)
    : [];

  return (
    <Card className="p-6">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-subtitle2 font-semibold text-ink-900">
          {t("orders.detail.detailsTitle")}
        </h2>
        {canEditAddress ? (
          <Button variant="outlined" size="sm" onClick={() => setEditing("address")}>
            {t("orders.edit.address")}
          </Button>
        ) : null}
      </div>

      <dl className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Field label={t("orders.detail.customer")}>
          {customer.fullName ?? <span className="text-ink-500">—</span>}
        </Field>
        <Field label={t("orders.detail.phone")}>
          <span className="font-mono" dir="ltr">
            {customer.phone || t("orders.detail.customerHidden")}
          </span>
        </Field>
        <Field label={t("orders.detail.governorate")}>
          {address?.rawGovernorate ?? address?.governorateCode ?? (
            <span className="text-ink-500">—</span>
          )}
        </Field>
        <Field label={t("orders.detail.address")}>
          <AddressLine detail={detail} />
        </Field>
        <Field label={t("orders.detail.channel")}>
          {order.channel === "" ? (
            <span className="text-ink-500">—</span>
          ) : (
            (() => {
              const key = `orders.channel.${order.channel}`;
              const label = t(key);
              return label === key ? order.channel : label;
            })()
          )}
        </Field>
        <Field label={t("orders.detail.payment")}>
          <PaymentTag detail={detail} />
        </Field>
        {cod ? (
          <>
            <Field label={t("orders.detail.collection")}>
              <Tag tone={cod.tone} title={t("orders.detail.collectionHint")}>
                {cod.known ? t(`orders.payState.${cod.state}`) : cod.state}
              </Tag>
            </Field>
            <Field label={t("orders.detail.collected")}>
              {formatMoney(cod.collectedMinor, payment.currency)}
              {cod.overMinor > 0 ? (
                <span className="ms-2 text-caption font-semibold text-warning-dark">
                  {t("orders.detail.over", { amount: formatMoney(cod.overMinor, payment.currency) })}
                </span>
              ) : null}
            </Field>
            <Field label={t("orders.detail.outstanding")}>
              {formatMoney(cod.outstandingMinor, payment.currency)}
            </Field>
          </>
        ) : null}
      </dl>

      <div className="mt-6 flex items-center justify-between gap-2">
        <h3 className="text-body1 font-semibold text-ink-900">
          {t("orders.detail.lines")}
        </h3>
        {canEditItems ? (
          <Button variant="outlined" size="sm" onClick={() => setEditing("items")}>
            {t("orders.edit.items")}
          </Button>
        ) : null}
      </div>
      {editing === "address" ? (
        <EditAddressDialog detail={detail} open onClose={() => setEditing(null)} />
      ) : null}
      {editing === "items" ? (
        <EditItemsDialog detail={detail} open onClose={() => setEditing(null)} />
      ) : null}
      <div className="mt-2 rounded-lg border border-ink-200">
        <Table ariaLabel={t("orders.detail.lines")}>
          <THead>
            <tr>
              <TH>{t("orders.detail.item")}</TH>
              <TH>{t("orders.detail.quantity")}</TH>
              <TH>{t("orders.detail.unitPrice")}</TH>
              <TH>{t("orders.detail.lineTotal")}</TH>
            </tr>
          </THead>
          <tbody>
            {detail.lines.map((line) => (
              <TR key={line.id}>
                <TD>
                  <div className="flex items-center gap-3">
                    {line.product?.imageUrl ? <img src={line.product.imageUrl} alt="" loading="lazy" className="h-10 w-10 shrink-0 rounded border border-ink-200 object-cover" /> : null}
                    <div className="min-w-0">
                      {line.product ? <p className="text-ink-900" dir="auto">{lineName(line, locale)}</p> : null}
                      <p className="font-mono text-caption text-ink-600" dir="ltr">{line.sku}</p>
                      {line.product?.unknown ? <Tag tone="warning">{t("orders.match.tag")}</Tag> : null}
                    </div>
                  </div>
                </TD>
                <TD>{line.quantity}</TD>
                <TD>{formatMoney(line.unitPriceMinor, line.currency)}</TD>
                <TD className="font-semibold">
                  {formatMoney(
                    line.unitPriceMinor * line.quantity,
                    line.currency,
                  )}
                </TD>
              </TR>
            ))}
          </tbody>
        </Table>
      </div>

      {breakdown.length > 1 ? (
        <dl className="mt-4 flex flex-col gap-1 px-4">
          {breakdown.map((row) => (
            <div key={row.key} className="flex items-center justify-between text-body2">
              <dt className="text-ink-600">{t(`orders.detail.${row.key}`)}</dt>
              <dd className="text-ink-900">
                {row.sign}
                {formatMoney(row.minor, order.currency)}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}

      {linesDiffer ? (
        <p className="mt-2 px-4 text-caption text-ink-600">{t("orders.detail.linesDiffer")}</p>
      ) : null}

      <div className="mt-4 flex items-center justify-between rounded bg-ink-100 px-4 py-3">
        <span className="text-body1 font-semibold text-ink-800">
          {t("orders.detail.total")}
          {order.status === "cancelled" ? (
            <span className="ms-2 text-caption font-semibold text-alert-dark">
              {t("orders.detail.cancelledTotal")}
            </span>
          ) : null}
        </span>
        <span className="text-body1 font-semibold text-ink-900">
          {formatMoney(totalMinor, order.currency)}
        </span>
      </div>
      {deposit > 0 ? (
        <dl className="mt-2 flex flex-col gap-1 px-4">
          {([["alreadyPaid", deposit], ["courierCollects", payment.amountMinor]] as const).map(([key, minor]) => (
            <div key={key} className="flex items-center justify-between text-body2">
              <dt className="text-ink-600">{t(`orders.detail.${key}`)}</dt>
              <dd className="font-semibold text-ink-900">{formatMoney(minor, payment.currency)}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </Card>
  );
}
