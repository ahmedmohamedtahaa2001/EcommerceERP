import { useEffect, useId, useRef, useState } from "react";

import { useT } from "../../lib/i18n";
import type { ColumnPrefs } from "../../lib/ui-prefs/columns";
import { setDensity, useDensity } from "../../lib/ui-prefs/density";

export interface ViewMenuColumn {
  key: string;
  label: string;
  /** Always shown (e.g. the record's name or number); listed but not switchable. */
  locked?: boolean;
}

export interface ViewMenuProps {
  columns: readonly ViewMenuColumn[];
  prefs: ColumnPrefs;
  className?: string;
}

/**
 * "View" control for a table: choose which columns show and switch compact
 * rows. Column choices are kept per table in this browser
 * (lib/ui-prefs/columns.ts); density is the same app-wide setting as in the
 * avatar menu. Escape or a click outside closes it and returns focus.
 */
export function ViewMenu({ columns, prefs, className = "" }: ViewMenuProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const density = useDensity();
  const compact = density === "compact";
  const hiddenCount = columns.filter((c) => !c.locked && !prefs.isVisible(c.key)).length;

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        buttonRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    rootRef.current?.querySelector<HTMLInputElement>("input:not([disabled])")?.focus();
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className={`relative inline-block ${className}`}>
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex h-8 items-center gap-1.5 rounded-md border border-ink-200 bg-surface px-2.5 text-small font-medium text-ink-700 transition-colors duration-150 hover:border-ink-300 hover:bg-surface-hover hover:text-ink-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" aria-hidden="true">
          <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0" />
          <circle cx="16" cy="6" r="2" />
          <circle cx="10" cy="12" r="2" />
          <circle cx="18" cy="18" r="2" />
        </svg>
        {t("table.view")}
        {hiddenCount > 0 ? (
          <span className="rounded-pill bg-ink-100 px-1.5 text-caption tabular-nums text-ink-700">
            {t("table.hiddenCount", { count: String(hiddenCount) })}
          </span>
        ) : null}
      </button>
      {open ? (
        <div
          id={panelId}
          role="group"
          aria-label={t("table.view")}
          className="absolute end-0 top-full z-30 mt-1.5 w-60 origin-top animate-pop rounded-lg border border-ink-200 bg-surface-elevated p-1.5 shadow-lg"
        >
          <p className="px-2 pb-1 pt-1.5 text-caption font-semibold text-ink-500">{t("table.columns")}</p>
          <ul role="list" className="max-h-72 overflow-y-auto">
            {columns.map((column) => {
              const visible = column.locked === true || prefs.isVisible(column.key);
              return (
                <li key={column.key}>
                  <label
                    className={`flex items-center gap-2.5 rounded-md px-2 py-1.5 text-small ${
                      column.locked ? "text-ink-500" : "cursor-pointer text-ink-800 hover:bg-surface-hover"
                    }`}
                  >
                    <input
                      type="checkbox"
                      className="h-4 w-4 shrink-0 accent-primary"
                      checked={visible}
                      disabled={column.locked}
                      onChange={() => prefs.toggle(column.key)}
                    />
                    <span className="flex-1 truncate">{column.label}</span>
                  </label>
                </li>
              );
            })}
          </ul>
          <div className="my-1 border-t border-ink-200" />
          <label className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-small text-ink-800 hover:bg-surface-hover">
            <input
              type="checkbox"
              className="h-4 w-4 shrink-0 accent-primary"
              checked={compact}
              onChange={() => setDensity(compact ? "comfortable" : "compact")}
            />
            <span className="flex-1">{t("topbar.compactRows")}</span>
          </label>
          {hiddenCount > 0 ? (
            <button
              type="button"
              onClick={prefs.reset}
              className="mt-0.5 w-full rounded-md px-2 py-1.5 text-start text-small font-medium text-primary hover:bg-surface-hover"
            >
              {t("table.showAllColumns")}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
