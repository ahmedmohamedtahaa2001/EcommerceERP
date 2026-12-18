/**
 * Contrast audit of the real token pairs in both themes, plus chart series
 * distinguishability under colour-blindness simulation. Pure: the tests
 * assert on it, the Colour Explorer shows it and the generator writes it to
 * docs/design/COLOR_ACCESSIBILITY_AUDIT.md.
 */
import { contrast, grade, minDistance, VISIONS, type PairKind, type Vision } from "./contrast";
import { pairs } from "./tokens/colors.semantic";
import { SERIES } from "./tokens/colors.dataviz";
import { hexIn, THEMES, type ThemeName } from "./themes";

export interface PairResult {
  theme: ThemeName;
  fg: string;
  bg: string;
  fgHex: string;
  bgHex: string;
  kind: PairKind;
  where: string;
  ratio: number;
  aa: boolean;
  aaa: boolean | null;
}

export function auditPairs(): PairResult[] {
  const out: PairResult[] = [];
  for (const theme of THEMES) {
    for (const p of pairs) {
      const fgHex = hexIn(theme, p.fg);
      const bgHex = hexIn(theme, p.bg);
      const ratio = contrast(fgHex, bgHex);
      out.push({ theme, fg: p.fg, bg: p.bg, fgHex, bgHex, kind: p.kind, where: p.where, ratio, ...grade(ratio, p.kind) });
    }
  }
  return out;
}

/** Smallest ΔE between neighbouring-or-not series; 12 keeps lines apart at a glance. */
export const SERIES_MIN_DELTA_E = 12;

export interface SeriesResult {
  theme: ThemeName;
  vision: Vision;
  minDeltaE: number;
  closest: [string, string];
  pass: boolean;
}

export function auditSeries(): SeriesResult[] {
  const out: SeriesResult[] = [];
  for (const theme of THEMES) {
    const hexes = SERIES.map((s) => hexIn(theme, s));
    for (const vision of VISIONS) {
      const { value, pair } = minDistance(hexes, vision);
      out.push({
        theme,
        vision,
        minDeltaE: value,
        closest: [SERIES[pair[0]]!, SERIES[pair[1]]!],
        pass: value >= SERIES_MIN_DELTA_E,
      });
    }
  }
  return out;
}
