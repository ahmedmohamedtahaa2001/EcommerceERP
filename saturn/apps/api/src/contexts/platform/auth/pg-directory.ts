import { type AccessPolicy, isRole } from "@saturn/domain";
import type { Pool } from "pg";

import type { UserDirectory, UserRecord } from "./types";

interface UserRow {
  id: string;
  email: string;
  full_name: string | null;
  password_hash: string | null;
  organization_id: string | null;
  role: string | null;
  permissions: string[];
  access_policy: AccessPolicy | null;
  platform_admin: boolean;
}

export class PgUserDirectory implements UserDirectory {
  constructor(private readonly pool: Pool) {}

  findByEmail(email: string): Promise<UserRecord | null> {
    return this.find("lower(u.email) = lower($1)", email);
  }

  findById(id: string): Promise<UserRecord | null> {
    return this.find("u.id = $1", id);
  }

  private async find(
    predicate: string,
    value: string,
  ): Promise<UserRecord | null> {
    const result = await this.pool.query<UserRow>(
      `select u.id, u.email, u.full_name, u.password_hash, m.organization_id, m.role,
              coalesce((select array_agg(rp.permission_key order by rp.permission_key)
                          from roles r join role_permissions rp on rp.role_id = r.id
                         where r.organization_id = m.organization_id and r.name = m.role),
                       '{}') as permissions,
              (select o.access_policy from organizations o where o.id = m.organization_id) as access_policy,
              exists(select 1 from platform_admins pa where pa.user_id = u.id) as platform_admin
         from users u
         left join lateral (
           select organization_id, role
             from memberships
            where user_id = u.id
              and active
            order by created_at
            limit 1
         ) m on true
        where ${predicate}
        limit 1`,
      [value],
    );

    const row = result.rows[0];
    if (!row || row.password_hash === null) {
      return null;
    }

    return {
      id: row.id,
      email: row.email,
      fullName: row.full_name,
      tenantId: row.organization_id,
      role: isRole(row.role) ? row.role : null,
      // The role's permissions from the database: route guards use these.
      ...(row.organization_id !== null ? { permissions: row.permissions, accessPolicy: row.access_policy ?? "current" } : {}),
      ...(row.platform_admin ? { platformAdmin: true } : {}),
      passwordHash: row.password_hash,
    };
  }
}
