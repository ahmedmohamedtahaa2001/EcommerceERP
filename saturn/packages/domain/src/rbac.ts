export const PERMISSIONS = [
  "products:read",
  "products:write",
  "orders:read",
  "orders:write",
  "inventory:read",
  "inventory:write",
  "shipments:read",
  "shipments:write",
  "refunds:read",
  "refunds:approve",
  "customers:read",
  "customers:write",
  "reports:read",
  "audit:read",
  "users:read",
  "users:write",
  "api_keys:read",
  "api_keys:write",
  "settings:read",
  "settings:write",
  "finance:read",
  "finance:write",
  "approvals:decide",
  "customers:merge",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const ROLES = [
  "owner",
  "manager",
  "warehouse_supervisor",
  "sales_agent",
  "warehouse",
  "finance",
  "support",
  "viewer",
] as const;

export type Role = (typeof ROLES)[number];

const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  owner: PERMISSIONS,
  manager: [
    "approvals:decide",
    "customers:merge",
    "products:read",
    "products:write",
    "orders:read",
    "orders:write",
    "inventory:read",
    "inventory:write",
    "shipments:read",
    "shipments:write",
    "refunds:read",
    "customers:read",
    "customers:write",
    "reports:read",
    "audit:read",
    "users:read",
    // Manages the team: adds, edits and removes members below their own
    // role (the database refuses owners, finance and warehouse supervisors).
    "users:write",
    "settings:read",
  ],
  // Sees every location (with owner); runs all stock operations and approvals.
  warehouse_supervisor: [
    "products:read",
    "orders:read",
    "inventory:read",
    "inventory:write",
    "shipments:read",
    "shipments:write",
    "reports:read",
    "settings:read",
  ],
  sales_agent: [
    "products:read",
    "orders:read",
    "orders:write",
    "shipments:read",
    "refunds:read",
    "customers:read",
    "customers:write",
    "settings:read",
  ],
  warehouse: [
    "products:read",
    "orders:read",
    "inventory:read",
    "inventory:write",
    "shipments:read",
    "shipments:write",
    "settings:read",
  ],
  finance: [
    "approvals:decide",
    "finance:read",
    "finance:write",
    "orders:read",
    "refunds:read",
    "refunds:approve",
    "reports:read",
    "audit:read",
    "settings:read",
  ],
  support: [
    "products:read",
    "orders:read",
    "shipments:read",
    "refunds:read",
    "customers:read",
    "customers:write",
    "settings:read",
  ],
  viewer: [
    "products:read",
    "orders:read",
    "inventory:read",
    "shipments:read",
    "reports:read",
    "settings:read",
  ],
};

const GRANTS = new Map<Role, ReadonlySet<Permission>>(
  (Object.entries(ROLE_PERMISSIONS) as [Role, readonly Permission[]][]).map(
    ([role, permissions]) => [role, new Set(permissions)],
  ),
);

export function isRole(value: string | null | undefined): value is Role {
  return (
    value !== null &&
    value !== undefined &&
    (ROLES as readonly string[]).includes(value)
  );
}

/** Every permission a role holds, for the client to decide what to show. */
export function permissionsFor(role: Role | null): Permission[] {
  return role === null ? [] : [...(ROLE_PERMISSIONS[role] ?? [])];
}

/** A missing role (no membership) grants nothing. */
export function can(role: Role | null, permission: Permission): boolean {
  return role !== null && GRANTS.get(role)?.has(permission) === true;
}
