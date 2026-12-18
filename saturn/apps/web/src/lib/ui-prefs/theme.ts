import { useSyncExternalStore } from "react";

/** Colour theme. "system" follows the device's light / dark setting. Default light. */
export type ThemePref = "light" | "dark" | "system";
export type Theme = "light" | "dark";

const KEY = "saturn.theme";
const listeners = new Set<() => void>();

function readPref(): ThemePref {
  try {
    const v = window.localStorage.getItem(KEY);
    return v === "dark" || v === "system" ? v : "light";
  } catch {
    return "light";
  }
}

function systemTheme(): Theme {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function resolveTheme(pref: ThemePref): Theme {
  return pref === "system" ? systemTheme() : pref;
}

let pref: ThemePref = typeof window === "undefined" ? "light" : readPref();

/**
 * Puts the theme on <html> so portalled dialogs follow it; tokens.css reads
 * `data-theme`. index.html runs the same lines before React loads, so the
 * first paint is already in the right theme. A short colour cross-fade runs
 * when the person switches, unless they asked for reduced motion.
 */
export function applyTheme(next: ThemePref = pref, animate = false): void {
  const root = document.documentElement;
  const theme = resolveTheme(next);
  const reduce = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (animate && !reduce && root.dataset.theme !== theme) {
    root.classList.add("theme-switching");
    window.setTimeout(() => root.classList.remove("theme-switching"), 320);
  }
  root.dataset.theme = theme;
}

export function setThemePref(next: ThemePref): void {
  pref = next;
  try {
    window.localStorage.setItem(KEY, next);
  } catch {
    // Private mode: the choice still applies for this visit.
  }
  applyTheme(next, true);
  listeners.forEach((listener) => listener());
}

/** Keeps "system" in step when the device switches between light and dark. */
export function watchSystemTheme(): () => void {
  if (typeof window.matchMedia !== "function") return () => undefined;
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const onChange = () => {
    if (pref === "system") {
      applyTheme("system", true);
      listeners.forEach((listener) => listener());
    }
  };
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useThemePref(): ThemePref {
  return useSyncExternalStore(subscribe, () => pref, () => "light");
}
