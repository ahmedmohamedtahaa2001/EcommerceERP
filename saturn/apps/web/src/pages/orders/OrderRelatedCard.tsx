import type { ReactNode } from "react";
import { Link } from "react-router-dom";

import type { OrderRelated } from "../../lib/api/orders";
import { formatMoney, formatNumber, formatRelative } from "../../lib/format";
import { useT } from "../../lib/i18n";
import { Card, StatusPill, Tag } from "../../components/ui";

const LIST = "mt-2 divide-y divide-ink-200";
const ROW = "flex flex-wrap items-center justify-between gap-2 py-2";

function Part({ title, to, link, children }: { title: string; to?: string; link?: string; children: ReactNode }) {
  return (
    <section>
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold text-ink-900">{title}</h3>
        {to && link ? <Link to={to} className="text-caption text-primary hover:underline">{link}</Link> : null}
      </div>
      {children}
    </section>
  );
}

/** The call, returns, refunds, tickets and other orders around this one. Each is worked on in its own page. */
export function OrderRelatedCard({ related, customerId }: { related: OrderRelated; customerId: string }) {
  const t = useT();
  const { call, returns, refunds, tickets, otherOrders } = related;
  const word = (key: string, value: string) => { const label = t(`${key}.${value}`); return label === `${key}.${value}` ? value : label; };
  if (!call && returns.length === 0 && !refunds?.length && !tickets?.length && !otherOrders?.total) return null;
  return (
    <Card className="flex flex-col gap-5 p-6">
      <h2 className="text-subtitle2 font-semibold text-ink-900">{t("orders.related.title")}</h2>
      {call ? (
        <Part title={t("orders.related.call")} to="/confirmations" link={t("orders.related.openCalls")}>
          <p className="mt-1 text-body2 text-ink-800">
            {[word("orders.related.callState", call.status), call.lastResult ? word("call.result", call.lastResult) : null, t("orders.related.tries", { n: formatNumber(call.attempts) }), call.assignedName].filter(Boolean).join(" · ")}
          </p>
          <p className="text-caption text-ink-600">
            {[call.nextAt && (call.status === "pending" || call.status === "needs_agent") ? t("orders.related.next", { when: formatRelative(call.nextAt) }) : null,
              call.messages > 0 && call.lastMessageAt ? t("orders.related.messages", { n: formatNumber(call.messages), when: formatRelative(call.lastMessageAt) }) : null].filter(Boolean).join(" · ")}
          </p>
        </Part>
      ) : null}
      {returns.length > 0 ? (
        <Part title={t("orders.related.returns")} to="/returns" link={t("orders.related.openReturns")}>
          <ul className={LIST}>
            {returns.map((r) => (
              <li key={r.id} className={ROW}>
                <span><Tag tone="neutral">{word("returns.state", r.status)}</Tag> <span className="text-caption text-ink-600">{formatRelative(r.createdAt)}</span></span>
                <span className="text-caption text-ink-700">{t("orders.related.units", { n: formatNumber(r.units), sellable: formatNumber(r.sellable), not: formatNumber(r.notSellable) })}</span>
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
      {refunds && refunds.length > 0 ? (
        <Part title={t("orders.related.refunds")}>
          <ul className={LIST}>
            {refunds.map((r) => (
              <li key={r.id} className={ROW}>
                <span><Tag tone="neutral">{word("refund.state", r.status)}</Tag> <span className="text-caption text-ink-600">{formatRelative(r.createdAt)}</span></span>
                <span className="font-semibold text-ink-900" dir="ltr">{formatMoney(r.amountMinor, r.currency)}</span>
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
      {tickets && tickets.length > 0 ? (
        <Part title={t("orders.related.tickets")} to="/support" link={t("orders.related.openSupport")}>
          <ul className={LIST}>
            {tickets.map((x) => (
              <li key={x.id} className={ROW}>
                <span className="min-w-0 break-words text-ink-900" dir="auto">{x.subject ?? word("cs.type", x.type)}</span>
                <span className="flex items-center gap-2"><Tag tone="neutral">{word("cs.status", x.status)}</Tag><span className="text-caption text-ink-600">{formatRelative(x.createdAt)}</span></span>
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
      {otherOrders && otherOrders.total > 0 ? (
        <Part title={t("orders.related.others", { n: formatNumber(otherOrders.total) })} to={`/customers/${customerId}`} link={t("orders.related.openCustomer")}>
          <ul className={LIST}>
            {otherOrders.latest.map((o) => (
              <li key={o.id} className={ROW}>
                <span><Link to={`/orders/${o.id}`} className="font-mono font-semibold text-primary hover:underline"><bdi>{o.orderNumber}</bdi></Link> <span className="text-caption text-ink-600">{formatRelative(o.createdAt)}</span></span>
                <span className="flex items-center gap-2"><span dir="ltr">{formatMoney(o.totalMinor, o.currency)}</span><StatusPill kind={{ type: "order", status: o.status }} /></span>
              </li>
            ))}
          </ul>
        </Part>
      ) : null}
    </Card>
  );
}
