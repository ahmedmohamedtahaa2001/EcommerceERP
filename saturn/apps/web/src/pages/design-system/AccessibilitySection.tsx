import { useMemo, useState } from "react";

import { Card, CardHeader, Segmented } from "../../components/ui";
import { useLocale, useT } from "../../lib/i18n";
import { formatNumber } from "../../lib/format";
import { auditPairs, auditSeries, SERIES_MIN_DELTA_E } from "../../design-system/audit";
import { simulate } from "../../design-system/contrast";
import { SERIES } from "../../design-system/tokens/colors.dataviz";
import { hexIn, type ThemeName } from "../../design-system/themes";
import { Chip, Code, PassMark, SectionAnchor, useRatio } from "./parts";

type ResultFilter = "all" | "passing" | "failing";
type ThemeFilter = "both" | ThemeName;

export function AccessibilitySection() {
  const t = useT();
  const { locale } = useLocale();
  const ratio = useRatio();
  const pairs = useMemo(() => auditPairs(), []);
  const series = useMemo(() => auditSeries(), []);
  const [result, setResult] = useState<ResultFilter>("all");
  const [theme, setTheme] = useState<ThemeFilter>("both");

  const passing = pairs.filter((p) => p.aa).length;
  const aaa = pairs.filter((p) => p.aaa).length;
  const rows = pairs.filter(
    (p) => (theme === "both" || p.theme === theme) && (result === "all" || (result === "passing" ? p.aa : !p.aa)),
  );
  const deFmt = new Intl.NumberFormat(locale === "ar" ? "ar-EG" : "en-EG", { maximumFractionDigits: 1, minimumFractionDigits: 1 });

  return (
    <SectionAnchor id="a11y">
      <CardHeader id="a11y-title" eyebrow={t("ds.a11y.eyebrow")} title={t("ds.a11y.title")} hint={t("ds.a11y.hint")} className="mb-4" />

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-200 px-5 py-4">
          <p className="flex items-center gap-2 text-body2 font-semibold text-ink-900">
            <PassMark ok={passing === pairs.length} />
            {t("ds.a11y.summary", { pass: formatNumber(passing), total: formatNumber(pairs.length), aaa: formatNumber(aaa) })}
          </p>
          <div className="flex flex-wrap gap-2">
            <Segmented
              ariaLabel={t("ds.a11y.result")}
              value={result}
              onChange={setResult}
              options={[
                { value: "all", label: t("ds.filter.all") },
                { value: "passing", label: t("ds.filter.passing") },
                { value: "failing", label: t("ds.filter.failing") },
              ]}
            />
            <Segmented
              ariaLabel={t("ds.a11y.theme")}
              value={theme}
              onChange={setTheme}
              options={[
                { value: "both", label: t("ds.filter.bothThemes") },
                { value: "light", label: t("ds.theme.light") },
                { value: "dark", label: t("ds.theme.dark") },
              ]}
            />
          </div>
        </div>
        <div className="max-h-[36rem] overflow-auto">
          <table className="w-full min-w-[52rem] text-small">
            <thead className="sticky top-0 z-10 bg-surface-subtle text-caption text-ink-500 shadow-[0_1px_0_rgb(var(--color-ink-200))]">
              <tr>
                <th scope="col" className="px-5 py-2.5 text-start font-semibold">{t("ds.a11y.sample")}</th>
                {locale === "en" ? <th scope="col" className="px-4 py-2.5 text-start font-semibold">{t("ds.a11y.where")}</th> : null}
                <th scope="col" className="px-4 py-2.5 text-start font-semibold">{t("ds.a11y.fg")}</th>
                <th scope="col" className="px-4 py-2.5 text-start font-semibold">{t("ds.a11y.bg")}</th>
                <th scope="col" className="px-4 py-2.5 text-start font-semibold">{t("ds.contrast.ratio")}</th>
                <th scope="col" className="px-4 py-2.5 text-start font-semibold">{t("ds.a11y.kind")}</th>
                <th scope="col" className="px-4 py-2.5 text-start font-semibold">AA</th>
                <th scope="col" className="px-4 py-2.5 text-start font-semibold">AAA</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-5 py-8 text-center text-ink-500">
                    {t("ds.a11y.none")}
                  </td>
                </tr>
              ) : (
                rows.map((r) => (
                  <tr key={`${r.theme}-${r.fg}-${r.bg}-${r.where}`} className="border-t border-ink-200/70">
                    <td className="px-5 py-2">
                      <span className="flex items-center gap-2">
                        <span
                          className="grid h-8 w-14 place-items-center rounded-md text-body2 font-semibold shadow-[inset_0_0_0_1px_rgb(var(--color-ink-900)/0.1)]"
                          style={{ backgroundColor: r.bgHex, color: r.fgHex }}
                          aria-hidden="true"
                        >
                          {r.kind === "ui" ? <span className="h-1 w-8 rounded-pill" style={{ backgroundColor: r.fgHex }} /> : "Aa"}
                        </span>
                        <span className="text-caption text-ink-500">{t(r.theme === "light" ? "ds.theme.light" : "ds.theme.dark")}</span>
                      </span>
                    </td>
                    {locale === "en" ? <td className="px-4 py-2 text-ink-700">{r.where}</td> : null}
                    <td className="px-4 py-2">
                      <Code className="block text-ink-800">{r.fg}</Code>
                      <Code className="text-[11px] text-ink-500">{r.fgHex}</Code>
                    </td>
                    <td className="px-4 py-2">
                      <Code className="block text-ink-800">{r.bg}</Code>
                      <Code className="text-[11px] text-ink-500">{r.bgHex}</Code>
                    </td>
                    <td className="px-4 py-2 font-semibold tabular-nums text-ink-900">{ratio(r.ratio)}</td>
                    <td className="px-4 py-2 text-ink-600">{t(`ds.kind.${r.kind}`)}</td>
                    <td className="px-4 py-2"><PassMark ok={r.aa} /></td>
                    <td className="px-4 py-2"><PassMark ok={r.aaa} /></td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <Card className="mt-4 overflow-hidden">
        <div className="border-b border-ink-200 px-5 py-4">
          <h3 className="text-body1 font-semibold text-ink-900">{t("ds.cvd.title")}</h3>
          <p className="mt-0.5 text-small text-ink-500">{t("ds.cvd.hint", { min: formatNumber(SERIES_MIN_DELTA_E) })}</p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[44rem] text-small">
            <thead className="bg-surface-subtle text-caption text-ink-500">
              <tr>
                <th scope="col" className="px-5 py-2.5 text-start font-semibold">{t("ds.a11y.theme")}</th>
                <th scope="col" className="px-4 py-2.5 text-start font-semibold">{t("ds.cvd.vision")}</th>
                <th scope="col" className="px-4 py-2.5 text-start font-semibold">{t("ds.cvd.series")}</th>
                <th scope="col" className="px-4 py-2.5 text-start font-semibold">{t("ds.cvd.min")}</th>
                <th scope="col" className="px-4 py-2.5 text-start font-semibold">{t("ds.cvd.closest")}</th>
                <th scope="col" className="px-4 py-2.5 text-start font-semibold">{t("ds.a11y.result")}</th>
              </tr>
            </thead>
            <tbody>
              {series.map((s) => (
                <tr key={`${s.theme}-${s.vision}`} className="border-t border-ink-200/70">
                  <td className="px-5 py-2.5 text-ink-700">{t(s.theme === "light" ? "ds.theme.light" : "ds.theme.dark")}</td>
                  <td className="px-4 py-2.5 text-ink-800">{t(`ds.vision.${s.vision}`)}</td>
                  <td className="px-4 py-2.5">
                    <span
                      className="inline-flex gap-1 rounded-md p-1.5"
                      style={{ backgroundColor: hexIn(s.theme, "surface.default") }}
                    >
                      {SERIES.map((name) => (
                        <Chip key={name} hex={simulate(hexIn(s.theme, name), s.vision)} className="h-5 w-5 rounded" />
                      ))}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 font-semibold tabular-nums text-ink-900">{deFmt.format(s.minDeltaE)}</td>
                  <td className="px-4 py-2.5">
                    <Code className="text-ink-700">{s.closest.join(" / ")}</Code>
                  </td>
                  <td className="px-4 py-2.5"><PassMark ok={s.pass} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </SectionAnchor>
  );
}
