import { useId } from "react";

import { useT } from "../../lib/i18n";
import type { SelectHTMLAttributes } from "react";

export interface SelectOption {
  value: string;
  label: string;
}

export interface SelectProps extends Omit<
  SelectHTMLAttributes<HTMLSelectElement>,
  "children"
> {
  label: string;
  options: readonly SelectOption[];
  hideLabel?: boolean;
}

export function Select({
  label,
  options,
  hideLabel = false,
  className = "",
  id,
  ...rest
}: SelectProps) {
  const autoId = useId();
  const selectId = id ?? autoId;
  const t = useT();
  // A controlled value that matches no option would make the browser show
  // the first option while the form still holds the old value. Show an
  // explicit placeholder instead, so what you see is what gets submitted.
  const value = rest.value;
  const unmatched =
    typeof value === "string" &&
    !options.some((option) => option.value === value);

  return (
    <div className="flex w-full flex-col gap-1">
      <label
        htmlFor={selectId}
        className={`text-body2 font-semibold text-ink-800 ${hideLabel ? "sr-only" : ""}`}
      >
        {label}
      </label>
      <select
        id={selectId}
        className={`select-chevron h-10 appearance-none rounded-lg border border-ink-300 bg-surface ps-3 pe-9 text-body2 text-ink-900 shadow-xs outline-none transition-[border-color,box-shadow] duration-150 hover:border-ink-400 focus:border-primary focus:ring-4 focus:ring-primary/15 disabled:cursor-not-allowed disabled:bg-ink-100 ${className}`}
        {...rest}
      >
        {unmatched ? (
          <option value={value} disabled>
            {t("form.choose")}
          </option>
        ) : null}
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </div>
  );
}
