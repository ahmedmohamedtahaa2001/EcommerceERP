import { Card, CardHeader } from "../../components/ui";
import { useLocale, useT } from "../../lib/i18n";
import { formatNumber } from "../../lib/format";
import { semanticVar } from "../../design-system/tokens/colors.semantic";
import { THEMED_NAMES, themedTokens, themes } from "../../design-system/themes";
import { Chip, Code, SectionAnchor } from "./parts";

const GROUPS = ["action", "surface", "text", "border", "status", "feature", "trend", "shell", "ink", "chart"] as const;

export function SemanticMap() {
  const t = useT();
  const { locale } = useLocale();
  // The 'use' notes are written for engineers in English; Arabic readers get the values only.
  const showUse = locale === "en";

  return (
    <SectionAnchor id="semantic">
      <CardHeader
        id="semantic-title"
        eyebrow={t("ds.semantic.eyebrow")}
        title={t("ds.semantic.title")}
        hint={t("ds.semantic.hint")}
        className="mb-4"
      />
      <div className="flex flex-col gap-3">
        {GROUPS.map((group, gi) => {
          const names = THEMED_NAMES.filter((n) => n.split(".")[0] === group);
          return (
            <Card key={group} className="overflow-hidden">
              <details open={gi < 2} className="group/details">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-3.5 hover:bg-surface-hover [&::-webkit-details-marker]:hidden">
                  <span className="flex items-center gap-3">
                    <span className="flex -space-x-1 rtl:space-x-reverse" aria-hidden="true">
                      {names.slice(0, 5).map((n) => (
                        <Chip key={n} hex={themes.light[n]!.hex} className="h-4 w-4 rounded-full ring-2 ring-surface" />
                      ))}
                    </span>
                    <span className="text-body2 font-semibold text-ink-900">{t(`ds.group.${group}`)}</span>
                    <span className="text-caption text-ink-500">{t("ds.semantic.count", { n: formatNumber(names.length) })}</span>
                  </span>
                  <svg
                    width="16"
                    height="16"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    aria-hidden="true"
                    className="text-ink-500 transition-transform group-open/details:rotate-180"
                  >
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </summary>
                <div className="overflow-x-auto border-t border-ink-200">
                  <table className="w-full min-w-[46rem] text-small">
                    <thead className="bg-surface-subtle text-caption text-ink-500">
                      <tr>
                        <th scope="col" className="px-5 py-2 text-start font-semibold">{t("ds.semantic.token")}</th>
                        <th scope="col" className="px-4 py-2 text-start font-semibold">{t("ds.theme.light")}</th>
                        <th scope="col" className="px-4 py-2 text-start font-semibold">{t("ds.theme.dark")}</th>
                        {showUse ? <th scope="col" className="px-4 py-2 text-start font-semibold">{t("ds.semantic.use")}</th> : null}
                      </tr>
                    </thead>
                    <tbody>
                      {names.map((name) => {
                        const light = themes.light[name]!;
                        const dark = themes.dark[name]!;
                        return (
                          <tr key={name} className="border-t border-ink-200/70 align-top">
                            <th scope="row" className="px-5 py-2.5 text-start font-normal">
                              <Code className="block font-semibold text-ink-900">{name}</Code>
                              <Code className="block text-[11px] text-ink-500">{semanticVar(name)}</Code>
                            </th>
                            {[light, dark].map((v, i) => (
                              <td key={i} className="px-4 py-2.5">
                                <span className="flex items-center gap-2">
                                  <Chip hex={v.hex} className="h-6 w-6 rounded-md" />
                                  <span className="min-w-0">
                                    <Code className="block text-ink-800">{v.ref}</Code>
                                    <Code className="block text-[11px] text-ink-500">{v.hex}</Code>
                                  </span>
                                </span>
                              </td>
                            ))}
                            {showUse ? (
                              <td className="max-w-[22rem] px-4 py-2.5 text-ink-600">{themedTokens[name]!.use}</td>
                            ) : null}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </details>
            </Card>
          );
        })}
      </div>
    </SectionAnchor>
  );
}
