/**
 * The six accent hues (design-system tokens accent.*) as complete Tailwind
 * class names, so the build keeps every one. `text` and `tint` pass WCAG AA
 * together and on any surface, in both themes (src/design-system pairs).
 */
export type Hue = "green" | "blue" | "violet" | "teal" | "amber" | "rose";

export const HUES: readonly Hue[] = ["green", "blue", "violet", "teal", "amber", "rose"];

export interface HueClasses {
  /** Text and icons in the hue. */
  text: string;
  /** The hue's tint as a background. */
  tint: string;
  /** A border in the hue. */
  border: string;
  /** A ring in the hue (selected outlines). */
  ring: string;
  /** A solid dot or bar. */
  solid: string;
}

export const HUE: Record<Hue, HueClasses> = {
  green: { text: "text-hue-green", tint: "bg-hue-green-subtle", border: "border-hue-green", ring: "ring-hue-green/45", solid: "bg-hue-green" },
  blue: { text: "text-hue-blue", tint: "bg-hue-blue-subtle", border: "border-hue-blue", ring: "ring-hue-blue/45", solid: "bg-hue-blue" },
  violet: { text: "text-hue-violet", tint: "bg-hue-violet-subtle", border: "border-hue-violet", ring: "ring-hue-violet/45", solid: "bg-hue-violet" },
  teal: { text: "text-hue-teal", tint: "bg-hue-teal-subtle", border: "border-hue-teal", ring: "ring-hue-teal/45", solid: "bg-hue-teal" },
  amber: { text: "text-hue-amber", tint: "bg-hue-amber-subtle", border: "border-hue-amber", ring: "ring-hue-amber/45", solid: "bg-hue-amber" },
  rose: { text: "text-hue-rose", tint: "bg-hue-rose-subtle", border: "border-hue-rose", ring: "ring-hue-rose/45", solid: "bg-hue-rose" },
};
