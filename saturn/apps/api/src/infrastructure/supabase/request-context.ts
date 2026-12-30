import { AsyncLocalStorage } from "node:async_hooks";

import type { PhoneAccess } from "@saturn/shared";

interface RequestContext {
  userId: string | null;
  /** How the caller may see customers' phones; absent (jobs, tests) means in full. */
  phones?: PhoneAccess;
}

const storage = new AsyncLocalStorage<RequestContext>();

/**
 * Runs `work` with `userId` as the signed-in user. Every `withOrg` call made
 * inside it, however deep, runs its queries as that user so RLS applies.
 * Used by tests and by jobs that act on behalf of a user.
 */
export function runWithUser<T>(userId: string, work: () => T): T {
  return storage.run({ userId }, work);
}

/**
 * Opens an empty per-request scope. Registered as a callback-style Fastify
 * `onRequest` hook so that the hooks and the handler that follow all run
 * inside it. The authenticator fills it in with `bindUser`.
 */
export function openRequestScope(done: () => void): void {
  storage.run({ userId: null }, done);
}

/**
 * Records the authenticated user in the current request scope. Outside a
 * scope (for example a test that builds the app without the hook) it does
 * nothing, so queries stay in the service context.
 */
export function bindUser(userId: string): void {
  const store = storage.getStore();
  if (store) {
    store.userId = userId;
  }
}

/** Records how this request's caller may see customers' phones. */
export function bindPhoneAccess(phones: PhoneAccess): void {
  const store = storage.getStore();
  if (store) store.phones = phones;
}

/** For searches and files: what the person asking may see. */
export const currentPhoneAccess = (): PhoneAccess => storage.getStore()?.phones ?? "full";

/** The signed-in user for the current async flow, or null (service context). */
export function currentUserId(): string | null {
  return storage.getStore()?.userId ?? null;
}

/**
 * Runs `work` in the service context (no signed-in user, so RLS doesn't
 * apply). Only for actions the route has already authorized and that must
 * touch rows the caller's role can't write directly — every query inside
 * must filter by organization itself.
 */
export function runAsServer<T>(work: () => T): T {
  const phones = storage.getStore()?.phones;
  return storage.run({ userId: null, ...(phones ? { phones } : {}) }, work);
}
