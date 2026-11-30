import { apiFetch } from "./client";

export type WorkLockType = "ticket" | "exception" | "cod_task";

export interface WorkLock {
  type: WorkLockType;
  id: string;
  userId: string;
  userName: string;
  startedAt: string;
  heartbeatAt: string;
}

/** Who is working on what right now (optionally one kind of item). */
export const listWorkLocks = (type?: WorkLockType) =>
  apiFetch<{ locks: WorkLock[] }>("/v1/work-locks", { searchParams: { type } });

/** Start working on an item. 409 (`work-locked`) names the holder; `force` is a manager take-over. */
export const claimWork = (type: WorkLockType, id: string, force = false) =>
  apiFetch<WorkLock>(`/v1/work-locks/${type}/${id}`, { method: "POST", body: force ? { force: true } : {} });

export const releaseWork = (type: WorkLockType, id: string) =>
  apiFetch<{ released: boolean }>(`/v1/work-locks/${type}/${id}`, { method: "DELETE" });

/** Keeps the caller's locks alive; answers those still held. */
export const heartbeatWork = (items: { type: WorkLockType; id: string }[]) =>
  apiFetch<{ held: { type: WorkLockType; id: string }[] }>("/v1/work-locks/heartbeat", {
    method: "POST",
    body: { items },
  });
