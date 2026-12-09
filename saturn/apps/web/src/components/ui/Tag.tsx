import type { ReactNode } from "react";

export type TagTone =
  | "neutral"
  | "primary"
  | "secondary"
  | "success"
  | "warning"
  | "alert"
  | "info";

export interface TagProps {
  children: ReactNode;
  tone?: TagTone;
  className?: string;
  /** Native tooltip (e.g. full scope list or IP list). */
  title?: string;
}

const TONE_CLASSES: Record<TagTone, string> = {
  neutral: "bg-ink-100 text-ink-700 ring-ink-300/60",
  primary: "bg-primary-lightest text-primary-dark ring-primary/20",
  secondary: "bg-secondary-lightest text-secondary-darkest ring-secondary/30",
  success: "bg-success-light/50 text-success-dark ring-success/25",
  warning: "bg-warning-light text-warning-dark ring-warning/40",
  alert: "bg-alert-light/50 text-alert-dark ring-alert/25",
  info: "bg-info-light/50 text-info-dark ring-info/25",
};

/** Categorical chip (promotion, channel, kind). Compact 4px radius. */
export function Tag({
  children,
  tone = "neutral",
  className = "",
  title,
}: TagProps) {
  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-caption font-semibold ring-1 ring-inset ${TONE_CLASSES[tone]} ${className}`}
    >
      {children}
    </span>
  );
}
