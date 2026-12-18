/**
 * Colour maths for the design system: WCAG 2.2 contrast, colour-blindness
 * simulation and perceptual distance. Pure; used by the token tests, the
 * generated audit report and the Colour Explorer.
 */

export type Rgb = readonly [number, number, number];

export function hexToRgb(hex: string): Rgb {
  const h = hex.replace("#", "");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

export function rgbToHex([r, g, b]: Rgb): string {
  const to = (v: number) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0");
  return `#${to(r)}${to(g)}${to(b)}`.toUpperCase();
}

const toLinear = (c: number) => {
  const s = c / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (c: number) => {
  const s = c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
  return s * 255;
};

/** WCAG relative luminance. */
export function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map(toLinear) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio, 1–21. */
export function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** What a pair is used for decides the threshold it must meet. */
export type PairKind = "text" | "large-text" | "ui";

export const THRESHOLD: Readonly<Record<PairKind, { aa: number; aaa: number | null }>> = {
  text: { aa: 4.5, aaa: 7 },
  "large-text": { aa: 3, aaa: 4.5 },
  // Non-text contrast (1.4.11): borders of controls, focus rings, icons, chart marks.
  ui: { aa: 3, aaa: null },
};

export function grade(ratio: number, kind: PairKind): { aa: boolean; aaa: boolean | null } {
  const t = THRESHOLD[kind];
  return { aa: ratio >= t.aa, aaa: t.aaa === null ? null : ratio >= t.aaa };
}

/** Blend a colour with alpha over a background (for translucent tokens). */
export function over(fg: string, alpha: number, bg: string): string {
  const f = hexToRgb(fg);
  const b = hexToRgb(bg);
  return rgbToHex([0, 1, 2].map((i) => f[i]! * alpha + b[i]! * (1 - alpha)) as unknown as Rgb);
}

// Machado, Oliveira & Fernandes (2009), severity 1.0, applied in linear RGB.
const CVD = {
  protanopia: [
    [0.152286, 1.052583, -0.204868],
    [0.114503, 0.786281, 0.099216],
    [-0.003882, -0.048116, 1.051998],
  ],
  deuteranopia: [
    [0.367322, 0.860646, -0.227968],
    [0.280085, 0.672501, 0.047413],
    [-0.01182, 0.04294, 0.968881],
  ],
  tritanopia: [
    [1.255528, -0.076749, -0.178779],
    [-0.078411, 0.930809, 0.147602],
    [0.004733, 0.691367, 0.3039],
  ],
} as const;

export type Vision = "normal" | keyof typeof CVD;
export const VISIONS: readonly Vision[] = ["normal", "protanopia", "deuteranopia", "tritanopia"];

export function simulate(hex: string, vision: Vision): string {
  if (vision === "normal") return hex.toUpperCase();
  const lin = hexToRgb(hex).map(toLinear);
  const m = CVD[vision];
  const out = m.map((row) => row[0] * lin[0]! + row[1] * lin[1]! + row[2] * lin[2]!);
  return rgbToHex(out.map((c) => fromLinear(Math.min(1, Math.max(0, c)))) as unknown as Rgb);
}

function toLab(hex: string): [number, number, number] {
  const [r, g, b] = hexToRgb(hex).map(toLinear) as [number, number, number];
  const x = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047;
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

/** CIE76 ΔE between two colours (≈2.3 is a just-noticeable difference). */
export function deltaE(a: string, b: string): number {
  const p = toLab(a);
  const q = toLab(b);
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

/** Smallest ΔE between any two colours of a set, as seen with a given vision. */
export function minDistance(colors: readonly string[], vision: Vision): { value: number; pair: [number, number] } {
  let best = { value: Infinity, pair: [0, 0] as [number, number] };
  for (let i = 0; i < colors.length; i++) {
    for (let j = i + 1; j < colors.length; j++) {
      const d = deltaE(simulate(colors[i]!, vision), simulate(colors[j]!, vision));
      if (d < best.value) best = { value: d, pair: [i, j] };
    }
  }
  return best;
}
