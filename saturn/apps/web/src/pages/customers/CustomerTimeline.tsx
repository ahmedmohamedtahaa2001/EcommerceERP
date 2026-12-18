import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import { apiFetch } from "../../lib/api/client";
import { formatMoney, formatRelative } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Card, EmptyState, ErrorState, Skeleton } from "../../components/ui";

interface TimelineEvent {
  at: string;
  kind: "order_placed" | "order_status" | "ticket_opened" | "ticket_resolved" | "return_opened" | "refund";
  orderId: string | null;
  orderNumber: string | null;
  ticketId: string | null;
  detail: string | null;
  amountMinor: number | null;
  currency: string | null;
}

const DOT: Record<TimelineEvent["kind"], string> = {
  order_placed: "bg-primary",
  order_status: "bg-ink-400",
  ticket_opened: "bg-warning",
  ticket_resolved: "bg-success",
  return_opened: "bg-alert",
  refund: "bg-alert",
};

/** Everything that happened with this customer, newest first. */
export function CustomerTimeline({ customerId }: { customerId: string }) {
  const t = useT();
  const q = useQuery({
    queryKey: ["customer-timeline", customerId],
    queryFn: () => apiFetch<{ events: TimelineEvent[] }>(`/v1/customers/${customerId}/timeline`),
  });
  const text = (e: TimelineEvent) => {
    switch (e.kind) {
      case "order_placed":
        return t("ctl.placed", { amount: e.amountMinor !== null ? formatMoney(e.amountMinor, e.currency ?? "EGP") : "" });
      case "order_status":
        return t("ctl.status", { status: t(`orderStatus.${e.detail ?? ""}`) });
      case "ticket_opened":
        return t("ctl.ticketOpened", { subject: e.detail ?? "" });
      case "ticket_resolved":
        return t("ctl.ticketResolved", { subject: e.detail ?? "" });
      case "return_opened":
        return t("ctl.return");
      case "refund":
        return t("ctl.refund", { amount: e.amountMinor !== null ? formatMoney(e.amountMinor, e.currency ?? "EGP") : "" });
    }
  };
  return (
    <Card className="p-6">
      <h2 className="text-subtitle2 font-semibold text-ink-900">{t("ctl.title")}</h2>
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.isLoading ? (
        <Skeleton className="mt-3 h-32" />
      ) : (q.data?.events ?? []).length === 0 ? (
        <EmptyState title={t("ctl.empty")} />
      ) : (
        <ol className="mt-4 space-y-3 border-s border-ink-200 ps-4">
          {q.data!.events.map((e, i) => (
            <li key={`${e.kind}-${e.at}-${i}`} className="relative">
              <span className={`absolute -start-[21px] top-1.5 h-2.5 w-2.5 rounded-full ${DOT[e.kind]}`} aria-hidden="true" />
              <p className="text-body2 text-ink-900">
                {e.orderId && e.orderNumber ? (
                  <Link to={`/orders/${e.orderId}`} className="me-1 font-semibold text-primary hover:underline">{e.orderNumber}</Link>
                ) : null}
                {text(e)}
              </p>
              <p className="text-caption text-ink-500">{formatRelative(e.at)}</p>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
