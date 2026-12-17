import { useId, useRef, type KeyboardEvent, type ReactNode } from "react";

export interface TabsProps {
  items: readonly { id: string; label: string }[];
  value: string;
  onChange: (id: string) => void;
  /** Accessible name for the tab list (e.g. "Order views"). */
  label?: string;
  /** Panel content for the active tab. When absent, no tabpanel is rendered. */
  children?: ReactNode;
  className?: string;
}

/**
 * Controlled tabs following the WAI-ARIA APG Tabs pattern
 * (https://www.w3.org/WAI/ARIA/apg/patterns/tabs/): one tab in the Tab
 * order (roving tabindex), Arrow keys move and select (automatic
 * activation), Home/End jump to the ends. Arrows follow the reading
 * direction, so in RTL ArrowLeft moves to the next tab.
 */
export function Tabs({
  items,
  value,
  onChange,
  label,
  children,
  className = "",
}: TabsProps) {
  const baseId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const activeIndex = Math.max(
    0,
    items.findIndex((item) => item.id === value),
  );
  const tabId = (index: number) => `${baseId}-tab-${index}`;
  const panelId = `${baseId}-panel`;
  const hasPanel = children !== undefined && children !== null;

  function focusAndSelect(index: number) {
    const item = items[index];
    if (item === undefined) return;
    onChange(item.id);
    const tabs =
      listRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    tabs?.[index]?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const count = items.length;
    if (count === 0) return;
    const rtl =
      listRef.current !== null &&
      getComputedStyle(listRef.current).direction === "rtl";
    const next = rtl ? "ArrowLeft" : "ArrowRight";
    const prev = rtl ? "ArrowRight" : "ArrowLeft";
    let target: number | null = null;
    if (event.key === next) target = (activeIndex + 1) % count;
    else if (event.key === prev) target = (activeIndex - 1 + count) % count;
    else if (event.key === "Home") target = 0;
    else if (event.key === "End") target = count - 1;
    if (target === null) return;
    event.preventDefault();
    focusAndSelect(target);
  }

  return (
    <div className={className}>
      <div
        ref={listRef}
        role="tablist"
        aria-label={label}
        onKeyDown={onKeyDown}
        className="flex gap-1 overflow-x-auto border-b border-ink-200"
      >
        {items.map((item, index) => {
          const selected = index === activeIndex;
          return (
            <button
              key={item.id}
              id={tabId(index)}
              role="tab"
              type="button"
              aria-selected={selected}
              aria-controls={selected && hasPanel ? panelId : undefined}
              tabIndex={selected ? 0 : -1}
              onClick={() => onChange(item.id)}
              className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-body2 font-medium transition-colors duration-150 ${
                selected
                  ? "border-primary text-ink-900"
                  : "border-transparent text-ink-600 hover:border-ink-300 hover:text-ink-900"
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </div>
      {hasPanel ? (
        <div
          id={panelId}
          role="tabpanel"
          aria-labelledby={tabId(activeIndex)}
          tabIndex={0}
          className="pt-4"
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}
