import { AsyncLocalStorage } from "node:async_hooks";

import type { PhoneAccess } from "@saturn/shared";

/** What a change belongs to: written with every event it causes (see `withOrg`). UUIDs. */
export interface Trace {
  /** The same for everything that followed from one beginning. */
  correlationId: string;
  /** The automation run doing it; absent: no automation. */
  causationId?: string;
}

interface RequestContext {
  userId: string | null;
  /** How the caller may see customers' phones; absent (jobs, tests) means in full. */
  phones?: PhoneAccess;
  trace?: Trace;
}

const storage = new AsyncLocalStorage<RequestContext>();

/**
 * Runs `work` with `userId` as the signed-in user. Every `withOrg` call made
 * inside it, however deep, runs its queries as that user so RLS applies.
 * Used by tests and by jobs that act on behalf of a user.
 */
export function runWithUser<T>(userId: string, work: () => T): T {
  const trace = storage.getStore()?.trace;
  return storage.run({ userId, ...(trace ? { trace } : {}) }, work);
}

/** Everything `work` changes, however deep, belongs to this. Who is signed in stays as it is. */
export function runWithTrace<T>(trace: Trace, work: () => T): T {
  return storage.run({ userId: null, ...storage.getStore(), trace }, work);
}

/** For work that only waits for its turn: a timer set during a request is not part of what the request began. Nobody is signed in. */
export const runApart = <T>(work: () => T): T => storage.run({ userId: null }, work);

export const currentTrace = (): Trace | null => storage.getStore()?.trace ?? null;

/**
 * Opens an empty per-request scope. Registered as a callback-style Fastify
 * `onRequest` hook so that the hooks and the handler that follow all run
 * inside it. The authenticator fills it in with `bindUser`.
 */
export function openRequestScope(done: () => void, trace?: Trace): void {
  storage.run({ userId: null, ...(trace ? { trace } : {}) }, done);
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
  const { phones, trace } = storage.getStore() ?? {};
  return storage.run({ userId: null, ...(phones ? { phones } : {}), ...(trace ? { trace } : {}) }, work);
}
