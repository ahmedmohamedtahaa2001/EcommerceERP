/**
 * Writes the colour system out of the TypeScript source: the CSS variables
 * (src/styles/tokens.css), the token reference and the accessibility audit
 * (docs/design/). Pure string builders; scripts/generate-color-tokens.ts
 * saves them and tokens-sync.test.ts fails when a saved file is stale.
 */
import { adjusted, families, FAMILIES, hexOf, palette, primitiveVar, SHADES, shadeRoles, type PrimitiveRef } from "./tokens/colors.primitives";
import { semanticVar } from "./tokens/colors.semantic";
import { components } from "./tokens/colors.components";
import { hexToRgb } from "./contrast";
import { THEMED_NAMES, themedTokens, themes, type ThemeName } from "./themes";
import { auditPairs, auditSeries, SERIES_MIN_DELTA_E } from "./audit";

const HEADER = "GENERATED from src/design-system by `pnpm --filter @saturn/web tokens`. Do not edit by hand.";

function themeBlock(theme: ThemeName): string[] {
  const lines: string[] = [];
  for (const name of THEMED_NAMES) {
    const ref = themedTokens[name]![theme];
    lines.push(`  ${semanticVar(name)}: var(${primitiveVar(ref)}); /* ${ref} ${hexOf(ref)} */`);
  }
  for (const [group, parts] of Object.entries(components)) {
    for (const [part, ref] of Object.entries(parts)) {
      lines.push(`  --cmp-${group}-${part.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}: var(${semanticVar(ref)});`);
    }
  }
  return lines;
}

export function generateCss(): string {
  const prim: string[] = [];
  for (const family of FAMILIES) {
    for (const shade of SHADES) {
      const ref = `${family}.${shade}` as PrimitiveRef;
      const hex = palette[family][shade];
      prim.push(`  ${primitiveVar(ref)}: ${hexToRgb(hex).join(" ")}; /* ${hex} */`);
    }
  }
  return [
    `/* ${HEADER}`,
    "   Every value is RGB channels, so Tailwind opacity modifiers work:",
    "   use rgb(var(--color-…)) or rgb(var(--color-…) / 0.5) in plain CSS. */",
    "",
    "/* 120 primitives: the same in every theme. Components never use these directly. */",
    ":root {",
    ...prim,
    "}",
    "",
    "/* Light theme (default). Also applies inside any [data-theme=\"light\"] element. */",
    ':root,\n[data-theme="light"] {',
    "  color-scheme: light;",
    "  --shadow-color: 21 21 21;",
    "  --shadow-strength: 1;",
    ...themeBlock("light"),
    "}",
    "",
    "/* Dark theme: designed separately, not an inversion (see themes/index.ts). */",
    '[data-theme="dark"] {',
    "  color-scheme: dark;",
    "  --shadow-color: 0 0 0;",
    "  --shadow-strength: 2.4;",
    ...themeBlock("dark"),
    "}",
    "",
  ].join("\n");
}

const pct = (n: number) => n.toFixed(2);

export function generateReference(): string {
  const out: string[] = [`<!-- ${HEADER} -->`, "", "# SATURN colour token reference", ""];
  out.push(
    "Three layers: **primitives** (12 families × 10 shades, `--c-<family>-<shade>`), **semantic** tokens (`--color-*`, one value per theme), and **component** tokens (`--cmp-*`, each pointing at a semantic token). Usage rules: `COLOR_USAGE_GUIDE.md`. Contrast results: `COLOR_ACCESSIBILITY_AUDIT.md`.",
    "",
    "## Primitives",
    "",
    `| Family | Role | ${SHADES.join(" | ")} |`,
    `| --- | --- | ${SHADES.map(() => "---").join(" | ")} |`,
  );
  for (const family of FAMILIES) {
    out.push(`| ${family} | ${families[family].role} | ${SHADES.map((s) => palette[family][s]).join(" | ")} |`);
  }
  out.push("", "Shade roles (defaults; each family's text and fill shades are listed in the usage guide):", "");
  for (const s of SHADES) out.push(`- **${s}**: ${shadeRoles[s]}`);
  out.push("", "### Adjusted from the brief", "");
  for (const a of adjusted) out.push(`- \`${a.ref}\` ${a.from} → **${a.to}**. ${a.why}`);
  out.push("", "## Semantic and chart tokens", "", "| Token | CSS variable | Light | Dark | Use | Avoid |", "| --- | --- | --- | --- | --- | --- |");
  for (const name of THEMED_NAMES) {
    const tk = themedTokens[name]!;
    out.push(
      `| \`${name}\` | \`${semanticVar(name)}\` | ${tk.light} ${themes.light[name]!.hex} | ${tk.dark} ${themes.dark[name]!.hex} | ${tk.use} | ${tk.avoid ?? ""} |`,
    );
  }
  out.push("", "## Component tokens", "", "| Component | Part | Variable | Semantic token |", "| --- | --- | --- | --- |");
  for (const [group, parts] of Object.entries(components)) {
    for (const [part, ref] of Object.entries(parts)) {
      out.push(`| ${group} | ${part} | \`--cmp-${group}-${part.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}\` | \`${ref}\` |`);
    }
  }
  out.push("");
  return out.join("\n");
}

export function generateAudit(): string {
  const res = auditPairs();
  const series = auditSeries();
  const failing = res.filter((r) => !r.aa);
  const out: string[] = [`<!-- ${HEADER} -->`, "", "# SATURN colour accessibility audit", ""];
  out.push(
    "Baseline WCAG 2.2 AA: text 4.5:1, large text 3:1, non-text (control borders, focus rings, icons, chart marks) 3:1. Every row is a pair the interface really draws, taken from the semantic tokens, checked in both themes. `src/design-system/contrast.test.ts` fails the build if any pair drops below AA.",
    "",
    `**Result:** ${res.length - failing.length} of ${res.length} pairs pass AA (${res.filter((r) => r.theme === "light" && r.aa).length}/${res.filter((r) => r.theme === "light").length} light, ${res.filter((r) => r.theme === "dark" && r.aa).length}/${res.filter((r) => r.theme === "dark").length} dark); ${res.filter((r) => r.aaa).length} also pass AAA.`,
    "",
    "## Failing pairs",
    "",
  );
  if (failing.length === 0) out.push("None.");
  else for (const f of failing) out.push(`- ${f.theme}: ${f.where} \`${f.fg}\` on \`${f.bg}\` = ${pct(f.ratio)}:1 (${f.kind})`);
  out.push("", "## Palette adjustments made", "");
  for (const a of adjusted) out.push(`- \`${a.ref}\` ${a.from} → ${a.to}: ${a.why}`);
  out.push(
    "- Usage rules instead of value changes: Gold text uses 700 (600 is 4.25:1 on its own tint); Amber text uses 700 (600 is 4.04:1 on white); Gold and Amber fills carry dark text (white on Gold-500 is 3.41:1, on Amber-500 2.76:1); Warm Neutral text starts at 800.",
    "",
  );
  for (const theme of ["light", "dark"] as const) {
    out.push(`## ${theme === "light" ? "Light" : "Dark"} theme pairs`, "", "| Where | Foreground | Background | Ratio | Kind | AA | AAA |", "| --- | --- | --- | --- | --- | --- | --- |");
    for (const r of res.filter((x) => x.theme === theme)) {
      out.push(
        `| ${r.where} | \`${r.fg}\` ${r.fgHex} | \`${r.bg}\` ${r.bgHex} | ${pct(r.ratio)} | ${r.kind} | ${r.aa ? "pass" : "**fail**"} | ${r.aaa === null ? "n/a" : r.aaa ? "pass" : "no"} |`,
      );
    }
    out.push("");
  }
  out.push(
    "## Chart series and colour blindness",
    "",
    `Smallest CIE76 ΔE between any two of the six series, simulated with Machado et al. (2009) at full severity. Target ≥ ${SERIES_MIN_DELTA_E}.`,
    "",
    "| Theme | Vision | Smallest ΔE | Closest pair | Result |",
    "| --- | --- | --- | --- | --- |",
  );
  for (const s of series) out.push(`| ${s.theme} | ${s.vision} | ${s.minDeltaE.toFixed(1)} | ${s.closest.join(" / ")} | ${s.pass ? "pass" : "**fail**"} |`);
  out.push(
    "",
    "## Rules that do not depend on contrast",
    "",
    "- Status is never colour alone: every badge has a word, banners have an icon, order stages have a label next to the dot.",
    "- Rose (negative trend) and Red (error) are never in the same chart; Red always comes with an icon.",
    "- The previous period is a dashed line, so it differs from the current one by pattern as well as colour.",
    "- Disabled controls are exempt from contrast but keep a 3:1 border so their shape stays visible.",
    "- Focus: a 2px outline in `action.focusRing` with 2px offset on every focusable element, 3:1 or better against both surfaces in both themes.",
    "",
  );
  return out.join("\n");
}
