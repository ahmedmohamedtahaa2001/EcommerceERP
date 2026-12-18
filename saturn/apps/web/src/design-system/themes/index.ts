/**
 * Light and dark themes: every semantic and chart token resolved to a
 * primitive. Both are designed on their own (see colors.semantic.ts):
 * the dark theme lifts brand and status colours to their 200–300 shades,
 * uses deep neutrals for surfaces (canvas #20201F, panels #2D2D2D, menus
 * #383835) and softens text to #E8E8E5 rather than inverting the light one.
 */
import { hexOf, type PrimitiveRef } from "../tokens/colors.primitives";
import { semantic, type SemanticToken } from "../tokens/colors.semantic";
import { dataviz } from "../tokens/colors.dataviz";

export type ThemeName = "light" | "dark";
export const THEMES: readonly ThemeName[] = ["light", "dark"];

/** Every themed token (semantic + chart), in a stable order. */
export const themedTokens: Readonly<Record<string, SemanticToken>> = { ...semantic, ...dataviz };
export const THEMED_NAMES = Object.keys(themedTokens);

export interface ResolvedToken {
  ref: PrimitiveRef;
  hex: string;
}

function build(theme: ThemeName): Readonly<Record<string, ResolvedToken>> {
  const out: Record<string, ResolvedToken> = {};
  for (const [name, token] of Object.entries(themedTokens)) {
    const ref = token[theme];
    out[name] = { ref, hex: hexOf(ref) };
  }
  return out;
}

export const lightTheme = build("light");
export const darkTheme = build("dark");
export const themes: Readonly<Record<ThemeName, Readonly<Record<string, ResolvedToken>>>> = {
  light: lightTheme,
  dark: darkTheme,
};

export function hexIn(theme: ThemeName, name: string): string {
  const token = themes[theme][name];
  if (!token) throw new Error(`Unknown colour token: ${name}`);
  return token.hex;
}
