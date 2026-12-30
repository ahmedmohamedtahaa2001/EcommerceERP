import { Link } from "react-router-dom";

import { AnimatedNumber, Card, Skeleton } from "../../components/ui";
import type { MoneyChain, MoneyChainLine } from "../../lib/api/finance";
import { formatMoney, formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";

const STEPS: ReadonlyArray<MoneyChainLine["key"]> = ["collected", "courier_fees", "refunds", "product_cost", "business_costs", "real_profit"];
const OUT = new Set<MoneyChainLine["key"]>(["courier_fees", "refunds", "product_cost", "business_costs"]);

/**
 * The Money page's focal panel: real profit for the period as one figure,
 * then how cash collected turns into it, as a waterfall: each cost takes its
 * share off what is left. Every bar is a line of the money chain
 * (`/v1/finance/money-chain`); nothing is estimated here.
 */
export function ProfitWaterfall({
  chain,
  loading,
  days,
}: {
  chain: MoneyChain | undefined;
  loading: boolean;
  days: number;
}) {
  const t = useT();
  const currency = chain?.currency ?? "EGP";
  const amount = (key: MoneyChainLine["key"]) => Math.abs(chain?.lines.find((l) => l.key === key)?.amountMinor ?? 0);
  const known = (key: MoneyChainLine["key"]) => (chain?.lines.find((l) => l.key === key)?.amountMinor ?? null) !== null;
  const profitKnown = known("real_profit");
  const profit = chain?.lines.find((l) => l.key === "real_profit")?.amountMinor ?? 0;
  const collected = amount("collected");
  const scale = Math.max(collected, Math.abs(profit), 1);

  // Running total from collected downwards, for the waterfall offsets.
  let left = collected;
  const bars = STEPS.map((key) => {
    if (key === "collected") return { key, start: 0, width: collected / scale, value: collected, out: false };
    if (key === "real_profit") return { key, start: 0, width: Math.max(profit, 0) / scale, value: profit, out: false };
    const v = amount(key);
    left -= v;
    return { key, start: Math.max(left, 0) / scale, width: v / scale, value: v, out: OUT.has(key) };
  });
  const missing = chain?.linesMissingCost ?? 0;
  const waiting = chain?.deliveredNotSettled ?? 0;

  return (
    <Card variant="hero" className="rise flex w-full flex-col overflow-hidden">
      <div className="hero-surface border-b border-ink-200/70 px-5 pb-5 pt-5 sm:px-6">
        <h2 className="eyebrow">{t(waiting > 0 ? "money.hero.eyebrow_partial" : "money.hero.eyebrow", { days: formatNumber(days) })}</h2>
        {loading || !chain ? (
          <Skeleton className="mt-3 h-10 w-56" />
        ) : !profitKnown ? (
          <>
            <p className="figure mt-2 text-heading3 text-ink-900 sm:text-display">{t("money.unknown")}</p>
            {chain.profitBeforeMissingCostsMinor !== null ? (
              <p className="mt-1 text-small text-ink-700">
                {t("money.warn.beforeMissing", { amount: formatMoney(chain.profitBeforeMissingCostsMinor, currency) })}
              </p>
            ) : null}
          </>
        ) : (
          <p className={`figure mt-2 text-heading3 sm:text-display ${profit < 0 ? "text-alert-dark" : "text-ink-900"}`} dir="ltr">
            <AnimatedNumber value={profit} format={(v) => formatMoney(v, currency)} />
          </p>
        )}
        {waiting > 0 ? <p className="mt-2 text-small text-warning-dark">{t("money.hero.partial", { n: formatNumber(waiting) })}</p> : null}
        <p className="mt-2 text-small text-ink-600">
          {missing > 0 ? (
            <span className="inline-flex flex-wrap items-center gap-1.5 text-warning-dark">
              <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-warning" />
              {t("money.warn.missingCost", { n: formatNumber(missing), of: formatNumber(chain?.deliveredLines ?? 0) })}{" "}
              <Link className="font-medium text-primary underline-offset-2 hover:underline" to="/finance/costs">
                {t("money.warn.addCosts")}
              </Link>
            </span>
          ) : (
            t("money.hero.after")
          )}
        </p>
      </div>
      <div className="flex flex-1 flex-col px-5 py-5 sm:px-6">
        <h3 className="mb-4 text-small font-medium text-ink-700">{t("money.hero.how")}</h3>
        {loading || !chain ? (
          <Skeleton className="h-40 w-full" />
        ) : collected === 0 ? (
          <p className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-ink-200 px-4 py-6 text-center text-body2 text-ink-600">
            {t("money.hero.noCollected")}
          </p>
        ) : (
          <ol className="flex flex-1 flex-col justify-around gap-3">
            {bars.map((bar) => (
              <li key={bar.key} className="grid grid-cols-[minmax(7rem,9rem)_minmax(0,1fr)_auto] items-center gap-3">
                <span className={`truncate text-small ${bar.key === "real_profit" ? "font-semibold text-ink-900" : "text-ink-700"}`}>
                  {t(`money.line.${bar.key}`)}
                </span>
                <span className="relative h-5 rounded-md bg-ink-100/80" aria-hidden="true">
                  <span
                    className={`absolute inset-y-0 origin-[inline-start] animate-area-in rounded-md ${
                      bar.key === "real_profit" ? "bg-primary" : bar.out ? "bg-alert/75" : "bg-primary/35"
                    }`}
                    style={{ insetInlineStart: `${bar.start * 100}%`, width: `${Math.max(bar.width * 100, bar.value !== 0 ? 0.8 : 0)}%` }}
                  />
                </span>
                <span
                  className={`text-end text-small tabular-nums ${bar.key === "real_profit" ? "font-semibold text-ink-900" : bar.out && bar.value > 0 ? "text-alert-dark" : bar.value === 0 ? "text-ink-500" : "text-ink-800"}`}
                  dir="ltr"
                >
                  {known(bar.key) ? `${bar.out && bar.value > 0 ? "−" : ""}${formatMoney(bar.value, currency)}` : t("money.unknown")}
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </Card>
  );
}
