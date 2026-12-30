import { apiFetch } from "./client";

export interface Role {
  id: string;
  key: string;
  nameAr: string;
  nameEn: string;
  description: string | null;
  system: boolean;
  approvedOnly: boolean;
  active: boolean;
  allLocations: boolean;
  version: number;
  rights: string[];
  people: { id: string; name: string; active: boolean }[];
}
export interface Right { key: string; module: string; description: string; inCustomRoles: boolean }
export interface RoleDraft { nameAr: string; nameEn: string; description: string; rights: string[]; allLocations: boolean }

export const listRoles = () => apiFetch<{ policy: "current" | "approved"; roles: Role[]; rights: Right[] }>("/v1/roles");
export const createRole = (body: RoleDraft & { copiedFrom?: string }) => apiFetch<Role>("/v1/roles", { method: "POST", body });
/** `addedRights` repeats what the change adds; the server refuses any other. */
export const updateRole = (id: string, body: Partial<RoleDraft> & { version: number; active?: boolean; addedRights?: string[] }) =>
  apiFetch<Role>(`/v1/roles/${encodeURIComponent(id)}`, { method: "PATCH", body });
export const deleteRole = (id: string) => apiFetch<void>(`/v1/roles/${encodeURIComponent(id)}`, { method: "DELETE" });
