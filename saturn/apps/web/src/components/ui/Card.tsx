import type { HTMLAttributes, ReactNode } from "react";

/**
 * Surface tiers (docs/design/SATURN_DESIGN_SYSTEM.md §3):
 * - `panel` (default): white, hairline, the everyday container.
 * - `hero`: the page's focal panel: larger radius, soft long shadow.
 * - `sunken`: secondary information sitting *in* the page (stone fill, no edge).
 * - `alert`: needs action: hairline plus a coloured rail at the inline start.
 */
export type CardVariant = "panel" | "hero" | "sunken" | "alert";

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  variant?: CardVariant;
  /** Lifts slightly on hover (for panels that are links). */
  interactive?: boolean;
}

const VARIANT: Record<CardVariant, string> = {
  panel: "rounded-lg bg-surface shadow-sm",
  hero: "rounded-xl bg-surface shadow-hero",
  sunken: "rounded-lg bg-ink-100/70",
  alert:
    "relative overflow-hidden rounded-lg bg-surface shadow-sm before:absolute before:inset-y-0 before:start-0 before:w-[3px] before:bg-warning",
};

export function Card({ className = "", variant = "panel", interactive = false, children, ...rest }: CardProps) {
  return (
    <div className={`${VARIANT[variant]} ${interactive ? "lift" : ""} ${className}`} {...rest}>
      {children}
    </div>
  );
}

/** Title row of a panel: optional eyebrow, title, short hint, and actions at the end. */
export function CardHeader({
  title,
  eyebrow,
  hint,
  actions,
  id,
  as: Heading = "h2",
  className = "",
}: {
  title: ReactNode;
  eyebrow?: ReactNode;
  hint?: ReactNode;
  actions?: ReactNode;
  id?: string;
  as?: "h2" | "h3";
  className?: string;
}) {
  return (
    <div className={`flex flex-wrap items-start justify-between gap-x-4 gap-y-2 ${className}`}>
      <div className="min-w-0">
        {eyebrow ? <p className="eyebrow mb-1">{eyebrow}</p> : null}
        <Heading id={id} className="text-body1 font-semibold text-ink-900">
          {title}
        </Heading>
        {hint ? <p className="mt-0.5 text-small text-ink-600">{hint}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}
