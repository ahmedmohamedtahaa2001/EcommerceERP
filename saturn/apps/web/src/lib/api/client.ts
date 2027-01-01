/**
 * Typed fetch wrapper for the SATURN API (all routes live under `/v1`).
 *
 * - Base URL comes from `VITE_API_URL`; the default is empty (same-origin),
 *   which flows through the Vite dev-server proxy (`/v1` → :3000). The API
 *   has no CORS middleware, so an absolute cross-origin default would be
 *   blocked by the browser.
 * - Auth: `Authorization: Bearer <token>` from the session store, injected
 *   via {@link setTokenProvider} to avoid a circular import.
 * - Errors: RFC 7807 `application/problem+json` → {@link ApiError}.
 * - 401: calls the handler registered with {@link setUnauthorizedHandler}
 *   (the auth store clears the session and redirects to `/login`).
 */

export interface Problem {
  type?: string | undefined;
  title: string;
  status: number;
  detail?: string | undefined;
  instance?: string | undefined;
  requestId?: string | undefined;
  /** Short values for the screen's translated message (e.g. order numbers). */
  params?: Record<string, string> | undefined;
}

export class ApiError extends Error {
  readonly status: number;
  readonly problem: Problem;

  constructor(problem: Problem) {
    super(problem.detail ?? problem.title);
    this.name = "ApiError";
    this.status = problem.status;
    this.problem = problem;
  }
}

function trimSlashes(value: string): string {
  return value.replace(/\/+$/, "");
}

const BASE_URL = trimSlashes(import.meta.env.VITE_API_URL ?? "");

let tokenProvider: () => string | null = () => null;

/** The full URL for an API path (for streaming reads that bypass `apiFetch`). */
export function apiUrl(path: string): string {
  return `${BASE_URL}${path}`;
}

/** The current bearer token, or null when signed out. */
export function currentToken(): string | null {
  return tokenProvider();
}

/** Registers the source of the bearer token (wired by `lib/auth/store`). */
export function setTokenProvider(provider: () => string | null): void {
  tokenProvider = provider;
}

let onUnauthorized: ((error: ApiError, rejectedToken: string | null) => void) | null = null;

/**
 * Registers the 401 handler (wired by `lib/auth/store`). It gets the token the
 * refused request carried, so a late answer to a request sent with an older
 * token cannot end a newer session.
 */
export function setUnauthorizedHandler(
  handler: (error: ApiError, rejectedToken: string | null) => void,
): void {
  onUnauthorized = handler;
}

/**
 * Renews the session after a 401 and returns the new token, or null when it
 * cannot be renewed (no refresh token, or the server refused it). Wired by
 * `lib/auth/store`; local sessions have no refresh token.
 */
let sessionRefresher: (() => Promise<string | null>) | null = null;
let refreshing: Promise<string | null> | null = null;

export function setSessionRefresher(refresher: (() => Promise<string | null>) | null): void {
  sessionRefresher = refresher;
}

/**
 * One renewal at a time: every request refused together waits for the same
 * attempt instead of each spending (and invalidating) the refresh token.
 */
export function refreshSessionOnce(): Promise<string | null> {
  if (sessionRefresher === null) return Promise.resolve(null);
  refreshing ??= sessionRefresher().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/** Paths whose 401 means something else than "session ended". */
const AUTH_ENDPOINTS = ["/v1/auth/login", "/v1/auth/refresh", "/v1/auth/logout"];

export interface ApiRequestInit {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  /** Encoded as a JSON body. */
  body?: unknown;
  /** Query parameters; `undefined`/empty entries are dropped. */
  searchParams?: Record<string, string | number | undefined>;
  extraHeaders?: Record<string, string>;
  signal?: AbortSignal;
}

function buildUrl(
  path: string,
  searchParams: ApiRequestInit["searchParams"],
): string {
  let url = `${BASE_URL}${path}`;
  if (searchParams) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(searchParams)) {
      if (value !== undefined && value !== "") {
        params.set(key, String(value));
      }
    }
    const query = params.toString();
    if (query !== "") {
      url += `?${query}`;
    }
  }
  return url;
}

async function parseProblem(response: Response): Promise<Problem> {
  const fallback: Problem = {
    title: response.statusText || "Request failed",
    status: response.status,
  };
  try {
    const body: unknown = await response.json();
    if (
      typeof body === "object" &&
      body !== null &&
      typeof (body as { title?: unknown }).title === "string" &&
      typeof (body as { status?: unknown }).status === "number"
    ) {
      const problem = body as { title: string; status: number };
      const parsed: Problem = { title: problem.title, status: problem.status };
      const type = (body as { type?: unknown }).type;
      const detail = (body as { detail?: unknown }).detail;
      const instance = (body as { instance?: unknown }).instance;
      const requestId = (body as { requestId?: unknown }).requestId;
      if (typeof type === "string") {
        parsed.type = type;
      }
      if (typeof detail === "string") {
        parsed.detail = detail;
      }
      const params = (body as { params?: unknown }).params;
      if (typeof params === "object" && params !== null && !Array.isArray(params)) {
        parsed.params = Object.fromEntries(
          Object.entries(params).filter((e): e is [string, string] => typeof e[1] === "string"),
        );
      }
      if (typeof instance === "string") {
        parsed.instance = instance;
      }
      if (typeof requestId === "string") {
        parsed.requestId = requestId;
      }
      return parsed;
    }
    return fallback;
  } catch {
    return fallback;
  }
}

async function parseBody<T>(response: Response): Promise<T | undefined> {
  if (response.status === 204) {
    return undefined;
  }
  const text = await response.text();
  if (text === "") {
    return undefined;
  }
  return JSON.parse(text) as T;
}

/** How a change request (anything but a read) finished. */
export type WriteOutcome =
  | { ok: true; method: string; path: string; startedAt: number }
  | { ok: false; method: string; path: string; startedAt: number; error: unknown };

const writeListeners = new Set<(outcome: WriteOutcome) => void>();

/** Hears about every change request when it finishes (see ActionToastNotifier). */
export function onWriteSettled(listener: (outcome: WriteOutcome) => void): () => void {
  writeListeners.add(listener);
  return () => writeListeners.delete(listener);
}

/**
 * Writes that are not a change the user made, or that always show their own
 * result: sign-in, crash reports, connection tests, previews and exports.
 */
const NOT_A_USER_CHANGE = [
  /^\/v1\/auth\//,
  /^\/v1\/client-errors/,
  /^\/v1\/events\//,
  /\/test(-connection)?$/,
  /\/render$/,
  /\/preview/,
  // Looking at a chat is no change, and a sent message shows in the chat itself.
  /^\/v1\/conversations\/[^/]+\/(read|messages|notes)/,
  /^\/v1\/conversations\/open$/,
  /\/export/,
  /\.csv/,
];

/**
 * Typed fetch for the API. Change requests also report how they finished, so
 * the console can confirm every change (or explain a failure) with a toast
 * even where the screen itself shows nothing.
 */
export async function apiFetch<T>(
  path: string,
  init: ApiRequestInit = {},
): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  const tracked =
    method !== "GET" && writeListeners.size > 0 && !NOT_A_USER_CHANGE.some((re) => re.test(path));
  if (!tracked) return request<T>(path, init);
  const startedAt = Date.now();
  try {
    const result = await request<T>(path, init);
    writeListeners.forEach((l) => l({ ok: true, method, path, startedAt }));
    return result;
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "AbortError")) {
      writeListeners.forEach((l) => l({ ok: false, method, path, startedAt, error }));
    }
    throw error;
  }
}

async function request<T>(
  path: string,
  init: ApiRequestInit = {},
  retried = false,
): Promise<T> {
  const headers: Record<string, string> = { ...init.extraHeaders };
  if (init.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  const token = tokenProvider();
  if (token !== null && token !== "") {
    headers.authorization = `Bearer ${token}`;
  }

  let response: Response;
  try {
    const requestInit: RequestInit = {
      method: init.method ?? "GET",
      headers,
    };
    if (init.signal !== undefined) {
      requestInit.signal = init.signal;
    }
    if (init.body !== undefined) {
      requestInit.body = JSON.stringify(init.body);
    }
    response = await fetch(buildUrl(path, init.searchParams), requestInit);
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw error;
    }
    throw new ApiError(
      error instanceof Error && error.message !== ""
        ? { title: "Network error", status: 0, detail: error.message }
        : { title: "Network error", status: 0 },
    );
  }

  if (!response.ok) {
    const problem = await parseProblem(response);
    const error = new ApiError(problem);
    // A 401 from the auth endpoints themselves is a wrong password or a
    // refused renewal, not an expired session: running the global handler
    // there would reload the page and wipe the form before it can be read.
    if (response.status === 401 && !AUTH_ENDPOINTS.some((p) => path.startsWith(p))) {
      // Renew once (shared by every request refused at the same time) and
      // send this request again with the new token; never loop.
      if (!retried && token !== null && token !== "") {
        // Signed in again meanwhile (another tab): just use the new token.
        const current = tokenProvider();
        if (current !== null && current !== "" && current !== token) {
          return request<T>(path, init, true);
        }
        let renewed: string | null;
        try {
          renewed = await refreshSessionOnce();
        } catch {
          // The renewal itself could not reach the server (network, deploy):
          // keep the session and let the next request try again.
          throw error;
        }
        if (renewed !== null && renewed !== token) return request<T>(path, init, true);
      }
      if (onUnauthorized !== null) onUnauthorized(error, token);
    }
    throw error;
  }

  return (await parseBody<T>(response)) as T;
}

/** Downloads a file (e.g. a CSV export) with the session token attached. */
export async function downloadFile(
  path: string,
  post?: unknown,
): Promise<{ blob: Blob; disposition: string | null }> {
  const headers: Record<string, string> = {};
  const token = tokenProvider();
  if (token !== null && token !== "") {
    headers.authorization = `Bearer ${token}`;
  }
  if (post !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(
    buildUrl(path, undefined),
    post === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(post) },
  );
  if (!response.ok) {
    throw new ApiError(await parseProblem(response));
  }
  return {
    blob: await response.blob(),
    disposition: response.headers.get("content-disposition"),
  };
}
