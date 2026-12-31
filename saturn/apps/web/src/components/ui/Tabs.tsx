import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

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

  // The green underline slides to the selected tab.
  const words = items.map((i) => i.label).join("|");
  const [bar, setBar] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const tab = listRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[activeIndex];
    if (!tab) return;
    setBar({ left: tab.offsetLeft, width: tab.offsetWidth });
    // On a phone the row scrolls sideways: bring the open tab into it,
    // without moving the page itself.
    const row = listRef.current;
    if (row && row.scrollWidth > row.clientWidth)
      row.scrollLeft += tab.getBoundingClientRect().left + tab.offsetWidth / 2 - (row.getBoundingClientRect().left + row.clientWidth / 2);
    // The words too: a tab with a count in it changes width.
  }, [activeIndex, words]);

  return (
    <div className={className}>
      <div
        ref={listRef}
        role="tablist"
        aria-label={label}
        onKeyDown={onKeyDown}
        className="relative flex gap-1 overflow-x-auto border-b border-ink-200"
      >
        {bar ? (
          <span
            aria-hidden="true"
            className="absolute bottom-0 h-[3px] rounded-pill bg-gradient-to-r from-hue-green via-hue-teal to-hue-blue shadow-[0_0_12px_rgb(var(--color-accent-teal)/0.55)] transition-[left,width] duration-300 ease-[cubic-bezier(0.34,1.4,0.64,1)] rtl:bg-gradient-to-l"
            style={{ left: bar.left, width: bar.width }}
          />
        ) : null}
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
              data-ripple=""
              onClick={() => onChange(item.id)}
              className={`-mb-px shrink-0 whitespace-nowrap rounded-t-md border-b-2 px-3 py-2.5 text-body2 font-medium transition-colors duration-150 ${
                selected
                  ? `${bar ? "border-transparent" : "border-primary"} text-ink-900`
                  : "border-transparent text-ink-600 hover:bg-ink-100/60 hover:text-ink-900"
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
