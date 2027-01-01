import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { ErrorState, Input } from "../../components/ui";
import { listCustomers, type CustomerRecord } from "../../lib/api/customers";
import { useT } from "../../lib/i18n";

/** Finds a customer by name or phone. */
export function CustomerPicker({ label, onPick }: { label: string; onPick: (c: CustomerRecord) => void }) {
  const t = useT();
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQ(typed.trim()), 250);
    return () => clearTimeout(timer);
  }, [typed]);
  const found = useQuery({ queryKey: ["customer-search", q], queryFn: () => listCustomers({ q }), enabled: q.length >= 2, staleTime: 30_000 });
  const customers = (found.data?.customers ?? []).slice(0, 8);
  return (
    <div className="space-y-2">
      <Input label={label} type="search" placeholder={t("inbox.customer.search")} value={typed} onChange={(e) => setTyped(e.target.value)} />
      {q.length < 2 ? null : found.isError ? <ErrorState error={found.error} onRetry={() => void found.refetch()} /> : customers.length > 0 ? (
        <ul className="max-h-60 divide-y divide-ink-100 overflow-y-auto rounded-md border border-ink-200" aria-label={label}>
          {customers.map((c) => (
            <li key={c.id}>
              <button type="button" className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-start text-body2 transition-colors hover:bg-surface-hover" onClick={() => onPick(c)}>
                <bdi className="truncate">{c.fullName ?? t("inbox.noName")}</bdi><bdi dir="ltr" className="shrink-0 font-mono text-caption text-ink-600">{c.phone}</bdi>
              </button>
            </li>
          ))}
        </ul>
      ) : found.isSuccess ? <p className="text-caption text-ink-600">{t("inbox.customer.none")}</p> : null}
    </div>
  );
}
