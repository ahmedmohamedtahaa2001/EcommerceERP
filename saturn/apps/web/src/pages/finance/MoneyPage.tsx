import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { OrderProfitTable } from "./ProfitWidgets";
import { useQuery } from "@tanstack/react-query";

import {
  getByGovernorate,
  getCashPosition,
  getMoneyChain,
  getProfitByProduct,
  type MoneyChainLine,
} from "../../lib/api/finance";
import { listGovernorates } from "../../lib/api/meta";
import { useLocale, useT } from "../../lib/i18n";
import { formatMoney, formatNumber, isoDay } from "../../lib/format";
import { ProfitWaterfall } from "./ProfitWaterfall";
import { Card, ErrorState, PageHeader, Segmented, Skeleton, StatCard, Table, TD, TH, THead, TR } from "../../components/ui";
import { UnknownAmount } from "./UnknownAmount";

const DAY = 86_400_000;
// Local calendar day: a UTC date is yesterday's after midnight in Cairo.
const day = isoDay;

/** Lines that are money leaving you, shown with a minus. */
const OUTGOING = new Set<MoneyChainLine["key"]>(["courier_fees", "refunds", "product_cost", "business_costs"]);
/** Lines that are a subtotal, shown in bold with a rule above. */
const TOTALS = new Set<MoneyChainLine["key"]>(["due_to_you", "real_profit"]);

/**
 * Money (Bosla comparison): orders → cash → real profit, with where every
 * number comes from; what the courier owes you now; and where profit is made
 * or lost, by product and by governorate.
 */
export function MoneyPage() {
  const t = useT();
  const { locale } = useLocale();
  const [days, setDays] = useState(30);
  const [wantedCurrency, setCurrency] = useState<string | undefined>(undefined);
  const range = useMemo(() => {
    const now = new Date();
    return {
      from: day(new Date(now.getTime() - (days - 1) * DAY)),
      to: day(now),
      ...(wantedCurrency ? { currency: wantedCurrency } : {}),
    };
  }, [days, wantedCurrency]);

  const chain = useQuery({ queryKey: ["money-chain", range], queryFn: () => getMoneyChain(range) });
  const cash = useQuery({ queryKey: ["cash-position", wantedCurrency], queryFn: () => getCashPosition(wantedCurrency) });
  const products = useQuery({ queryKey: ["profit-product", range], queryFn: () => getProfitByProduct(range) });
  const govs = useQuery({ queryKey: ["profit-gov", range], queryFn: () => getByGovernorate(range) });
  const govNames = useQuery({ queryKey: ["governorates"], queryFn: listGovernorates, staleTime: Infinity });

  const govName = (code: string | null) => {
    if (!code) return t("money.gov.unknown");
    const g = govNames.data?.governorates.find((x) => x.code === code);
    return g ? (locale === "ar" ? g.nameAr : g.nameEn) : code;
  };
  const currency = chain.data?.currency ?? "EGP";

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("money.title")}
        description={t("money.description")}
        actions={
          <div className="flex flex-wrap items-center gap-2">
          {(chain.data?.currencies.length ?? 0) > 1 ? (
            <select
              aria-label={t("money.currency")}
              value={chain.data?.currency}
              onChange={(e) => setCurrency(e.target.value)}
              className="h-9 rounded-md border border-ink-300 bg-surface px-3 text-body2"
            >
              {chain.data!.currencies.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          ) : null}
          <Segmented
            ariaLabel={t("money.period")}
            value={days}
            onChange={setDays}
            options={[
              { value: 7, label: t("money.last7") },
              { value: 30, label: t("money.last30") },
              { value: 90, label: t("money.last90") },
            ]}
          />
          </div>
        }
      />

      <div className="grid grid-cols-12 gap-5">
        <div className="col-span-12 flex min-w-0 xl:col-span-7">
          <ProfitWaterfall chain={chain.data} loading={chain.isLoading} days={days} />
        </div>
        <section aria-label={t("money.cash.title")} className="col-span-12 flex min-w-0 flex-col gap-4 xl:col-span-5 [&>:not(h2)]:flex-1">
          <h2 className="eyebrow pt-1">{t("money.cash.title")}</h2>
          {cash.isError ? <ErrorState error={cash.error} onRetry={() => void cash.refetch()} /> : null}
          <StatCard
            loading={cash.isLoading}
            label={t("money.cash.owes")}
            value={cash.data ? formatMoney(cash.data.courierOwesMinor, cash.data.currency) : "—"}
            hint={cash.data ? t("money.cash.orders", { n: formatNumber(cash.data.courierOwesOrders) }) : undefined}
          />
          <StatCard
            loading={cash.isLoading}
            label={t("money.cash.outForDelivery")}
            value={cash.data ? formatMoney(cash.data.outForDeliveryMinor, cash.data.currency) : "—"}
            hint={cash.data ? t("money.cash.orders", { n: formatNumber(cash.data.outForDeliveryOrders) }) : undefined}
          />
          <StatCard
            loading={cash.isLoading}
            label={t("money.cash.withCourier")}
            value={cash.data ? formatMoney(cash.data.withCourierMinor, cash.data.currency) : "—"}
            hint={cash.data ? t("money.cash.orders", { n: formatNumber(cash.data.withCourierOrders) }) : undefined}
          />
          {cash.data && cash.data.unconfirmedOrders > 0 ? (
            <StatCard
              tone="warning"
              to="/shipping?tab=matching"
              label={t("money.cash.unconfirmed")}
              value={formatMoney(cash.data.unconfirmedMinor, cash.data.currency)}
              hint={t("money.cash.unconfirmedHint", { n: formatNumber(cash.data.unconfirmedOrders) })}
            />
          ) : null}
          {cash.data && cash.data.deliveredUnconfirmedOrders > 0 ? (
            <StatCard
              tone="warning"
              label={t("money.cash.deliveredUnconfirmed")}
              value={formatMoney(cash.data.deliveredUnconfirmedMinor, cash.data.currency)}
              hint={t("money.cash.deliveredUnconfirmedHint", { n: formatNumber(cash.data.deliveredUnconfirmedOrders) })}
            />
          ) : null}
        </section>
      </div>

      <Card className="p-5">
        <h2 className="mb-1 text-subtitle1 font-semibold text-ink-900">{t("money.chain.title")}</h2>
        <p className="mb-4 text-body2 text-ink-600">{t("money.chain.hint")}</p>
        {chain.isError ? (
          <ErrorState error={chain.error} onRetry={() => void chain.refetch()} />
        ) : chain.isLoading || !chain.data ? (
          <Skeleton className="h-64" />
        ) : (
          <>
            <ol className="divide-y divide-ink-200">
              {chain.data.lines.map((line) => (
                <li
                  key={line.key}
                  className={`flex flex-wrap items-center justify-between gap-2 py-3 ${
                    TOTALS.has(line.key) ? "border-t border-ink-300 font-semibold text-ink-900" : "text-ink-800"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <span>{t(`money.line.${line.key}${line.key === "real_profit" && chain.data.deliveredNotSettled > 0 ? "_partial" : ""}`)}</span>
                    {line.count !== null ? (
                      <span className="text-caption text-ink-500">
                        {t("money.cash.orders", { n: formatNumber(line.count) })}
                      </span>
                    ) : null}
                    <span className="rounded-sm bg-ink-100 px-1.5 py-0.5 text-caption text-ink-600">
                      {t(`money.source.${line.source}`)}
                    </span>
                  </div>
                  <span
                    className={`tabular-nums ${
                      line.key === "real_profit" && (line.amountMinor ?? 0) < 0
                        ? "text-alert"
                        : line.key === "real_profit"
                          ? "text-success"
                          : ""
                    }`}
                  >
                    {line.amountMinor === null ? (
                      <UnknownAmount />
                    ) : (
                      <bdi>{formatMoney(OUTGOING.has(line.key) && line.amountMinor > 0 ? -line.amountMinor : line.amountMinor, currency)}</bdi>
                    )}
                  </span>
                </li>
              ))}
            </ol>
            {chain.data.linesMissingCost > 0 || chain.data.deliveredNotSettled > 0 ? (
              <ul className="mt-4 space-y-1 rounded-md border border-warning/30 bg-warning-light/60 px-4 py-3 text-body2 text-ink-800">
                {chain.data.linesMissingCost > 0 ? (
                  <li>
                    {t("money.warn.missingCost", { n: formatNumber(chain.data.linesMissingCost), of: formatNumber(chain.data.deliveredLines) })}{" "}
                    {chain.data.profitBeforeMissingCostsMinor !== null
                      ? t("money.warn.beforeMissing", { amount: formatMoney(chain.data.profitBeforeMissingCostsMinor, currency) })
                      : null}{" "}
                    <Link className="text-primary underline" to="/finance/costs">
                      {t("money.warn.addCosts")}
                    </Link>
                  </li>
                ) : null}
                {chain.data.deliveredNotSettled > 0 ? (
                  <li>{t("money.warn.notSettled", { n: formatNumber(chain.data.deliveredNotSettled) })}</li>
                ) : null}
              </ul>
            ) : null}
          </>
        )}
      </Card>

      <Card className="p-5">
        <h2 className="mb-3 text-heading6 font-semibold text-ink-900">{t("money.byProduct.title")}</h2>
        {products.isError ? (
          <ErrorState error={products.error} onRetry={() => void products.refetch()} />
        ) : products.isLoading ? (
          <Skeleton className="h-32" />
        ) : (products.data?.rows.length ?? 0) === 0 ? (
          <p className="text-body2 text-ink-600">{t("money.empty")}</p>
        ) : (
          <Table ariaLabel={t("money.byProduct.title")}>
            <THead>
              <TR>
                <TH>{t("money.col.product")}</TH>
                <TH>{t("money.col.units")}</TH>
                <TH>{t("money.col.revenue")}</TH>
                <TH>{t("money.col.cost")}</TH>
                <TH>{t("money.col.grossProfit")}</TH>
                <TH>{t("money.col.returned")}</TH>
              </TR>
            </THead>
            <tbody>
              {products.data!.rows.map((r) => (
                <TR key={r.productId}>
                  <TD>
                    {locale === "ar" ? r.nameAr || r.nameEn : r.nameEn || r.nameAr}
                    {r.missingCostUnits > 0 ? (
                      <span className="ms-2 text-caption text-warning-dark">{t("money.noCost")}</span>
                    ) : null}
                  </TD>
                  <TD>{formatNumber(r.unitsDelivered)}</TD>
                  <TD>{formatMoney(r.revenueMinor, currency)}</TD>
                  <TD>{r.productCostMinor === null ? <UnknownAmount /> : formatMoney(r.productCostMinor, currency)}</TD>
                  <TD className={(r.grossProfitMinor ?? 0) < 0 ? "text-alert" : ""}>
                    {r.grossProfitMinor === null ? <UnknownAmount /> : formatMoney(r.grossProfitMinor, currency)}
                  </TD>
                  <TD>{formatNumber(r.unitsReturned)}</TD>
                </TR>
              ))}
            </tbody>
          </Table>
        )}
      </Card>

      <Card className="p-5">
        <h2 className="mb-1 text-heading6 font-semibold text-ink-900">{t("money.byGov.title")}</h2>
        <p className="mb-3 text-body2 text-ink-600">{t("money.byGov.hint")}</p>
        {govs.isError ? (
          <ErrorState error={govs.error} onRetry={() => void govs.refetch()} />
        ) : govs.isLoading ? (
          <Skeleton className="h-32" />
        ) : (govs.data?.rows.length ?? 0) === 0 ? (
          <p className="text-body2 text-ink-600">{t("money.empty")}</p>
        ) : (
          <Table ariaLabel={t("money.byGov.title")}>
            <THead>
              <TR>
                <TH>{t("money.col.governorate")}</TH>
                <TH>{t("money.col.orders")}</TH>
                <TH>{t("money.col.delivered")}</TH>
                <TH>{t("money.col.refused")}</TH>
                <TH>{t("money.col.rto")}</TH>
                <TH>{t("money.col.fees")}</TH>
                <TH>{t("money.col.grossProfit")}</TH>
              </TR>
            </THead>
            <tbody>
              {govs.data!.rows.map((r) => (
                <TR key={r.governorateCode ?? "none"}>
                  <TD>{govName(r.governorateCode)}</TD>
                  <TD>{formatNumber(r.orders)}</TD>
                  <TD>{formatNumber(r.delivered)}</TD>
                  <TD>{formatNumber(r.returnedToSender)}</TD>
                  <TD className={(r.rtoRate ?? 0) >= 30 ? "font-semibold text-alert" : ""}>
                    {r.rtoRate === null ? "—" : `${formatNumber(r.rtoRate)}%`}
                  </TD>
                  <TD>{formatMoney(r.courierFeesMinor, currency)}</TD>
                  <TD className={(r.grossProfitMinor ?? 0) < 0 ? "text-alert" : ""}>
                    {r.grossProfitMinor === null ? <UnknownAmount /> : formatMoney(r.grossProfitMinor, currency)}
                  </TD>
                </TR>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <OrderProfitTable range={range} />
    </div>
  );
}
