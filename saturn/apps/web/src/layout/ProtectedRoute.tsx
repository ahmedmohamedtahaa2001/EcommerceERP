import type { ReactNode } from "react";
import { Navigate } from "react-router-dom";

import { Button } from "../components/ui/Button";
import { getToken, useSession } from "../lib/auth/store";
import { useT } from "../lib/i18n";
import { SaturnLogo } from "./SaturnLogo";
import { SaturnVersion } from "./SaturnVersion";

export interface ProtectedRouteProps {
  children: ReactNode;
}

/**
 * Gate for every route inside the shell: renders a boot splash while the
 * session query resolves, redirects to `/login` (replacing history) when
 * there is no stored token or `GET /v1/auth/me` came back 401.
 */
export function ProtectedRoute({ children }: ProtectedRouteProps) {
  const { session, isLoading, isUnreachable, retry } = useSession();
  const t = useT();

  if (isLoading) {
    return (
      <div
        className="flex h-dvh flex-col items-center justify-center gap-3 bg-bg"
        role="status"
      >
        <SaturnLogo size={48} />
        <SaturnVersion className="text-ink-600" />
        <p className="text-body2 font-semibold text-ink-600">
          {t("state.loading")}
        </p>
      </div>
    );
  }

  // A network error or 5xx is not "signed out": sending the person to the
  // login page here would bounce straight back (they still hold a token).
  if (session === null && isUnreachable && getToken() !== null) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-4 bg-bg px-6 text-center">
        <SaturnLogo size={48} />
        <div role="alert" className="flex max-w-sm flex-col gap-1">
          <p className="text-subtitle2 font-bold text-ink-900">{t("state.serverUnreachable")}</p>
          <p className="text-body2 text-ink-600">{t("state.serverUnreachableHint")}</p>
        </div>
        <Button onClick={retry}>{t("action.retry")}</Button>
      </div>
    );
  }

  if (session === null) {
    return <Navigate to="/login" replace />;
  }

  return <>{children}</>;
}
