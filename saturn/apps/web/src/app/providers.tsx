import { useEffect, useMemo, useState } from "react";
import { QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { LoadErrorNotifier, announceLoadError } from "../components/LoadErrorNotifier";
import { ActionToastNotifier } from "../components/ActionToastNotifier";
import type { ReactNode } from "react";

import { ToastProvider } from "../components/ui/Toast";
import { ApiError } from "../lib/api/client";
import {
  I18nContext,
  applyDocumentLocale,
  readStoredLocale,
  storeLocale,
  type Locale,
} from "../lib/i18n";

export interface AppProvidersProps {
  children: ReactNode;
}

/**
 * Root providers: TanStack Query (server state), toasts, and the locale
 * context that keeps `documentElement.lang/dir` and `saturn.locale` in
 * sync (UI_PLAN §1/§3).
 */
export function AppProviders({ children }: AppProvidersProps) {
  const [locale, setLocaleState] = useState<Locale>(readStoredLocale);

  useEffect(() => {
    applyDocumentLocale(locale);
  }, [locale]);

  const setLocale = (next: Locale): void => {
    setLocaleState(next);
    storeLocale(next);
  };

  const i18nValue = useMemo(() => ({ locale, setLocale }), [locale]);

  const queryClient = useMemo(
    () =>
      new QueryClient({
        // A first load that fails is announced once (see LoadErrorNotifier),
        // so no page can silently show "nothing here" when the server failed.
        queryCache: new QueryCache({
          onError: (error, query) => {
            if (query.state.data === undefined) announceLoadError(error);
          },
        }),
        defaultOptions: {
          queries: {
            // Ops console: stale after 30s, one quiet retry, no refetch on
            // window focus (users keep the tab open while working).
            staleTime: 30_000,
            // A 4xx answer (forbidden, not found, invalid) will not change on
            // a retry; only network errors and 5xx get one more try.
            retry: (failureCount, error) =>
              failureCount < 1 &&
              !(error instanceof ApiError && error.status >= 400 && error.status < 500),
            refetchOnWindowFocus: false,
          },
        },
      }),
    [],
  );

  return (
    <QueryClientProvider client={queryClient}>
      <I18nContext.Provider value={i18nValue}>
        <ToastProvider>
          <LoadErrorNotifier />
          <ActionToastNotifier />
          {children}
        </ToastProvider>
      </I18nContext.Provider>
    </QueryClientProvider>
  );
}
