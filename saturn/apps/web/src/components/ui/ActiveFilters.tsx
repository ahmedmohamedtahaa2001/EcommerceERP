import { useT } from "../../lib/i18n";

export interface ActiveFilter {
  /** Stable key, passed back to `onRemove`. */
  key: string;
  /** What is filtered on ("Governorate"). */
  label: string;
  /** The chosen value, as shown to the person ("Cairo"). */
  value: string;
}

export interface ActiveFiltersProps {
  filters: readonly ActiveFilter[];
  onRemove: (key: string) => void;
  onClearAll: () => void;
  className?: string;
}

/**
 * The filters in force, one chip each: a chip's × clears that filter alone,
 * "Clear all" clears every one. Renders nothing when no filter is set.
 * Shared by the orders, customers and products lists.
 */
export function ActiveFilters({ filters, onRemove, onClearAll, className = "" }: ActiveFiltersProps) {
  const t = useT();
  if (filters.length === 0) return null;
  return (
    <div
      role="group"
      aria-label={t("filters.active")}
      className={`flex flex-wrap items-center gap-1.5 ${className}`}
    >
      {filters.map((filter) => (
        <span
          key={filter.key}
          className="inline-flex items-center gap-1 rounded-full bg-primary-lightest py-0.5 pe-1 ps-2.5 text-caption font-semibold text-primary-dark ring-1 ring-inset ring-primary/20"
        >
          <span className="font-normal text-ink-600">{filter.label}:</span>
          <bdi>{filter.value}</bdi>
          <button
            type="button"
            onClick={() => onRemove(filter.key)}
            aria-label={t("filters.remove", { label: filter.label })}
            className="ms-0.5 flex h-5 w-5 items-center justify-center rounded-full text-primary-dark hover:bg-primary/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </span>
      ))}
      <button
        type="button"
        onClick={onClearAll}
        className="ms-1 text-caption font-semibold text-primary hover:underline"
      >
        {t("filters.clearAll")}
      </button>
    </div>
  );
}
