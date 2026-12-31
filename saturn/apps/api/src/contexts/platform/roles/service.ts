import { randomBytes } from "node:crypto";

import { missingRights, rightsChange, ROLES } from "@saturn/domain";
import type { Pool, PoolClient } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import { RoleError } from "./errors";

/**
 * The roles an owner makes (G23): a name and an exact list of rights. System
 * roles are only read. A change that gives people more is saved only when the
 * request names every right it adds, and only on the version the owner saw.
 */
export interface RoleView {
  id: string;
  key: string;
  nameAr: string;
  nameEn: string;
  description: string | null;
  system: boolean;
  /** Counts only under the approved access rules, and only the owner gives it. */
  approvedOnly: boolean;
  active: boolean;
  allLocations: boolean;
  version: number;
  rights: string[];
  people: { id: string; name: string; active: boolean }[];
}
export interface RightView { key: string; module: string; description: string; inCustomRoles: boolean }
export interface RoleInput { nameAr?: unknown; nameEn?: unknown; description?: unknown; rights?: unknown; allLocations?: unknown }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CUSTOM_ROLES = 50;
const SELECT = `
  select r.*, coalesce((select array_agg(rp.permission_key order by rp.permission_key) from role_permissions rp where rp.role_id = r.id), '{}') as rights,
         coalesce((select json_agg(json_build_object('id', m.id, 'name', coalesce(u.full_name, u.email), 'active', m.active) order by u.full_name, u.email)
                     from memberships m join users u on u.id = m.user_id where m.organization_id = r.organization_id and m.role = r.name), '[]'::json) as people
    from roles r`;
const toRole = (r: Record<string, unknown>): RoleView => ({
  id: r.id as string, key: r.name as string, nameAr: r.display_name_ar as string, nameEn: r.display_name_en as string,
  description: r.description as string | null, system: r.is_system as boolean, approvedOnly: r.approved_only as boolean, active: r.active as boolean,
  allLocations: r.all_locations as boolean, version: r.version as number, rights: r.rights as string[], people: r.people as RoleView["people"],
});

export class RoleService {
  constructor(private readonly pool: Pool) {}

  async list(tenantId: string): Promise<{ policy: string; roles: RoleView[]; rights: RightView[] }> {
    return withOrg(this.pool, tenantId, async (c) => ({
      policy: (await c.query<{ access_policy: string }>("select access_policy from organizations where id = $1", [tenantId])).rows[0]!.access_policy,
      roles: (await c.query(`${SELECT} where r.organization_id = $1 order by r.is_system desc, array_position($2::text[], r.name), r.created_at, r.name`, [tenantId, ROLES])).rows.map(toRole),
      rights: (await c.query<{ key: string; module: string; description: string; in_custom_roles: boolean }>(
        "select key, module, description, in_custom_roles from permissions order by module, key")).rows
        .map((p) => ({ key: p.key, module: p.module, description: p.description, inCustomRoles: p.in_custom_roles })),
    }));
  }

  async create(tenantId: string, input: RoleInput): Promise<RoleView> {
    return withOrg(this.pool, tenantId, async (c) => {
      await this.lock(c, tenantId);
      const names = this.names(input);
      await this.freeName(c, tenantId, names, null);
      const count = (await c.query<{ n: number }>("select count(*)::int as n from roles where organization_id = $1 and not is_system", [tenantId])).rows[0]!.n;
      if (count >= MAX_CUSTOM_ROLES) throw new RoleError("role-limit", `A business can have ${MAX_CUSTOM_ROLES} roles of its own.`, 422);
      const rights = await this.rights(c, input.rights);
      const id = (await c.query<{ id: string }>(
        `insert into roles (organization_id, name, display_name_ar, display_name_en, description, all_locations, is_system, approved_only)
         values ($1, $2, $3, $4, $5, $6, false, true) returning id`,
        [tenantId, `custom_${randomBytes(6).toString("hex")}`, names.ar, names.en, this.text(input.description), input.allLocations === true])).rows[0]!.id;
      await this.add(c, tenantId, id, rights);
      return this.get(c, tenantId, id);
    });
  }

  /**
   * `version` is the one the owner looked at; `addedRights` repeats the rights
   * this change adds, so nobody gets more than the owner was shown.
   */
  async update(tenantId: string, id: string, input: RoleInput & { active?: unknown; version?: unknown; addedRights?: unknown }): Promise<{ before: RoleView; after: RoleView }> {
    return withOrg(this.pool, tenantId, async (c) => {
      await this.lock(c, tenantId);
      const before = await this.own(c, tenantId, id);
      if (input.version !== before.version) throw new RoleError("role-changed", "This role was changed meanwhile. Look at it again.", 409);
      const names = { ar: before.nameAr, en: before.nameEn };
      if (input.nameAr !== undefined || input.nameEn !== undefined) {
        Object.assign(names, this.names({ nameAr: input.nameAr ?? before.nameAr, nameEn: input.nameEn ?? before.nameEn }));
        await this.freeName(c, tenantId, names, id);
      }
      const rights = input.rights === undefined ? before.rights : await this.rights(c, input.rights);
      const allLocations = input.allLocations === undefined ? before.allLocations : input.allLocations === true;
      const { added, removed } = rightsChange(before.rights, rights);
      const seen = Array.isArray(input.addedRights) ? [...input.addedRights].sort() : [];
      const widens = [...added, ...(allLocations && !before.allLocations ? ["all_locations"] : [])].sort();
      if (JSON.stringify(seen) !== JSON.stringify(widens)) {
        throw new RoleError("role-adds-rights", `This change adds rights that were not confirmed: ${widens.join(", ") || "none"}.`, 409);
      }
      if (input.active !== undefined && typeof input.active !== "boolean") throw new RoleError("invalid-request", "active must be true or false.", 422);
      const active = input.active ?? before.active;
      if (!active && before.active && before.people.some((p) => p.active)) this.inUse(before);
      await c.query(
        `update roles set display_name_ar = $3, display_name_en = $4, description = $5, all_locations = $6, active = $7, version = version + 1, updated_at = now()
          where organization_id = $1 and id = $2`,
        [tenantId, id, names.ar, names.en, input.description === undefined ? before.description : this.text(input.description), allLocations, active])
        .catch((e: Error) => (/role_in_use/.test(e.message) ? this.inUse(before) : Promise.reject(e)));
      await c.query("delete from role_permissions where role_id = $1 and permission_key = any($2::text[])", [id, removed]);
      await this.add(c, tenantId, id, added);
      // Who can't work on orders any more doesn't keep customers waiting for their call.
      if (removed.includes("orders:update")) {
        // After whoever hands out customers right now (the same lock as the call queue).
        await c.query("select pg_advisory_xact_lock(hashtextextended('call-queue:' || $1::text, 0))", [tenantId]);
        await c.query(`update cod_tasks set assigned_to = null, assigned_at = null
          where organization_id = $1 and status in ('pending', 'needs_agent') and assigned_to in (select user_id from memberships where organization_id = $1 and role = $2)`, [tenantId, before.key]);
      }
      return { before, after: await this.get(c, tenantId, id) };
    });
  }

  async remove(tenantId: string, id: string): Promise<RoleView> {
    return withOrg(this.pool, tenantId, async (c) => {
      await this.lock(c, tenantId);
      const role = await this.own(c, tenantId, id);
      // Also people who are switched off: they keep the role until someone gives them another.
      if (role.people.length > 0) this.inUse(role);
      await c.query("delete from roles where organization_id = $1 and id = $2", [tenantId, id])
        .catch((e: { code?: string }) => (e.code === "23503" ? this.inUse(role) : Promise.reject(e)));
      return role;
    });
  }

  private inUse(role: RoleView): never {
    throw new RoleError("role-in-use", `Give these people another role first: ${role.people.map((p) => p.name).join(", ")}.`, 409,
      { names: role.people.map((p) => p.name).join(", ") });
  }

  private lock(c: PoolClient, tenantId: string): Promise<unknown> {
    return c.query("select pg_advisory_xact_lock(hashtextextended('roles:' || $1, 0))", [tenantId]);
  }

  private async get(c: PoolClient, tenantId: string, id: string): Promise<RoleView> {
    const row = UUID.test(id) ? (await c.query(`${SELECT} where r.organization_id = $1 and r.id = $2`, [tenantId, id])).rows[0] : undefined;
    if (!row) throw new RoleError("role-missing", "Role not found.", 404);
    return toRole(row);
  }

  private async own(c: PoolClient, tenantId: string, id: string): Promise<RoleView> {
    const role = await this.get(c, tenantId, id);
    if (role.system) throw new RoleError("role-system", "SATURN's own roles can't be changed. Duplicate it and change the copy.", 409);
    return role;
  }

  private add(c: PoolClient, tenantId: string, id: string, rights: string[]): Promise<unknown> {
    return c.query("insert into role_permissions (organization_id, role_id, permission_key) select $1, $2, k from unnest($3::text[]) k", [tenantId, id, rights]);
  }

  private names(input: RoleInput): { ar: string; en: string } {
    const one = (v: unknown) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "");
    const [ar, en] = [one(input.nameAr) || one(input.nameEn), one(input.nameEn) || one(input.nameAr)];
    if (ar.length < 2 || ar.length > 60 || en.length < 2 || en.length > 60) throw new RoleError("role-name", "Write a name between 2 and 60 letters.", 422);
    return { ar, en };
  }

  /** Two roles with one name can't be told apart when one is given. */
  private async freeName(c: PoolClient, tenantId: string, names: { ar: string; en: string }, except: string | null): Promise<void> {
    const taken = await c.query(
      `select 1 from roles where organization_id = $1 and ($4::uuid is null or id <> $4)
          and (lower(display_name_ar) = any($2::text[]) or lower(display_name_en) = any($2::text[]) or name = any($3::text[]))`,
      [tenantId, [names.ar.toLowerCase(), names.en.toLowerCase()], [names.ar.toLowerCase().replaceAll(" ", "_"), names.en.toLowerCase().replaceAll(" ", "_")], except]);
    if (taken.rowCount) throw new RoleError("role-name-taken", "Another role already has this name.", 409);
  }

  private text(value: unknown): string | null {
    return typeof value === "string" && value.trim() !== "" ? value.trim().slice(0, 300) : null;
  }

  private async rights(c: PoolClient, value: unknown): Promise<string[]> {
    if (!Array.isArray(value) || value.length === 0 || !value.every((r): r is string => typeof r === "string")) {
      throw new RoleError("role-rights", "Choose at least one right.", 422);
    }
    const rights = [...new Set(value)].sort();
    const known = new Map((await c.query<{ key: string; ok: boolean }>("select key, in_custom_roles as ok from permissions where key = any($1::text[])", [rights])).rows.map((r) => [r.key, r.ok]));
    const unknown = rights.filter((r) => !known.has(r));
    if (unknown.length > 0) throw new RoleError("role-rights", `Unknown rights: ${unknown.join(", ")}.`, 422);
    const kept = rights.filter((r) => !known.get(r));
    if (kept.length > 0) throw new RoleError("role-right-reserved", `These rights stay with SATURN's own roles: ${kept.join(", ")}.`, 422);
    const missing = missingRights(rights);
    if (missing.length > 0) throw new RoleError("role-rights-missing", `These rights are needed too: ${missing.join(", ")}.`, 422);
    return rights;
  }
}
