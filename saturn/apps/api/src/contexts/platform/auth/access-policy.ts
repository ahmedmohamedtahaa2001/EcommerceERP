import type { AccessPolicy } from "@saturn/domain";
import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import { recordAudit } from "../audit/record";
import type { AuditWriter } from "../audit/types";
import { allowed, phoneAccess, requireRoleManager } from "./access";
import { principalCan, requireMember, requirePrincipal, type Principal, type RequestAuthenticator } from "./context";
import { AuthError, ValidationError } from "./errors";
import { routeTenantId } from "./route-helpers";

/** The sensitive things the policy is about, asked the way the routes ask them. */
const CAPABILITIES: Record<string, (p: Principal, approved: boolean) => string> = {
  // Without the right to read customers there is no customer on the screen, masked or not.
  phones: (p) => (principalCan(p, "customers:read") ? phoneAccess(p) : "none"),
  cartPhones: (p) => (principalCan(p, "orders:read") ? phoneAccess(p, "cart") : "none"),
  exportCustomers: (p) => yes(allowed(p, "customers:export", "customers:read")),
  exportOrders: (p) => yes(allowed(p, "orders:export", "orders:read")),
  cancel: (p) => (allowed(p, "orders:cancel", "orders:write") ? "yes" : allowed(p, "orders:request_cancel", "orders:write") ? "ask" : "no"),
  recordRefusal: (p) => yes(allowed(p, "orders:record_refusal", "orders:write")),
  approveCancel: (p, approved) => yes(approved && allowed(p, "orders:approve_cancel", "orders:write")),
  enterBills: (p) => yes(allowed(p, "supplier_bills:submit", "finance:write")),
  approveBills: (p) => yes(allowed(p, "supplier_bills:approve", "finance:write")),
  paySuppliers: (p) => yes(allowed(p, "supplier_payments:record", "finance:write")),
};
const yes = (v: boolean) => (v ? "yes" : "no");

interface RoleRow { role: string; nameAr: string; nameEn: string; system: boolean; approvedOnly: boolean; people: number; keys: string[] }

export function previewOf(rows: readonly RoleRow[], current: AccessPolicy) {
  const see = (keys: string[], accessPolicy: AccessPolicy) => {
    const p: Principal = { kind: "user", user: { id: "", email: "", fullName: null, tenantId: "", role: null, permissions: keys, accessPolicy } };
    return Object.fromEntries(Object.entries(CAPABILITIES).map(([k, ask]) => [k, ask(p, accessPolicy === "approved")]));
  };
  // The switch itself takes this key from sales and gives it back (20270103001500).
  const without = (r: RoleRow) => r.keys.filter((k) => r.role !== "sales_agent" || k !== "orders:cancel");
  const withKey = (r: RoleRow) => (r.role === "sales_agent" ? [...new Set([...r.keys, "orders:cancel"])] : r.keys);
  return {
    policy: current,
    roles: rows.map((r) => ({ role: r.role, nameAr: r.nameAr, nameEn: r.nameEn, system: r.system, approvedOnly: r.approvedOnly, people: r.people, current: see(withKey(r), "current"), approved: see(without(r), "approved") })),
  };
}

/** The business's access policy: what each role can do under both, and the owner's switch. */
export function registerAccessPolicyRoutes(app: FastifyInstance, options: { pool: Pool; requestAuth: RequestAuthenticator; audit: AuditWriter }): void {
  const { pool, requestAuth, audit } = options;
  const signedIn = { preHandler: requireMember(requestAuth) };
  const read = (tenantId: string) => withOrg(pool, tenantId, async (c) => {
    const policy = (await c.query<{ access_policy: AccessPolicy }>("select access_policy from organizations where id = $1", [tenantId])).rows[0]!.access_policy;
    const roles = (await c.query<RoleRow>(
      `select r.name as role, r.display_name_ar as "nameAr", r.display_name_en as "nameEn", r.is_system as system, r.approved_only as "approvedOnly", (select count(*)::int from memberships m where m.organization_id = $1 and m.role = r.name and m.active) as people,
              coalesce((select array_agg(rp.permission_key) from role_permissions rp where rp.role_id = r.id), '{}') as keys
         from roles r where r.organization_id = $1 and r.active order by r.created_at, r.name`, [tenantId])).rows;
    const keys = (await c.query<{ name: string }>(
      "select name from api_keys where organization_id = $1 and revoked_at is null and scopes ? 'orders:write' order by name", [tenantId])).rows.map((k) => k.name);
    return { ...previewOf(roles, policy), programsThatCancel: keys };
  });

  app.get("/v1/access-policy", signedIn, async (request) => {
    requireRoleManager(requirePrincipal(request));
    return read(routeTenantId(request));
  });

  app.put("/v1/access-policy", signedIn, async (request) => {
    requireRoleManager(requirePrincipal(request));
    const tenantId = routeTenantId(request);
    const { policy } = (request.body ?? {}) as { policy?: unknown };
    if (policy !== "current" && policy !== "approved") throw new ValidationError("policy must be current or approved.");
    const before = await read(tenantId);
    await withOrg(pool, tenantId, (c) => c.query("select set_access_policy($1, $2)", [tenantId, policy])).catch((e: Error) => {
      // Under the old rules these roles would reach further than they say.
      if (/people_on_new_roles/.test(e.message)) throw new AuthError("people-on-new-roles", "Give everyone on a new or custom role one of the earlier roles first.", 409);
      throw e;
    });
    const after = await read(tenantId);
    await recordAudit(request, audit, { action: "access_policy.changed", objectType: "organization", objectId: tenantId, before: { policy: before.policy }, after: { policy: after.policy } });
    return after;
  });
}
