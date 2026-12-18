import { useState } from "react";

import { Card, CardHeader, Segmented, Select } from "../../components/ui";
import { useT } from "../../lib/i18n";
import { formatNumber } from "../../lib/format";
import { contrast, grade, hexToRgb } from "../../design-system/contrast";
import {
  families,
  FAMILIES,
  palette,
  primitiveVar,
  SHADES,
  type Family,
  type PrimitiveRef,
  type Shade,
} from "../../design-system/tokens/colors.primitives";
import { hexIn, type ThemeName } from "../../design-system/themes";
import type { ShadeChoice } from "./PaletteSection";
import { Chip, Code, PassMark, SectionAnchor, useRatio } from "./parts";

export function ShadeExplorer({ value, onChange }: { value: ShadeChoice; onChange: (c: ShadeChoice) => void }) {
  const t = useT();
  const ratio = useRatio();
  const [theme, setTheme] = useState<ThemeName>("light");
  const { family, shade } = value;
  const hex = palette[family][shade];
  const ref = `${family}.${shade}` as PrimitiveRef;
  const meta = families[family];
  const textShade = theme === "light" ? meta.textLight : meta.textDark;

  const backgrounds: Array<{ key: string; hex: string }> =
    theme === "light"
      ? [
          { key: "ds.bg.white", hex: hexIn("light", "surface.default") },
          { key: "ds.bg.canvas", hex: hexIn("light", "surface.canvas") },
          { key: "ds.bg.own50", hex: palette[family][50] },
        ]
      : [
          { key: "ds.bg.darkSurface", hex: hexIn("dark", "surface.default") },
          { key: "ds.bg.darkCanvas", hex: hexIn("dark", "surface.canvas") },
          { key: "ds.bg.own900", hex: palette[family][900] },
        ];
  const stage = theme === "light" ? hexIn("light", "surface.canvas") : hexIn("dark", "surface.canvas");
  const stageText = theme === "light" ? hexIn("light", "text.primary") : hexIn("dark", "text.primary");

  return (
    <SectionAnchor id="shades">
      <Card variant="hero" className="p-5 sm:p-6">
        <CardHeader
          id="shades-title"
          eyebrow={t("ds.shades.eyebrow")}
          title={t("ds.shades.title")}
          hint={t("ds.shades.hint")}
        />
        <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Select
            label={t("ds.shades.family")}
            value={family}
            onChange={(e) => onChange({ family: e.target.value as Family, shade })}
            options={FAMILIES.map((f) => ({ value: f, label: t(`ds.family.${f}`) }))}
          />
          <Select
            label={t("ds.shades.shade")}
            value={String(shade)}
            onChange={(e) => onChange({ family, shade: Number(e.target.value) as Shade })}
            options={SHADES.map((s) => ({ value: String(s), label: formatNumber(s) }))}
          />
          <div className="flex flex-col gap-1">
            <span className="text-body2 font-semibold text-ink-800">{t("ds.shades.theme")}</span>
            <Segmented
              ariaLabel={t("ds.shades.theme")}
              value={theme}
              onChange={setTheme}
              options={[
                { value: "light", label: t("ds.theme.light") },
                { value: "dark", label: t("ds.theme.dark") },
              ]}
            />
          </div>
        </div>

        <div className="mt-6 grid grid-cols-12 gap-5">
          <div className="col-span-12 lg:col-span-5">
            <div
              className="flex h-48 flex-col justify-between rounded-lg p-4 shadow-[inset_0_0_0_1px_rgb(var(--color-ink-900)/0.08)]"
              style={{ backgroundColor: stage, color: stageText }}
            >
              <span className="text-caption font-medium opacity-80">
                {t("ds.shades.thisTheme", { theme: t(`ds.theme.${theme}`) })}
              </span>
              <span className="flex items-end gap-4">
                <span className="h-24 w-24 rounded-lg shadow-md" style={{ backgroundColor: hex }} aria-hidden="true" />
                <span className="text-heading5 font-semibold" style={{ color: hex }}>
                  Aa
                </span>
              </span>
            </div>
            <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-small">
              <dt className="text-ink-500">{t("ds.shades.hex")}</dt>
              <dd>
                <Code className="text-ink-900">{hex}</Code>
              </dd>
              <dt className="text-ink-500">{t("ds.shades.rgb")}</dt>
              <dd>
                <Code className="text-ink-900">{hexToRgb(hex).join(", ")}</Code>
              </dd>
              <dt className="text-ink-500">{t("ds.shades.token")}</dt>
              <dd className="min-w-0 break-all">
                <Code className="text-ink-900">{primitiveVar(ref)}</Code>
              </dd>
              <dt className="text-ink-500">{t("ds.shades.role")}</dt>
              <dd className="text-ink-800">
                {t(`ds.shadeRole.${shade}`)}
                <span className="mt-1 block text-ink-500">{t("ds.shades.textShade", { shade: formatNumber(textShade) })}</span>
                <span className="block text-ink-500">
                  {t("ds.shades.fill", { shade: formatNumber(meta.fill), on: t(`ds.onFill.${meta.onFill}`) })}
                </span>
              </dd>
            </dl>
          </div>

          <div className="col-span-12 min-w-0 lg:col-span-7">
            <div className="overflow-x-auto rounded-lg shadow-sm">
              <table className="w-full min-w-[34rem] text-start text-small">
                <thead className="bg-surface-subtle text-caption text-ink-500">
                  <tr>
                    <th scope="col" className="px-4 py-2.5 text-start font-semibold">{t("ds.contrast.against")}</th>
                    <th scope="col" className="px-4 py-2.5 text-start font-semibold">{t("ds.contrast.ratio")}</th>
                    <th scope="col" className="px-4 py-2.5 text-start font-semibold">{t("ds.contrast.normal")}</th>
                    <th scope="col" className="px-4 py-2.5 text-start font-semibold">{t("ds.contrast.large")}</th>
                  </tr>
                </thead>
                <tbody className="bg-surface">
                  {backgrounds.map((bg) => {
                    const r = contrast(hex, bg.hex);
                    const normal = grade(r, "text");
                    const large = grade(r, "large-text");
                    return (
                      <tr key={bg.key} className="border-t border-ink-200">
                        <th scope="row" className="px-4 py-3 text-start font-normal">
                          <span className="flex items-center gap-2.5">
                            <span
                              className="grid h-9 w-12 shrink-0 place-items-center rounded-md text-body2 font-semibold shadow-[inset_0_0_0_1px_rgb(var(--color-ink-900)/0.1)]"
                              style={{ backgroundColor: bg.hex, color: hex }}
                              aria-hidden="true"
                            >
                              Aa
                            </span>
                            <span className="min-w-0">
                              <span className="block text-ink-800">{t(bg.key)}</span>
                              <Code className="text-[11px] text-ink-500">{bg.hex}</Code>
                            </span>
                          </span>
                        </th>
                        <td className="px-4 py-3 font-semibold tabular-nums text-ink-900">{ratio(r)}</td>
                        <td className="px-4 py-3">
                          <span className="flex flex-col gap-1">
                            <span className="flex items-center gap-1.5"><span className="w-8 text-caption text-ink-500">AA</span><PassMark ok={normal.aa} /></span>
                            <span className="flex items-center gap-1.5"><span className="w-8 text-caption text-ink-500">AAA</span><PassMark ok={normal.aaa} /></span>
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <span className="flex flex-col gap-1">
                            <span className="flex items-center gap-1.5"><span className="w-8 text-caption text-ink-500">AA</span><PassMark ok={large.aa} /></span>
                            <span className="flex items-center gap-1.5"><span className="w-8 text-caption text-ink-500">AAA</span><PassMark ok={large.aaa} /></span>
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="mt-4 flex flex-wrap gap-1.5" aria-hidden="true">
              {SHADES.map((s) => (
                <Chip key={s} hex={palette[family][s]} className={`h-3 flex-1 ${s === shade ? "outline outline-2 outline-offset-1 outline-primary" : ""}`} />
              ))}
            </div>
          </div>
        </div>
      </Card>
    </SectionAnchor>
  );
}
