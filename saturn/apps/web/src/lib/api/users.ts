import { apiFetch } from "./client";

export type MemberRole =
  | "owner"
  | "manager"
  | "warehouse_supervisor"
  | "sales_agent"
  | "warehouse"
  | "finance"
  | "support"
  | "viewer"
  | "production_manager"
  | "production_supervisor"
  | "production_operator"
  | "customer_service"
  | "supervisor"
  | "finance_manager"
  | "procurement";

export interface TeamMember {
  id: string;
  userId: string;
  email: string;
  fullName: string | null;
  /** The role's key; `custom_…` for one the owner made. */
  role: string;
  roleNameAr?: string;
  roleNameEn?: string;
  active: boolean;
  createdAt: string;
  /** The role sees every location (owner, warehouse supervisor). */
  allLocations: boolean;
  /** Locations this member may work at; ignored when `allLocations`. */
  locationIds: string[];
}

export interface AssignableRole { role: string; nameAr: string; nameEn: string; system: boolean }

/** `GET /v1/users` → 200, with the roles the caller may assign (none without users:write). */
export function listMembers(): Promise<{ members: TeamMember[]; assignableRoles: AssignableRole[] }> {
  return apiFetch<{ members: TeamMember[]; assignableRoles?: AssignableRole[] }>("/v1/users").then(
    (r) => ({ members: r.members, assignableRoles: r.assignableRoles ?? [] }),
  );
}

/** `POST /v1/users` → 201. The owner sets the first password; the member can change it later. */
export function inviteMember(body: {
  email: string;
  fullName?: string | undefined;
  role: string;
  password: string;
}): Promise<TeamMember> {
  return apiFetch<TeamMember>("/v1/users", { method: "POST", body });
}

/** `PATCH /v1/users/:id` → 200: change name, email or role, or activate or deactivate. */
export function updateMember(
  id: string,
  body: { role?: string; seen?: string; active?: boolean; fullName?: string | null; email?: string },
): Promise<TeamMember> {
  return apiFetch<TeamMember>(`/v1/users/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body,
  });
}

/** `PUT /v1/users/:id/locations` → 200: replace the member's locations. */
export function setMemberLocations(
  id: string,
  locationIds: string[],
): Promise<TeamMember> {
  return apiFetch<TeamMember>(`/v1/users/${id}/locations`, {
    method: "PUT",
    body: { locationIds },
  });
}

/** `DELETE /v1/users/:id` → 204: remove the member from the business. */
export function removeMember(id: string): Promise<void> {
  return apiFetch<void>(`/v1/users/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export interface RoleChange {
  from: { role: string; nameAr: string; nameEn: string; allLocations: boolean };
  to: { role: string; nameAr: string; nameEn: string; allLocations: boolean };
  added: string[];
  removed: string[];
  locations: number;
  /** Sent back with the change, so what is saved is what was shown. */
  seen: string;
}
/** `GET /v1/users/:id/role-change` → what another role gives and takes. Changes nothing. */
export const getRoleChange = (id: string, role: string) =>
  apiFetch<RoleChange>(`/v1/users/${encodeURIComponent(id)}/role-change?role=${encodeURIComponent(role)}`);
