import { Card, CardHeader, Tag, useToast } from "../../components/ui";
import { useT } from "../../lib/i18n";
import { formatNumber } from "../../lib/format";
import {
  adjusted,
  families,
  FAMILIES,
  palette,
  primitiveVar,
  SHADES,
  type Family,
  type PrimitiveRef,
  type Shade,
} from "../../design-system/tokens/colors.primitives";
import { Code, SectionAnchor } from "./parts";

export interface ShadeChoice {
  family: Family;
  shade: Shade;
}

const ROLE_TONE = { brand: "primary", functional: "info", neutral: "neutral" } as const;

export function PaletteSection({ selected, onSelect }: { selected: ShadeChoice; onSelect: (c: ShadeChoice) => void }) {
  const t = useT();
  const { showToast } = useToast();

  async function pick(family: Family, shade: Shade) {
    onSelect({ family, shade });
    const hex = palette[family][shade];
    try {
      await navigator.clipboard.writeText(hex);
      showToast("success", t("ds.copied", { hex }), { ambient: true });
    } catch {
      showToast("info", t("ds.copyFailed", { hex }), { ambient: true });
    }
  }

  return (
    <SectionAnchor id="palette">
      <CardHeader
        id="palette-title"
        eyebrow={t("ds.palette.eyebrow")}
        title={t("ds.palette.title")}
        hint={t("ds.palette.hint")}
        className="mb-4"
      />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {FAMILIES.map((family, i) => {
          const meta = families[family];
          return (
            <Card key={family} className="rise min-w-0 p-5" style={{ ["--i" as string]: Math.min(i, 6) }}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="text-body1 font-semibold text-ink-900">{t(`ds.family.${family}`)}</h3>
                  <p className="mt-0.5 text-small text-ink-500">{t(`ds.purpose.${family}`)}</p>
                </div>
                <Tag tone={ROLE_TONE[meta.role]}>{t(`ds.role.${meta.role}`)}</Tag>
              </div>
              <ul className="mt-4 grid grid-cols-5 gap-x-2 gap-y-3">
                {SHADES.map((shade) => {
                  const hex = palette[family][shade];
                  const ref = `${family}.${shade}` as PrimitiveRef;
                  const change = adjusted.find((a) => a.ref === ref);
                  const isSelected = selected.family === family && selected.shade === shade;
                  return (
                    <li key={shade} className="min-w-0">
                      <button
                        type="button"
                        onClick={() => void pick(family, shade)}
                        aria-label={t("ds.swatchLabel", { family: t(`ds.family.${family}`), shade: formatNumber(shade), hex })}
                        aria-pressed={isSelected}
                        className={`press group block w-full rounded-md text-start outline-none transition-transform focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 ${
                          isSelected ? "ring-2 ring-primary ring-offset-2 ring-offset-surface" : ""
                        }`}
                      >
                        <span
                          className="block h-12 rounded-md shadow-[inset_0_0_0_1px_rgb(var(--color-ink-900)/0.08)] transition-transform group-hover:-translate-y-0.5"
                          style={{ backgroundColor: hex }}
                        />
                        <span className="mt-1.5 flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-1">
                          <span className="text-caption font-semibold tabular-nums text-ink-900">{formatNumber(shade)}</span>
                          <Code className="truncate text-[11px] text-ink-500">{hex}</Code>
                        </span>
                        <span className="hidden truncate sm:block" title={primitiveVar(ref)}>
                          <Code className="text-[10.5px] text-ink-500">{primitiveVar(ref)}</Code>
                        </span>
                      </button>
                      {change ? (
                        <p className="mt-1 text-[11px] leading-tight text-warning-dark">
                          {t("ds.adjusted", { from: change.from })}
                        </p>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </Card>
          );
        })}
      </div>
    </SectionAnchor>
  );
}
