import { useT } from "../../lib/i18n";
import { ChartsSection } from "./ChartsSection";
import { KpiSection, visibleKpiCards } from "./KpiSection";
import { ProductPerformanceSection } from "./ProductPerformanceSection";
import { Link } from "react-router-dom";
import { PageHeader } from "../../components/ui";
import type { KpiSources } from "./hooks";

/**
 * Presentational analytics view (no queries here — see AnalyticsPage).
 * Everything shown is real computed data or an explicitly gold "قريباً"
 * roadmap card; fake charts and fake numbers are forbidden.
 */

export function AnalyticsView({ sources }: { sources: KpiSources }) {
  const t = useT();
  const showKpis = visibleKpiCards(sources) > 0;
  const showCharts =
    sources.exceptions.state !== "hidden" ||
    sources.products.state !== "hidden";

  return (
    <div className="flex flex-col gap-8">
      <PageHeader
        title={t("analytics.title")}
        description={t("analytics.description")}
      />
      {showKpis && (
        <section
          aria-labelledby="analytics-real-kpis"
          className="flex flex-col gap-3"
        >
          <h2
            id="analytics-real-kpis"
            className="text-subtitle1 font-semibold text-ink-900"
          >
            {t("analytics.section.realKpis")}
          </h2>
          <KpiSection sources={sources} />
        </section>
      )}

      <ProductPerformanceSection />

      {showCharts && (
        <section
          aria-labelledby="analytics-charts"
          className="flex flex-col gap-3"
        >
          <h2
            id="analytics-charts"
            className="text-subtitle1 font-semibold text-ink-900"
          >
            {t("analytics.section.charts")}
          </h2>
          <ChartsSection
            exceptionStats={
              sources.exceptions.state === "hidden"
                ? null
                : sources.exceptions.stats
            }
            productStats={
              sources.products.state === "hidden"
                ? null
                : sources.products.stats
            }
          />
        </section>
      )}

      <section
        aria-labelledby="analytics-more"
        className="flex flex-col gap-4 rounded-lg bg-surface p-5 shadow-sm md:flex-row md:items-center md:justify-between"
      >
        <div className="min-w-0">
          <h2
            id="analytics-more"
            className="text-subtitle1 font-semibold text-ink-900"
          >
            {t("analytics.more.title")}
          </h2>
          <p className="mt-1 text-body2 text-ink-600">
            {t("analytics.more.description")}
          </p>
        </div>
        <Link
          to="/reports"
          className="inline-flex h-10 shrink-0 items-center justify-center self-start rounded-pill border border-ink-400 px-5 text-body2 font-semibold text-ink-900 transition-colors hover:border-ink-900 md:self-auto"
        >
          {t("analytics.more.link")}
        </Link>
      </section>
    </div>
  );
}
