import { useState } from "react";

import { PageHeader } from "../../components/ui";
import { useLocale, useT } from "../../lib/i18n";
import { AccessibilitySection } from "./AccessibilitySection";
import { ComponentPreview } from "./ComponentPreview";
import { PaletteSection, type ShadeChoice } from "./PaletteSection";
import { SemanticMap } from "./SemanticMap";
import { ShadeExplorer } from "./ShadeExplorer";

const SECTIONS = [
  { id: "palette", key: "ds.nav.palette" },
  { id: "shades", key: "ds.nav.shades" },
  { id: "semantic", key: "ds.nav.semantic" },
  { id: "components", key: "ds.nav.components" },
  { id: "a11y", key: "ds.nav.a11y" },
] as const;

/**
 * /design/colors: the SATURN colour system, read live from src/design-system
 * (the same source that generates the CSS variables). Read-only; every
 * signed-in person can open it.
 */
export function ColorExplorerPage() {
  const t = useT();
  const { locale } = useLocale();
  const letters = locale === "ar" ? ["أ", "ب", "ج", "د", "هـ"] : ["A", "B", "C", "D", "E"];
  const [choice, setChoice] = useState<ShadeChoice>({ family: "primaryGreen", shade: 500 });

  return (
    <div className="mx-auto max-w-wide">
      <PageHeader eyebrow={t("ds.eyebrow")} title={t("ds.title")} description={t("ds.description")} />

      <nav
        aria-label={t("ds.sections")}
        className="-mx-1 mt-4 overflow-x-auto px-1 py-2"
      >
        <ol className="flex w-max gap-1.5">
          {SECTIONS.map((s, i) => (
            <li key={s.id}>
              <a
                href={`#${s.id}`}
                className="inline-flex items-center gap-2 whitespace-nowrap rounded-pill bg-surface px-3 py-1.5 text-small font-medium text-ink-700 shadow-sm transition-colors hover:bg-surface-selected hover:text-primary-dark"
              >
                <span className="grid h-5 w-5 place-items-center rounded-full bg-ink-100 text-caption font-semibold text-ink-600" aria-hidden="true">
                  {letters[i]}
                </span>
                {t(s.key)}
              </a>
            </li>
          ))}
        </ol>
      </nav>

      <div className="mt-6 grid grid-cols-12 gap-x-5 gap-y-10">
        <PaletteSection selected={choice} onSelect={setChoice} />
        <ShadeExplorer value={choice} onChange={setChoice} />
        <SemanticMap />
        <ComponentPreview />
        <AccessibilitySection />
      </div>
    </div>
  );
}
