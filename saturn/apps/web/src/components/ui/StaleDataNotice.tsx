import { useT } from "../../lib/i18n";

export interface StaleDataNoticeProps {
  onRetry: () => void;
  className?: string;
}

/**
 * Shown above data that is still on screen when a background refresh
 * failed: the rows stay readable instead of being replaced by an error box.
 */
export function StaleDataNotice({ onRetry, className = "" }: StaleDataNoticeProps) {
  const t = useT();
  return (
    <div
      role="status"
      className={`flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/40 bg-warning-light/40 px-3 py-2 text-body2 text-warning-dark ${className}`}
    >
      <span>{t("state.refreshFailed")}</span>
      <button
        type="button"
        onClick={onRetry}
        className="rounded-sm font-semibold underline underline-offset-2 hover:no-underline"
      >
        {t("action.retry")}
      </button>
    </div>
  );
}
