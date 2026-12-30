import { PhoneLink } from "../../components/PhoneLink";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";

import { Button, Card, ConfirmDialog, ErrorState, Input, useToast } from "../../components/ui";
import { addCustomerPhone, getCustomerPhones, makeMainPhone, removeCustomerPhone, type CustomerPhone } from "../../lib/api/customers";
import { useCan } from "../../lib/auth/use-can";
import { useT } from "../../lib/i18n";
import { problemMessage } from "../../lib/api/problem-message";
import { isEgyptianMobile } from "./customer-form";

/** The customer's other numbers. The main one stays in the profile card: orders, messages and Shopify use it. */
export function CustomerPhones({ customerId }: { customerId: string }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const canWrite = useCan("customers:write");
  const [phone, setPhone] = useState("");
  const [label, setLabel] = useState("");
  const [asking, setAsking] = useState<{ what: "main" | "remove"; phone: CustomerPhone } | null>(null);
  const query = useQuery({ queryKey: ["customer", customerId, "phones"], queryFn: () => getCustomerPhones(customerId) });
  const settled = () => {
    for (const key of ["customer", "customers"]) void qc.invalidateQueries({ queryKey: [key] });
  };
  const failed = (e: unknown) => showToast("error", problemMessage(e, t("customers.phones.error")));
  const add = useMutation({
    mutationFn: () => addCustomerPhone(customerId, { phone, label }),
    onSuccess: (r) => {
      setPhone("");
      setLabel("");
      showToast(r.added ? "success" : "info", t(r.added ? "customers.phones.added" : "customers.phones.already"));
    },
    onError: failed,
    onSettled: settled,
  });
  const change = useMutation({
    mutationFn: (a: { what: "main" | "remove"; phone: CustomerPhone }) => (a.what === "main" ? makeMainPhone : removeCustomerPhone)(customerId, a.phone.id),
    onSuccess: () => setAsking(null),
    onError: failed,
    onSettled: settled,
  });
  const bad = phone.trim() !== "" && !isEgyptianMobile(phone);
  const phones = query.data?.phones ?? [];

  return (
    <Card className="p-4" aria-labelledby="customer-phones">
      <h2 id="customer-phones" className="text-subtitle2 font-semibold text-ink-900">{t("customers.phones.title")}</h2>
      {query.isError ? <ErrorState error={query.error} onRetry={() => void query.refetch()} /> : null}
      {query.data && phones.length === 0 ? <p className="mt-2 text-body2 text-ink-600">{t("customers.phones.none")}</p> : null}
      <ul className="mt-3 flex flex-col gap-3">
        {phones.map((p) => (
          <li key={p.id} className="space-y-1">
            <PhoneLink phone={p.phone} className="text-body2" />
            <p className="text-caption text-ink-600">{p.label ?? t(`customers.phones.source.${p.source}`)}</p>
            {p.sharedWith.length > 0 ? (
              <p className="text-caption text-ink-600">
                {t("customers.phones.shared")}{" "}
                {p.sharedWith.map((c, i) => (
                  <span key={c.id}>{i > 0 ? "، " : ""}<Link className="text-primary hover:underline" to={`/customers/${encodeURIComponent(c.id)}`}>{c.name ?? t("customers.noName")}</Link></span>
                ))}
              </p>
            ) : null}
            {canWrite ? (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outlined" onClick={() => setAsking({ what: "main", phone: p })}>{t("customers.phones.makeMain")}</Button>
                <Button size="sm" variant="outlined" onClick={() => setAsking({ what: "remove", phone: p })}>{t("customers.phones.remove")}</Button>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {canWrite ? (
        <form className="mt-4 flex flex-col gap-2 border-t border-ink-200 pt-4" onSubmit={(e) => { e.preventDefault(); if (phone.trim() && !bad) add.mutate(); }}>
          <Input label={t("customers.phones.new")} dir="ltr" inputMode="tel" value={phone} error={bad ? t("customers.form.invalidPhone") : null} onChange={(e) => setPhone(e.target.value)} />
          <Input label={t("customers.phones.label")} hint={t("customers.phones.labelHint")} maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} />
          <Button type="submit" variant="outlined" loading={add.isPending} disabled={!phone.trim() || bad}>{t("customers.phones.add")}</Button>
        </form>
      ) : null}
      <ConfirmDialog
        open={asking !== null}
        onClose={() => setAsking(null)}
        onConfirm={() => { if (asking) change.mutate(asking); }}
        title={t(asking?.what === "main" ? "customers.phones.main.title" : "customers.phones.remove.title")}
        body={t(asking?.what === "main" ? "customers.phones.main.body" : "customers.phones.remove.body")}
        confirmLabel={t(asking?.what === "main" ? "customers.phones.makeMain" : "customers.phones.remove")}
        loading={change.isPending}
      />
    </Card>
  );
}
