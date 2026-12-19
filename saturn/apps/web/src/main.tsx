import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router-dom";

import { AppProviders } from "./app/providers";
import { router } from "./app/router";
import { isChunkLoadError, makeReference, reportClientError } from "./lib/errors/report";
import { installRipple } from "./lib/motion/ripple";
import { applyDensity } from "./lib/ui-prefs/density";
import { applyTheme, watchSystemTheme } from "./lib/ui-prefs/theme";
import "./styles/globals.css";

// Errors outside React rendering (event handlers, timers, `void promise`
// calls) never reach the error boundaries: report them too, at most a few
// per page load so a loop cannot flood the server.
let reportsLeft = 5;
function reportGlobal(error: unknown): void {
  if (reportsLeft <= 0 || isChunkLoadError(error)) return;
  reportsLeft -= 1;
  const err = error instanceof Error ? error : new Error(String(error));
  void reportClientError({
    reference: makeReference(),
    kind: "crash",
    message: err.message.slice(0, 500),
    stack: err.stack?.slice(0, 4000),
  });
}
window.addEventListener("error", (event) => reportGlobal(event.error ?? event.message));
window.addEventListener("unhandledrejection", (event) => reportGlobal(event.reason));

const container = document.getElementById("root");
if (container === null) {
  throw new Error("Root container #root is missing from index.html.");
}

// Before the first paint, so compact rows don't flash comfortable first.
applyDensity();
applyTheme();
watchSystemTheme();
installRipple();

createRoot(container).render(
  <StrictMode>
    <AppProviders>
      <RouterProvider router={router} />
    </AppProviders>
  </StrictMode>,
);
