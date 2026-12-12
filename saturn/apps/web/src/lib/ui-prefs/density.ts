import { useSyncExternalStore } from "react";

/** Row spacing for tables and lists. "comfortable" is the default. */
export type Density = "comfortable" | "compact";

const KEY = "saturn.density";
const listeners = new Set<() => void>();

function read(): Density {
  try {
    return window.localStorage.getItem(KEY) === "compact" ? "compact" : "comfortable";
  } catch {
    return "comfortable";
  }
}

let current: Density = typeof window === "undefined" ? "comfortable" : read();

/**
 * Puts the density on <html> (not on a wrapper), so dialogs and drawers that
 * portal into <body> follow it too. CSS in globals.css reads `data-density`.
 */
export function applyDensity(density: Density = current): void {
  document.documentElement.dataset.density = density;
}

export function setDensity(density: Density): void {
  current = density;
  try {
    window.localStorage.setItem(KEY, density);
  } catch {
    // Private mode: the choice still applies for this visit.
  }
  applyDensity(density);
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useDensity(): Density {
  return useSyncExternalStore(subscribe, () => current, () => "comfortable");
}
