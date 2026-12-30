import { apiFetch } from "./client";

export type AccessPolicy = "current" | "approved";
export interface AccessPreview {
  policy: AccessPolicy;
  roles: { role: string; nameAr: string; nameEn: string; people: number; current: Record<string, string>; approved: Record<string, string> }[];
  programsThatCancel: string[];
}
export const getAccessPolicy = () => apiFetch<AccessPreview>("/v1/access-policy");
export const setAccessPolicy = (policy: AccessPolicy) => apiFetch<AccessPreview>("/v1/access-policy", { method: "PUT", body: { policy } });
