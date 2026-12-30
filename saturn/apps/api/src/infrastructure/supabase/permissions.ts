import { PERMISSIONS, type Permission } from "@saturn/domain";

/**
 * Maps each saturn route permission to the Supabase permission keys
 * (`public.permissions`) that satisfy it. Holding any listed key passes the
 * route guard. The guard is coarse on purpose: RLS and the RPCs in
 * `supabase/migrations/` check the precise key (for example `orders:cancel`
 * or `inventory:approve`) and are the final gate.
 *
 * An empty list means membership alone is enough.
 */
export const DB_PERMISSIONS_FOR: Readonly<Record<Permission, readonly string[]>> = {
  "products:read": ["catalog:read"],
  "products:write": ["catalog:create", "catalog:update", "catalog:import"],
  "orders:read": ["orders:read"],
  "orders:write": ["orders:create", "orders:update", "orders:cancel"],
  "inventory:read": ["inventory:read", "warehouses:read"],
  "inventory:write": [
    "inventory:adjust",
    "inventory:receive",
    "inventory:putaway",
    "inventory:count",
    "inventory:transfer",
    "inventory:receive_transfer",
    "warehouses:manage",
  ],
  "shipments:read": ["shipments:read"],
  "shipments:write": ["shipments:manage"],
  "refunds:read": ["payments:read"],
  "refunds:approve": ["refunds:approve"],
  "customers:read": ["customers:read"],
  "customers:write": ["customers:update"],
  "reports:read": ["reports:read"],
  "audit:read": ["audit:read"],
  "users:read": ["users:read"],
  "users:write": ["users:manage"],
  "api_keys:read": ["settings:manage"],
  "api_keys:write": ["settings:manage"],
  "settings:read": [],
  "settings:write": ["settings:manage"],
  // Costs and real profit: owner and finance only (Bosla: "a CS seat never sees your costs").
  "finance:read": ["reports:finance"],
  "finance:write": ["reports:finance"],
  // Deciding approvals: owner, manager (users:read) and finance (refunds:approve).
  "approvals:decide": ["users:read", "refunds:approve"],
  // Merging deletes the duplicate record: owners and managers (users:read) only.
  "customers:merge": ["users:read"],
  // The factory (migration 20261214000100_manufacturing_core.sql).
  "manufacturing:read": ["manufacturing:read"],
  "manufacturing:write": ["manufacturing:plan"],
  "manufacturing:approve": ["manufacturing:approve"],
  "manufacturing:execute": ["manufacturing:execute"],
  // Store keepers: fabric rolls, issuing and returning materials (20261215000100).
  "manufacturing:materials": ["manufacturing:materials"],
  // The approved access policy (20270103001500): one key each.
  "customers:phones": ["customers:read_pii"],
  "customers:phones_masked": ["customers:read_phone_masked"],
  "customers:export": ["customers:export"],
  "carts:contacts": ["carts:read_contacts"],
  "orders:export": ["orders:export"],
  "orders:cancel": ["orders:cancel"],
  "orders:record_refusal": ["orders:record_refusal"],
  "orders:request_cancel": ["orders:request_cancel"],
  "orders:approve_cancel": ["orders:approve_cancel"],
  "supplier_bills:read": ["supplier_bills:submit", "supplier_bills:review", "supplier_bills:approve"],
  "supplier_bills:submit": ["supplier_bills:submit"],
  "supplier_bills:review": ["supplier_bills:review"],
  "supplier_bills:approve": ["supplier_bills:approve"],
  "supplier_bills:override": ["supplier_bills:override"],
  "supplier_payments:record": ["supplier_payments:record"],
  "roles:manage": ["roles:manage"],
};

/** True when a holder of `dbKeys` passes the guard for `permission`. */
export function satisfies(
  dbKeys: readonly string[],
  permission: Permission,
): boolean {
  const accepted = DB_PERMISSIONS_FOR[permission];
  if (accepted.length === 0) {
    return true;
  }
  return accepted.some((key) => dbKeys.includes(key));
}

/** The saturn permission list for `/v1/auth/me`, which the web app uses for navigation. */
export function legacyPermissionsFrom(dbKeys: readonly string[]): Permission[] {
  return PERMISSIONS.filter((p) => satisfies(dbKeys, p));
}
