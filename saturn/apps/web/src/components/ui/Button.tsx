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
    "bg-primary text-on-accent shadow-[inset_0_1px_0_rgb(var(--color-action-on-primary)/0.14),0_1px_2px_rgb(var(--shadow-color)/0.3),0_0_0_1px_rgb(var(--color-action-primary-active)/0.45)] hover:bg-primary-dark focus-visible:outline-primary",
  secondary:
    "bg-secondary-darkest text-on-accent hover:bg-secondary-dark focus-visible:outline-primary shadow-xs",
  outlined:
    "border border-ink-300 bg-surface text-ink-800 shadow-xs hover:border-ink-400 hover:bg-ink-100/70 focus-visible:outline-primary",
  ghost:
    "bg-transparent text-ink-700 hover:bg-ink-100 focus-visible:outline-primary",
  text: "bg-transparent text-primary hover:text-primary-dark focus-visible:outline-primary",
  danger:
    "bg-alert text-on-accent shadow-[inset_0_1px_0_rgb(var(--color-action-on-primary)/0.12),0_1px_2px_rgb(var(--shadow-color)/0.25)] hover:bg-[rgb(var(--color-action-destructive-hover))] active:translate-y-px focus-visible:outline-alert",
  "danger-outlined":
    "border border-alert/60 bg-surface text-alert-dark shadow-xs hover:border-alert hover:bg-alert-light/40 active:translate-y-px focus-visible:outline-alert",
  "danger-text":
    "bg-transparent text-alert hover:bg-alert-light/40 hover:text-alert-dark focus-visible:outline-alert",
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: "h-8 px-3 gap-1.5 text-body2",
  md: "h-10 px-4 gap-2 text-body2",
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
      className={`inline-flex select-none items-center justify-center whitespace-nowrap rounded-lg font-semibold transition-[background-color,border-color,box-shadow,transform,color] duration-150 ease-out active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100 ${VARIANT_CLASSES[variant]} ${SIZE_CLASSES[size]} ${className}`}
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
