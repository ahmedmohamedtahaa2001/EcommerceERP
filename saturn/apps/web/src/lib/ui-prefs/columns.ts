import { useCallback, useSyncExternalStore } from "react";

/**
 * Which columns a person has hidden, per table, kept in this browser
 * (localStorage) like the theme and density. Only the hidden keys are
 * stored, so a column added later shows up by default.
 */
const PREFIX = "saturn.columns.";
const listeners = new Set<() => void>();
const cache = new Map<string, ReadonlySet<string>>();
const EMPTY: ReadonlySet<string> = new Set();

function read(tableId: string): ReadonlySet<string> {
  const cached = cache.get(tableId);
  if (cached) return cached;
  let value: ReadonlySet<string> = EMPTY;
  try {
    const raw = window.localStorage.getItem(PREFIX + tableId);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) value = new Set(parsed.filter((k): k is string => typeof k === "string"));
  } catch {
    // Unreadable or private mode: every column shows.
  }
  cache.set(tableId, value);
  return value;
}

function write(tableId: string, hidden: ReadonlySet<string>): void {
  cache.set(tableId, hidden);
  try {
    if (hidden.size === 0) window.localStorage.removeItem(PREFIX + tableId);
    else window.localStorage.setItem(PREFIX + tableId, JSON.stringify([...hidden]));
  } catch {
    // The choice still applies for this visit.
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Pure: the next hidden set after toggling `key`. Locked keys never hide. */
export function toggleHidden(
  hidden: ReadonlySet<string>,
  key: string,
  locked: ReadonlySet<string> = EMPTY,
): ReadonlySet<string> {
  if (locked.has(key)) return hidden;
  const next = new Set(hidden);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

export interface ColumnPrefs {
  hidden: ReadonlySet<string>;
  isVisible: (key: string) => boolean;
  toggle: (key: string) => void;
  reset: () => void;
}

export function useColumnPrefs(tableId: string, locked: readonly string[] = []): ColumnPrefs {
  const hidden = useSyncExternalStore(
    subscribe,
    () => read(tableId),
    () => EMPTY,
  );
  const lockedKey = locked.join("|");
  const toggle = useCallback(
    (key: string) => write(tableId, toggleHidden(read(tableId), key, new Set(lockedKey.split("|")))),
    [tableId, lockedKey],
  );
  const reset = useCallback(() => write(tableId, EMPTY), [tableId]);
  const isVisible = useCallback((key: string) => !hidden.has(key), [hidden]);
  return { hidden, isVisible, toggle, reset };
}
