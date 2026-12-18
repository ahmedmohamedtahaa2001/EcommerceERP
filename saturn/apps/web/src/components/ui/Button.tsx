import type { ButtonHTMLAttributes, ReactNode } from "react";

type ButtonVariant =
  | "primary"
  | "secondary"
  | "outlined"
  | "ghost"
  | "text"
  /** Destructive actions (delete, disconnect). Use these instead of adding alert colours via className, which lose to the variant classes. */
  | "danger"
  | "danger-outlined"
  | "danger-text";
type ButtonSize = "sm" | "md";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Shows a spinner and blocks interaction. */
  loading?: boolean;
  /** Icon rendered before the label, respecting the inline direction. */
  startIcon?: ReactNode | undefined;
  endIcon?: ReactNode | undefined;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    "bg-primary text-on-accent hover:bg-primary-dark hover:scale-[1.03] focus-visible:outline-primary",
  secondary:
    "bg-surface-inverse text-on-inverse hover:bg-surface-inverse/85 hover:scale-[1.03] focus-visible:outline-primary",
  outlined:
    "border border-ink-400 bg-transparent text-ink-900 hover:border-ink-900 hover:scale-[1.03] focus-visible:outline-primary",
  ghost:
    "bg-transparent text-ink-700 hover:bg-ink-100 focus-visible:outline-primary",
  text: "bg-transparent text-primary hover:text-primary-dark focus-visible:outline-primary",
  danger:
    "bg-alert text-on-accent hover:bg-[rgb(var(--color-action-destructive-hover))] focus-visible:outline-alert",
  "danger-outlined":
    "border border-alert/70 bg-transparent text-alert-dark hover:border-alert hover:bg-alert-light/40 focus-visible:outline-alert",
  "danger-text":
    "bg-transparent text-alert hover:bg-alert-light/40 hover:text-alert-dark focus-visible:outline-alert",
};

/**
 * Solid and outlined buttons speak in a "label voice": uppercase with wide
 * tracking. Latin only: Arabic has no capitals and letter-spacing breaks
 * its joined letters, so right-to-left text keeps normal spacing.
 */
const LABEL = "ltr:uppercase ltr:tracking-[0.1em]";
const LABEL_CASE: Record<ButtonVariant, string> = {
  primary: LABEL,
  secondary: LABEL,
  outlined: LABEL,
  ghost: "",
  text: "",
  danger: LABEL,
  "danger-outlined": LABEL,
  "danger-text": "",
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: "h-8 px-3.5 gap-1.5 text-[13px]",
  md: "h-10 px-5 gap-2 text-body2",
};

export function Button({
  variant = "primary",
  size = "md",
  loading = false,
  disabled = false,
  startIcon,
  endIcon,
  className = "",
  children,
  type = "button",
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      data-ui="button"
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={`inline-flex select-none items-center justify-center whitespace-nowrap rounded-pill font-bold transition-[background-color,border-color,box-shadow,transform,color] duration-150 ease-out active:scale-[0.97] ${LABEL_CASE[variant]} disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100 ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]} ${className}`}
      {...rest}
    >
      {loading ? (
        <span
          aria-hidden="true"
          className="me-0 h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent"
        />
      ) : (
        startIcon
      )}
      {children}
      {endIcon}
    </button>
  );
}
