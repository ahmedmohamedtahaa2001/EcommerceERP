import { useSyncExternalStore } from "react";

import { useT } from "../lib/i18n";

function subscribe(callback: () => void): () => void {
  window.addEventListener("online", callback);
  window.addEventListener("offline", callback);
  return () => {
    window.removeEventListener("online", callback);
    window.removeEventListener("offline", callback);
  };
}

const getSnapshot = (): boolean => navigator.onLine;

/**
 * Tells people when the connection drops, so they know changes won't save.
 * The live region is always mounted (empty and zero-height while online), so
 * screen readers announce the message when it appears; the sticky classes
 * sit on that wrapper so the banner still sticks to the top.
 */
export function OfflineBanner() {
  const t = useT();
  const online = useSyncExternalStore(subscribe, getSnapshot, () => true);

  return (
    <div role="status" className="sticky top-0 z-50">
      {online ? null : (
        <div className="bg-warning px-4 py-2 text-center text-body2 font-semibold text-ink-900">
          {t("offline.banner")}
        </div>
      )}
    </div>
  );
}
