import { apiFetch } from "./client";

/**
 * Wire shapes for `/v1/auth/*`, matching `apps/api/src/auth/*`.
 * Over JSON, dates arrive as ISO strings.
 */

/** Matches `AuthUser` in apps/api/src/auth/types.ts. */
export interface AuthUser {
  id: string;
  email: string;
  fullName: string | null;
  tenantId: string | null;
  /** One of the `ROLES` in @saturn/domain (owner, manager, sales_agent, …). */
  role: string | null;
  /** Every permission the role grants. Absent on sessions saved before this field existed. */
  permissions?: string[];
  /** Which access rules count in the business; absent means "current". */
  accessPolicy?: "current" | "approved";
  /**
   * The business this account belongs to and its linked store, from the
   * server (so it is the same on every device). Absent on older servers.
   */
  workspace?: Workspace | null;
  /**
   * Platform administrator (super admin): belongs to no business and works
   * only in the Platform area (businesses, their accounts and store links).
   */
  platformAdmin?: boolean;
}

/** Matches `Workspace` in apps/api/src/auth/workspace.ts. */
export interface Workspace {
  businessName: string;
  store: {
    platform: "shopify";
    shopDomain: string;
    active: boolean;
    connectedAt: string;
  } | null;
}

/** `POST /v1/auth/login` → 200. */
export interface LoginResponse {
  token: string;
  /**
   * ISO instant the session ends if unused. Local sessions slide (each use
   * extends them, 30 days idle); Supabase access tokens are renewed with
   * `refreshToken` instead.
   */
  expiresAt: string;
  /** Supabase sign-in only: trades for a new token at `POST /v1/auth/refresh`. */
  refreshToken?: string;
  user: AuthUser;
}

/** `GET /v1/auth/me` → 200. */
export interface MeResponse {
  user: AuthUser;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export function login(body: LoginRequest): Promise<LoginResponse> {
  return apiFetch<LoginResponse>("/v1/auth/login", {
    method: "POST",
    body,
  });
}

/** `POST /v1/auth/refresh` → a renewed session (401 when it cannot be renewed). */
export function refreshSession(refreshToken: string): Promise<LoginResponse> {
  return apiFetch<LoginResponse>("/v1/auth/refresh", {
    method: "POST",
    body: { refreshToken },
  });
}

export function logout(): Promise<void> {
  return apiFetch<void>("/v1/auth/logout", { method: "POST" });
}

export function me(): Promise<MeResponse> {
  return apiFetch<MeResponse>("/v1/auth/me");
}
