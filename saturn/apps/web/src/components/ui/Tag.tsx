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
  neutral: "bg-ink-100 text-ink-700 ring-ink-200",
  primary: "bg-primary-lightest text-primary-dark ring-primary/20",
  secondary: "bg-secondary-lightest text-secondary-darkest ring-secondary/30",
  success: "bg-success-light/70 text-success-dark ring-success/20",
  warning: "bg-warning-light text-warning-dark ring-warning/30",
  alert: "bg-alert-light/70 text-alert-dark ring-alert/20",
  info: "bg-info-light/70 text-info-dark ring-info/20",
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
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-sm px-1.5 py-0.5 text-caption font-medium ring-1 ring-inset ${TONE_CLASSES[tone]} ${className}`}
    >
      {children}
    </span>
  );
}
