import { useEffect } from "react";

import { ApiError, onWriteSettled } from "../lib/api/client";
import { problemCode, problemMessage } from "../lib/api/problem-message";
import { useT } from "../lib/i18n";
import { resultToastShownSince, useToast } from "./ui";

/** How long a screen gets to show its own, more specific result message. */
const GRACE_MS = 700;

/**
 * Every change gets an answer. When a change request finishes and the screen
 * didn't show its own message (most do, with specific wording), this shows a
 * generic one: "Changes saved", or the error with its reference. A burst of
 * changes collapses into one toast (identical messages aren't repeated).
 */
export function ActionToastNotifier() {
  const t = useT();
  const toast = useToast();

  useEffect(
    () =>
      onWriteSettled((outcome) => {
        // An expired session is handled by sending the user to sign in.
        if (!outcome.ok && outcome.error instanceof ApiError && outcome.error.status === 401) return;
        // A question the screen asks next, not a failure.
        if (!outcome.ok && problemCode(outcome.error) === "supplier-override-reason") return;
        window.setTimeout(() => {
          if (resultToastShownSince(outcome.startedAt)) return;
          if (outcome.ok) {
            toast.showToast("success", t("toast.saved"));
          } else {
            toast.showToast("error", problemMessage(outcome.error, t("toast.failed")));
          }
        }, GRACE_MS);
      }),
    [t, toast],
  );

  return null;
}
