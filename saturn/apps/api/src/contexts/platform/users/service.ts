import { currentUserId, runAsServer } from "../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../infrastructure/supabase/with-org";
import { randomUUID } from "node:crypto";

import { ROLES, type Role } from "@saturn/domain";
import type { Pool, PoolClient } from "pg";

import type { PasswordHasher } from "../auth/types";
import {
  EmailAlreadyRegisteredError,
  LastOwnerError,
  MemberNotFoundError,
  OwnerOnlyError,
  RoleAboveYouError,
  SelfChangeError,
  SelfRemoveError,
  UserValidationError,
} from "./errors";

const MIN_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_LENGTH = 200;
const MAX_NAME_LENGTH = 200;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UNIQUE_VIOLATION = "23505";

export interface TeamMember {
  id: string;
  userId: string;
  email: string;
  fullName: string | null;
  role: Role;
  active: boolean;
  createdAt: Date;
  /** The role sees every location (owner, warehouse supervisor). */
  allLocations: boolean;
  /** Locations assigned to this member; ignored when `allLocations`. */
  locationIds: string[];
}

interface MemberRow {
  id: string;
  user_id: string;
  email: string;
  full_name: string | null;
  role: string;
  active: boolean;
  created_at: Date;
  all_locations?: boolean;
  location_ids?: string[];
}

function toMember(row: MemberRow): TeamMember {
  return {
    id: row.id,
    userId: row.user_id,
    email: row.email,
    fullName: row.full_name,
    role: row.role as Role,
    active: row.active,
    createdAt: row.created_at,
    allLocations: row.all_locations ?? false,
    locationIds: row.location_ids ?? [],
  };
}

/** Columns added to every member query: location scope. */
const SCOPE_COLUMNS = `,
       coalesce((select r.all_locations from roles r
                  where r.organization_id = m.organization_id and r.name = m.role), false) as all_locations,
       coalesce((select array_agg(ul.location_id order by ul.location_id) from user_locations ul
                  where ul.user_id = m.user_id), '{}') as location_ids`;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function requireRole(value: unknown): Role {
  if (
    typeof value !== "string" ||
    !(ROLES as readonly string[]).includes(value)
  ) {
    throw new UserValidationError(`role must be one of: ${ROLES.join(", ")}.`);
  }
  return value as Role;
}

/**
 * No signed-in user: background work or the platform administrator, who may
 * manage every role. A member is held to the roles they fully cover.
 */
function serviceContext(): boolean {
  return currentUserId() === null;
}

function requireEmail(value: unknown): string {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (email === "" || email.length > 254 || !EMAIL_PATTERN.test(email)) {
    throw new UserValidationError("email must be a valid address.");
  }
  return email;
}

function optionalFullName(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string") {
    throw new UserValidationError("fullName must be a string or null.");
  }
  const trimmed = value.trim();
  if (trimmed.length > MAX_NAME_LENGTH) {
    throw new UserValidationError(`fullName must be at most ${MAX_NAME_LENGTH} characters.`);
  }
  return trimmed === "" ? null : trimmed;
}

export class UserAdminService {
  constructor(
    private readonly pool: Pool,
    private readonly hasher: PasswordHasher,
    private readonly clock: { now(): Date },
  ) {}

  async list(tenantId: string): Promise<TeamMember[]> {
    return withOrg(this.pool, tenantId, async (client) => {
      const result = await client.query<MemberRow>(
        `select m.id, m.user_id, u.email, u.full_name, m.role, m.active, m.created_at${SCOPE_COLUMNS}
           from memberships m
           join users u on u.id = m.user_id
          where m.organization_id = $1
          order by m.created_at asc, m.id asc`,
        [tenantId],
      );
      return result.rows.map(toMember);
    });
  }

  /** Creates the account with an initial password chosen by the owner, and adds it to this business. */
  async invite(
    tenantId: string,
    input: {
      email: unknown;
      fullName?: unknown;
      role: unknown;
      password: unknown;
    },
    /** Whether the caller is an owner; only owners may create owners. */
    options: { actorIsOwner?: boolean } = {},
  ): Promise<TeamMember> {
    const email =
      typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
    if (email === "" || email.length > 254 || !EMAIL_PATTERN.test(email)) {
      throw new UserValidationError("email must be a valid address.");
    }
    const role = requireRole(input.role);
    if (role === "owner" && options.actorIsOwner === false) throw new OwnerOnlyError();
    if (
      typeof input.password !== "string" ||
      input.password.length < MIN_PASSWORD_LENGTH ||
      input.password.length > MAX_PASSWORD_LENGTH
    ) {
      throw new UserValidationError(
        `password must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters.`,
      );
    }
    const fullName =
      typeof input.fullName === "string" && input.fullName.trim() !== ""
        ? input.fullName.trim().slice(0, MAX_NAME_LENGTH)
        : null;

    const existing = await withOrg(this.pool, tenantId, (client) =>
      client.query(`select 1 from users where lower(email) = $1`, [email]),
    );
    if ((existing.rowCount ?? 0) > 0) {
      throw new EmailAlreadyRegisteredError();
    }

    const userId = randomUUID();
    const passwordHash = await this.hasher.hash(input.password);
    const now = this.clock.now();
    try {
      return await withOrg(this.pool, tenantId, async (client) => {
        await client.query(
          `insert into users (id, email, full_name, password_hash, created_at, updated_at)
           values ($1, $2, $3, $4, $5, $5)`,
          [userId, email, fullName, passwordHash, now],
        );
        const membership = await client.query<{ id: string }>(
          `insert into memberships (organization_id, user_id, role, active)
           values ($1, $2, $3, true) returning id`,
          [tenantId, userId, role],
        );
        return {
          id: membership.rows[0]!.id,
          userId,
          email,
          fullName,
          role,
          active: true,
          createdAt: now,
          allLocations: role === "owner" || role === "warehouse_supervisor",
          locationIds: [],
        };
      });
    } catch (error) {
      if ((error as { code?: string }).code === UNIQUE_VIOLATION) {
        throw new EmailAlreadyRegisteredError();
      }
      throw error;
    }
  }

  async update(
    tenantId: string,
    actorUserId: string,
    membershipId: string,
    change: { role?: unknown; active?: unknown; fullName?: unknown; email?: unknown },
    /** Whether the caller is an owner; only owners may make or change owners. */
    options: { actorIsOwner?: boolean } = {},
  ): Promise<{ before: TeamMember; after: TeamMember }> {
    const role =
      change.role === undefined ? undefined : requireRole(change.role);
    if (change.active !== undefined && typeof change.active !== "boolean") {
      throw new UserValidationError("active must be true or false.");
    }
    const active = change.active as boolean | undefined;
    const fullName =
      change.fullName === undefined ? undefined : optionalFullName(change.fullName);
    const email = change.email === undefined ? undefined : requireEmail(change.email);

    return withOrg(this.pool, tenantId, async (client) => {
      const current = await client.query<MemberRow>(
        `select m.id, m.user_id, u.email, u.full_name, m.role, m.active, m.created_at${SCOPE_COLUMNS}
           from memberships m join users u on u.id = m.user_id
          where m.organization_id = $1 and m.id = $2
          for update of m`,
        [tenantId, membershipId],
      );
      const row = current.rows[0];
      if (!row) throw new MemberNotFoundError();
      const before = toMember(row);

      const newRole = role ?? before.role;
      const newActive = active ?? before.active;
      const changesAccess =
        newRole !== before.role || newActive !== before.active;
      const changesDetails =
        (fullName !== undefined && fullName !== before.fullName) ||
        (email !== undefined && email !== before.email);
      if (!changesAccess && !changesDetails) {
        return { before, after: before };
      }
      if (changesAccess && row.user_id === actorUserId) {
        throw new SelfChangeError();
      }
      if (
        options.actorIsOwner === false &&
        row.user_id !== actorUserId &&
        (before.role === "owner" || newRole === "owner")
      ) {
        throw new OwnerOnlyError();
      }
      if (changesDetails && row.user_id !== actorUserId) {
        const may = await client.query<{ ok: boolean }>(
          `select ($3::boolean or app_covers_role($1, $2)) as ok`,
          [tenantId, before.role, serviceContext()],
        );
        if (!may.rows[0]?.ok) throw new RoleAboveYouError();
      }
      if (changesDetails) {
        await this.updateDetails(client, row.user_id, before, {
          ...(fullName !== undefined ? { fullName } : {}),
          ...(email !== undefined ? { email } : {}),
        });
      }
      if (!changesAccess) {
        const reread = await client.query<MemberRow>(
          `select m.id, m.user_id, u.email, u.full_name, m.role, m.active, m.created_at${SCOPE_COLUMNS}
             from memberships m join users u on u.id = m.user_id
            where m.organization_id = $1 and m.id = $2`,
          [tenantId, membershipId],
        );
        return { before, after: toMember(reread.rows[0]!) };
      }

      const losesOwnership =
        before.role === "owner" &&
        before.active &&
        (newRole !== "owner" || !newActive);
      if (losesOwnership) {
        const owners = await client.query<{ count: number }>(
          `select count(*)::int as count from memberships
            where organization_id = $1 and role = 'owner' and active and id <> $2`,
          [tenantId, membershipId],
        );
        if (owners.rows[0]!.count === 0) {
          throw new LastOwnerError();
        }
      }

      const updated = await client.query<MemberRow>(
        `update memberships m set role = $3, active = $4
           from users u
          where m.organization_id = $1 and m.id = $2 and u.id = m.user_id
         returning m.id, m.user_id, u.email, u.full_name, m.role, m.active, m.created_at${SCOPE_COLUMNS}`,
        [tenantId, membershipId, newRole, newActive],
      );
      return { before, after: toMember(updated.rows[0]!) };
    });
  }

  /** Writes a new name or email on the member's account (email stays unique). */
  private async updateDetails(
    client: PoolClient,
    userId: string,
    before: TeamMember,
    change: { fullName?: string | null; email?: string },
  ): Promise<void> {
    if (change.email !== undefined && change.email !== before.email) {
      const taken = await client.query(
        `select 1 from users where lower(email) = $1 and id <> $2`,
        [change.email, userId],
      );
      if ((taken.rowCount ?? 0) > 0) throw new EmailAlreadyRegisteredError();
    }
    try {
      const r = await client.query(
        `update users
            set full_name = case when $2 then $3 else full_name end,
                email = coalesce($4, email),
                updated_at = $5
          where id = $1`,
        [
          userId,
          change.fullName !== undefined,
          change.fullName ?? null,
          change.email ?? null,
          this.clock.now(),
        ],
      );
      if ((r.rowCount ?? 0) === 0) throw new MemberNotFoundError();
    } catch (error) {
      if ((error as { code?: string }).code === UNIQUE_VIOLATION) {
        throw new EmailAlreadyRegisteredError();
      }
      throw error;
    }
  }

  /**
   * Removes a member from this business. Their account is deleted too when
   * it belongs to no other business, so the email can be used again. A
   * member never removes themselves, only owners remove owners, a business
   * keeps one active owner, and a signed-in member removes only roles they
   * fully cover (the same rule the database applies to role changes).
   */
  async remove(
    tenantId: string,
    actorUserId: string,
    membershipId: string,
    options: { actorIsOwner?: boolean } = {},
  ): Promise<TeamMember> {
    if (!UUID_PATTERN.test(membershipId)) throw new MemberNotFoundError();
    const removed = await withOrg(this.pool, tenantId, async (client) => {
      const current = await client.query<MemberRow & { may_manage: boolean }>(
        `select m.id, m.user_id, u.email, u.full_name, m.role, m.active, m.created_at${SCOPE_COLUMNS},
                ($3::boolean or app_covers_role(m.organization_id, m.role)) as may_manage
           from memberships m join users u on u.id = m.user_id
          where m.organization_id = $1 and m.id = $2
          for update of m`,
        [tenantId, membershipId, serviceContext()],
      );
      const row = current.rows[0];
      if (!row) throw new MemberNotFoundError();
      const member = toMember(row);
      if (row.user_id === actorUserId) throw new SelfRemoveError();
      if (options.actorIsOwner === false && member.role === "owner") {
        throw new OwnerOnlyError();
      }
      if (!row.may_manage) throw new RoleAboveYouError();
      if (member.role === "owner" && member.active) {
        const owners = await client.query<{ count: number }>(
          `select count(*)::int as count from memberships
            where organization_id = $1 and role = 'owner' and active and id <> $2`,
          [tenantId, membershipId],
        );
        if (owners.rows[0]!.count === 0) throw new LastOwnerError();
      }
      await client.query(
        `delete from user_locations where organization_id = $1 and user_id = $2`,
        [tenantId, row.user_id],
      );
      await client.query(
        `delete from memberships where organization_id = $1 and id = $2`,
        [tenantId, membershipId],
      );
      return member;
    });
    // The account itself, once it belongs to no business (and is no
    // platform administrator). Members cannot delete accounts under RLS, so
    // this one statement runs in the service context, keyed by that user.
    await runAsServer(() =>
      this.pool.query(
        `delete from users u
          where u.id = $1
            and not exists (select 1 from memberships m where m.user_id = u.id)
            and not exists (select 1 from platform_admins p where p.user_id = u.id)`,
        [removed.userId],
      ),
    );
    return removed;
  }

  /**
   * The roles the caller may hand out in this business: those whose every
   * permission (and location reach) they hold themselves. The platform
   * administrator (service context) may assign every role.
   */
  async assignableRoles(tenantId: string): Promise<Role[]> {
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{ name: string }>(
        `select r.name from roles r
          where r.organization_id = $1 and r.is_system
            and ($2::boolean or app_covers_role($1, r.name))`,
        [tenantId, serviceContext()],
      );
      const allowed = new Set(r.rows.map((row) => row.name));
      return ROLES.filter((role) => allowed.has(role));
    });
  }

  /**
   * Replaces the locations a member may act on. Owners and warehouse
   * supervisors see every location regardless. The database also refuses
   * assigning yourself or a location you can't reach yourself.
   */
  async setLocations(
    tenantId: string,
    actorUserId: string,
    membershipId: string,
    locationIds: unknown,
  ): Promise<{ before: TeamMember; after: TeamMember }> {
    if (
      !Array.isArray(locationIds) ||
      !locationIds.every((id) => typeof id === "string" && UUID_PATTERN.test(id))
    ) {
      throw new UserValidationError("locationIds must be a list of location ids.");
    }
    const wanted = [...new Set(locationIds as string[])];

    return withOrg(this.pool, tenantId, async (client) => {
      const member = await client.query<MemberRow>(
        `select m.id, m.user_id, u.email, u.full_name, m.role, m.active, m.created_at${SCOPE_COLUMNS}
           from memberships m join users u on u.id = m.user_id
          where m.organization_id = $1 and m.id = $2`,
        [tenantId, membershipId],
      );
      const row = member.rows[0];
      if (!row) throw new MemberNotFoundError();
      if (row.user_id === actorUserId) throw new SelfChangeError();
      const before = toMember(row);

      const known = await client.query<{ id: string }>(
        "select id from locations where organization_id = $1 and id = any($2::uuid[])",
        [tenantId, wanted],
      );
      if (known.rows.length !== wanted.length) {
        throw new UserValidationError("Every location must belong to this business.");
      }

      await client.query(
        "delete from user_locations where user_id = $1 and location_id <> all($2::uuid[])",
        [row.user_id, wanted],
      );
      if (wanted.length > 0) {
        await client.query(
          `insert into user_locations (organization_id, user_id, location_id, granted_by)
           select $1, $2, l, $3 from unnest($4::uuid[]) as l
           on conflict (user_id, location_id) do nothing`,
          [tenantId, row.user_id, actorUserId, wanted],
        );
      }

      const after = await client.query<MemberRow>(
        `select m.id, m.user_id, u.email, u.full_name, m.role, m.active, m.created_at${SCOPE_COLUMNS}
           from memberships m join users u on u.id = m.user_id
          where m.organization_id = $1 and m.id = $2`,
        [tenantId, membershipId],
      );
      return { before, after: toMember(after.rows[0]!) };
    });
  }
}
