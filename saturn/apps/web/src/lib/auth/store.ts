import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import {
  ApiError,
  setSessionRefresher,
  setTokenProvider,
  setUnauthorizedHandler,
} from "../api/client";
import {
  login as loginApi,
  logout as logoutApi,
  me,
  refreshSession,
  type AuthUser,
} from "../api/auth";

/**
 * Session persistence for the SATURN console.
 *
 * Storage key: `saturn.session` → `{"token":…,"user":{…}}` (UI_PLAN §1).
 * The bearer token is injected into the API client here. A 401 first tries
 * to renew the session (Supabase sign-in has a refresh token; local sessions
 * slide on the server and have none); if that is refused, the session is
 * cleared and the user returns to `/login`. Network errors never sign out.
 */

const SESSION_KEY = "saturn.session";

export interface Session {
  token: string;
  user: AuthUser;
  /** Supabase sign-in only. Kept in this browser's storage, never logged. */
  refreshToken?: string;
}

function readSessionFromStorage(): Session | null {
  try {
    const raw = window.localStorage.getItem(SESSION_KEY);
    if (raw === null) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as { token?: unknown }).token === "string"
    ) {
      return parsed as Session;
    }
    return null;
  } catch {
    return null;
  }
}

function writeSession(session: Session): void {
  window.localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

function clearSession(): void {
  window.localStorage.removeItem(SESSION_KEY);
}

export function getToken(): string | null {
  return readSessionFromStorage()?.token ?? null;
}

setTokenProvider(getToken);

setSessionRefresher(async () => {
  const stored = readSessionFromStorage();
  if (!stored?.refreshToken) return null;
  try {
    const renewed = await refreshSession(stored.refreshToken);
    // Another tab may have signed out or in meanwhile: only replace the
    // session this renewal started from.
    if (readSessionFromStorage()?.token !== stored.token) return getToken();
    writeSession({
      token: renewed.token,
      user: stored.user,
      ...(renewed.refreshToken ? { refreshToken: renewed.refreshToken } : {}),
    });
    return renewed.token;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error; // unreachable server: keep the session, try again later
  }
});

setUnauthorizedHandler((_error, rejectedToken) => {
  // A late 401 for a token this browser no longer uses (signed in again
  // since) must not end the current session.
  const current = getToken();
  if (current !== null && rejectedToken !== null && current !== rejectedToken) return;
  clearSession();
  // Already on the login page: a reload would wipe what the user typed.
  if (window.location.pathname !== "/login") {
    window.location.assign("/login");
  }
});

export interface LoginInput {
  email: string;
  password: string;
}

export async function login(input: LoginInput): Promise<Session> {
  const response = await loginApi(input);
  const session: Session = {
    token: response.token,
    user: response.user,
    ...(response.refreshToken ? { refreshToken: response.refreshToken } : {}),
  };
  writeSession(session);
  return session;
}

export async function logout(): Promise<void> {
  // Tell the server first, while the token is still attached: clearing it
  // first sent the logout without a token, so the server session lived on.
  try {
    await logoutApi();
  } catch {
    // Best effort: the session is cleared locally either way.
  }
  clearSession();
  // What this tab kept for the person (a half-typed call) may name a customer.
  window.sessionStorage.clear();
}

/** Boot validation: refreshes the stored user via `GET /v1/auth/me`. */
export async function fetchSession(): Promise<Session | null> {
  const stored = readSessionFromStorage();
  if (stored === null) {
    return null;
  }
  try {
    const response = await me();
    // `me` may have renewed the session (Supabase): keep what is stored now.
    const current = readSessionFromStorage() ?? stored;
    return { ...current, user: response.user };
  } catch (error) {
    // Only a refused token ends the session. A network blip or a 5xx during
    // a deploy must not log the user out: rethrow so the last session stays.
    if (error instanceof ApiError && error.status === 401) {
      clearSession();
      return null;
    }
    throw error;
  }
}

/** React Query key for the session record. */
export const SESSION_QUERY_KEY = ["session"] as const;

/**
 * Puts a freshly created session straight into the React Query cache.
 *
 * Without this, `GET /v1/auth/me` would still be "loading" after a login
 * while `ProtectedRoute` already saw a stored token, and the two would
 * redirect against each other in a loop.
 */
export function useSetSession(): (session: Session) => void {
  const queryClient = useQueryClient();
  return (session: Session) => {
    queryClient.setQueryData(SESSION_QUERY_KEY, session);
  };
}

/**
 * Small session hook: `null` while unauthenticated, the session record once
 * validated. Loading state is exposed so protected routes can wait.
 */
export function useSession(): {
  session: Session | null;
  isLoading: boolean;
  /** The session check failed for a reason other than a refused token (network, 5xx). */
  isUnreachable: boolean;
  retry: () => void;
} {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: SESSION_QUERY_KEY,
    queryFn: fetchSession,
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });

  // Keep the cache coherent when the token is cleared outside React.
  useEffect(() => {
    const onStorage = (event: StorageEvent): void => {
      if (event.key === SESSION_KEY) {
        void queryClient.invalidateQueries({ queryKey: SESSION_QUERY_KEY });
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [queryClient]);

  return {
    session: query.data ?? null,
    isLoading: query.isLoading,
    // fetchSession returns null on a 401, so an error here is never "signed out".
    isUnreachable: query.isError && query.data === undefined,
    retry: () => void query.refetch(),
  };
}
