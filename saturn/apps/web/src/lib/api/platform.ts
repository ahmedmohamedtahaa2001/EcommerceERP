import { apiFetch } from "./client";
import type { ShopifyConnection } from "./shopify";
import type { MemberRole, TeamMember } from "./users";

/**
 * Platform administration (`/v1/platform/*`, super admin only): businesses,
 * their accounts and the Shopify store each one is linked to.
 */

export interface StoreSummary {
  id: string;
  name: string;
  slug: string;
  createdAt: string;
  activeMembers: number;
  store: {
    shopDomain: string;
    active: boolean;
    authType: string | null;
    lastTestAt: string | null;
    lastTestError: string | null;
  } | null;
}

export interface StoreDetail {
  id: string;
  name: string;
  slug: string;
  createdAt: string;
  /** Where the store's Shopify order webhooks must point (append to the API origin). */
  webhookPath: string;
  connection: ShopifyConnection | null;
  members: TeamMember[];
  /** After linking: whether SATURN registered the order webhook in Shopify. */
  webhook?: { registered: boolean; error: string | null };
}

/** The store link; blank secrets keep the saved ones on an existing store. */
export interface StoreLink {
  shopDomain: string;
  clientId: string;
  clientSecret: string;
  active?: boolean;
}

export function listStores(): Promise<{ stores: StoreSummary[] }> {
  return apiFetch<{ stores: StoreSummary[] }>("/v1/platform/stores");
}

export function getStore(id: string): Promise<{ store: StoreDetail }> {
  return apiFetch<{ store: StoreDetail }>(`/v1/platform/stores/${encodeURIComponent(id)}`);
}

export function createStore(body: {
  businessName: string;
  owner: { email: string; fullName?: string | undefined; password: string };
  shopify: StoreLink;
}): Promise<{ store: StoreDetail }> {
  return apiFetch<{ store: StoreDetail }>("/v1/platform/stores", { method: "POST", body });
}

export function updateStoreLink(id: string, body: StoreLink): Promise<{ store: StoreDetail }> {
  return apiFetch<{ store: StoreDetail }>(
    `/v1/platform/stores/${encodeURIComponent(id)}/shopify`,
    { method: "PUT", body },
  );
}

/** Removes the store's Shopify link; the business and its data stay. */
export function disconnectStore(id: string): Promise<{ store: StoreDetail }> {
  return apiFetch<{ store: StoreDetail }>(
    `/v1/platform/stores/${encodeURIComponent(id)}/shopify`,
    { method: "DELETE" },
  );
}

export function addStoreMember(
  id: string,
  body: { email: string; fullName?: string | undefined; role: MemberRole; password: string },
): Promise<{ member: TeamMember }> {
  return apiFetch<{ member: TeamMember }>(
    `/v1/platform/stores/${encodeURIComponent(id)}/members`,
    { method: "POST", body },
  );
}

export function updateStoreMember(
  id: string,
  memberId: string,
  body: { role?: MemberRole; active?: boolean },
): Promise<{ member: TeamMember }> {
  return apiFetch<{ member: TeamMember }>(
    `/v1/platform/stores/${encodeURIComponent(id)}/members/${encodeURIComponent(memberId)}`,
    { method: "PATCH", body },
  );
}

export function setStoreMemberPassword(id: string, memberId: string, password: string): Promise<void> {
  return apiFetch<void>(
    `/v1/platform/stores/${encodeURIComponent(id)}/members/${encodeURIComponent(memberId)}/password`,
    { method: "PUT", body: { password } },
  );
}
