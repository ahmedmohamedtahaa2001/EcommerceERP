import { useEffect } from "react";

import { ApiError } from "../lib/api/client";
import { problemMessage } from "../lib/api/problem-message";
import { useT } from "../lib/i18n";
import { useToast } from "./ui";

const EVENT = "saturn:load-error";
/** The same failure is announced at most this often. */
const QUIET_MS = 10_000;

/** Called by the query cache when a first load fails. */
export function announceLoadError(error: unknown): void {
  // Sign-in problems are handled by the session (redirect to login).
  if (error instanceof ApiError && error.status === 401) return;
  window.dispatchEvent(new CustomEvent(EVENT, { detail: error }));
}

/**
 * Turns failed first loads into one clear message, so a list never looks
 * "empty" when the server actually failed. Stays quiet when the page is
 * already showing its own error box, and repeats the same message at most
 * every 10 seconds (several queries failing together = one message).
 */
export function LoadErrorNotifier() {
  const t = useT();
  const toast = useToast();

  useEffect(() => {
    const last = new Map<string, number>();
    const onError = (event: Event) => {
      const error = (event as CustomEvent).detail;
      window.setTimeout(() => {
        if (document.querySelector("[data-error-state]")) return;
        const message = problemMessage(error, t("state.loadFailed"));
        const now = Date.now();
        if (now - (last.get(message) ?? 0) < QUIET_MS) return;
        last.set(message, now);
        toast.showToast("error", message);
      }, 400);
    };
    window.addEventListener(EVENT, onError);
    return () => window.removeEventListener(EVENT, onError);
  }, [t, toast]);

  return null;
}
