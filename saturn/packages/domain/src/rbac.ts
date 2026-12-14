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
  "manufacturing:read",
  "manufacturing:write",
  "manufacturing:approve",
  "manufacturing:execute",
  "manufacturing:materials",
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
  "production_manager",
  "production_supervisor",
  "production_operator",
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
    "manufacturing:read",
    "manufacturing:write",
    "manufacturing:approve",
    "manufacturing:execute",
    "manufacturing:materials",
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
    "manufacturing:read",
    "manufacturing:materials",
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
    "manufacturing:read",
    "manufacturing:materials",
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
    "manufacturing:read",
  ],
  // The factory (docs/plans/2026-12-14-manufacturing.md): plans, approves and runs production.
  production_manager: [
    "manufacturing:read",
    "manufacturing:write",
    "manufacturing:approve",
    "manufacturing:execute",
    "manufacturing:materials",
    "products:read",
    "orders:read",
    "inventory:read",
    "reports:read",
    "settings:read",
  ],
  // Runs a department on the floor: records work, reads plans.
  production_supervisor: [
    "manufacturing:read",
    "manufacturing:execute",
    "manufacturing:materials",
    "products:read",
    "inventory:read",
    "settings:read",
  ],
  // Records their own work on the shop floor screen.
  production_operator: [
    "manufacturing:read",
    "manufacturing:execute",
    "products:read",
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
