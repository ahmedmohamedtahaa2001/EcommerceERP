import { useEffect, useState } from "react";

import { useT } from "../lib/i18n";

/** Tells people when the connection drops, so they know changes won't save. */
export function OfflineBanner() {
  const t = useT();
  const [online, setOnline] = useState(() => navigator.onLine);

  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);

  if (online) return null;
  return (
    <div role="status" className="sticky top-0 z-50 bg-warning px-4 py-2 text-center text-body2 font-semibold text-ink-900">
      {t("offline.banner")}
    </div>
  );
}
