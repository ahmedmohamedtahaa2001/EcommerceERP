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
  // The approved access policy (2026-12-30). They count only where the business has switched to it.
  "customers:phones",
  "customers:phones_masked",
  "customers:export",
  "carts:contacts",
  "orders:export",
  "orders:cancel",
  "orders:record_refusal",
  "orders:request_cancel",
  "orders:approve_cancel",
  "supplier_bills:submit",
  "supplier_bills:review",
  "supplier_bills:approve",
  "supplier_bills:override",
  "supplier_payments:record",
  "supplier_bills:read",
  // Making roles and switching the access rules: the owner, always.
  "roles:manage",
] as const;

/** Rights that count only under the approved policy; the console leaves them out before that. */
export const APPROVED_ONLY: ReadonlySet<string> = new Set([
  "orders:record_refusal", "orders:request_cancel", "orders:approve_cancel", "supplier_bills:read", "supplier_bills:submit",
  "supplier_bills:review", "supplier_bills:approve", "supplier_bills:override", "supplier_payments:record",
]);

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
  // Templates of the approved policy; nobody is moved to them automatically.
  "customer_service",
  "supervisor",
  "finance_manager",
  "procurement",
] as const;

export type Role = (typeof ROLES)[number];

/** Which access rules count for a business: today's, or the ones approved on 2026-12-30. */
export type AccessPolicy = "current" | "approved";

const SALES_AND_SUPPORT = [
  "products:read",
  "inventory:read",
  "orders:read",
  "orders:write",
  "shipments:read",
  "refunds:read",
  "customers:read",
  "customers:write",
  "customers:phones",
  "carts:contacts",
  "reports:read",
  "settings:read",
] as const satisfies readonly Permission[];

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
  customer_service: [
    ...SALES_AND_SUPPORT,
    "orders:record_refusal",
    "orders:request_cancel",
  ],
  supervisor: [
    ...SALES_AND_SUPPORT,
    "orders:record_refusal",
    "orders:request_cancel",
    "orders:approve_cancel",
  ],
  finance_manager: [
    "approvals:decide",
    "finance:read",
    "finance:write",
    "orders:read",
    "orders:export",
    "refunds:read",
    "refunds:approve",
    "customers:read",
    "customers:phones_masked",
    "inventory:read",
    "reports:read",
    "audit:read",
    "settings:read",
    "supplier_bills:read",
    "supplier_bills:approve",
    "supplier_payments:record",
  ],
  procurement: [
    "products:read",
    "inventory:read",
    "settings:read",
    "supplier_bills:read",
    "supplier_bills:submit",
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
