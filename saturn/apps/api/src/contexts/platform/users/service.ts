import { currentUserId, runAsServer } from "../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../infrastructure/supabase/with-org";
import { randomUUID } from "node:crypto";

import { rightsChange, ROLES } from "@saturn/domain";
import type { Pool, PoolClient } from "pg";

import type { PasswordHasher } from "../auth/types";
import {
  EmailAlreadyRegisteredError,
  LastOwnerError,
  MemberNotFoundError,
  OwnerOnlyError,
  RoleAboveYouError,
  RoleNotOfferedError,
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
  /** The role's key; `custom_…` for one the owner made. */
  role: string;
  roleNameAr: string;
  roleNameEn: string;
  roleSystem: boolean;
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
  role_ar?: string;
  role_en?: string;
  role_system?: boolean;
  all_locations?: boolean;
  location_ids?: string[];
}

function toMember(row: MemberRow): TeamMember {
  return {
    id: row.id,
    userId: row.user_id,
    email: row.email,
    fullName: row.full_name,
    role: row.role,
    roleNameAr: row.role_ar ?? row.role,
    roleNameEn: row.role_en ?? row.role,
    roleSystem: row.role_system ?? true,
    active: row.active,
    createdAt: row.created_at,
    allLocations: row.all_locations ?? false,
    locationIds: row.location_ids ?? [],
  };
}

/** Columns added to every member query: the role's names and location scope. */
const SCOPE_COLUMNS = `,
       (select r.display_name_ar from roles r where r.organization_id = m.organization_id and r.name = m.role) as role_ar,
       (select r.display_name_en from roles r where r.organization_id = m.organization_id and r.name = m.role) as role_en,
       (select r.is_system from roles r where r.organization_id = m.organization_id and r.name = m.role) as role_system,
       coalesce((select r.all_locations from roles r
                  where r.organization_id = m.organization_id and r.name = m.role), false) as all_locations,
       coalesce((select array_agg(ul.location_id order by ul.location_id) from user_locations ul
                  where ul.user_id = m.user_id), '{}') as location_ids`;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface RoleFacts { key: string; nameAr: string; nameEn: string; approvedOnly: boolean; active: boolean; allLocations: boolean; version: number; rights: string[] }

/** The role as the business has it now: SATURN's own or one its owner made. */
async function roleOf(client: PoolClient, tenantId: string, value: unknown): Promise<RoleFacts> {
  const row = typeof value === "string" ? (await client.query<RoleFacts>(
    `select r.name as key, r.display_name_ar as "nameAr", r.display_name_en as "nameEn", r.approved_only as "approvedOnly", r.active,
            r.all_locations as "allLocations", r.version,
            coalesce((select array_agg(rp.permission_key order by rp.permission_key) from role_permissions rp where rp.role_id = r.id), '{}') as rights
       from roles r where r.organization_id = $1 and r.name = $2`, [tenantId, value])).rows[0] : undefined;
  if (!row) throw new UserValidationError("role must be one of the roles of this business.");
  return row;
}

/** The new and custom roles promise less than they could do under today's rules, so they wait for the switch. */
async function assertOffered(client: PoolClient, tenantId: string, role: RoleFacts, isOwner: boolean | undefined): Promise<void> {
  if (!role.active) throw new RoleNotOfferedError("role-switched-off", "This role is switched off.", 409);
  if (!role.approvedOnly) return;
  // The platform admin and the server neither: who works under which new role is the owner's choice.
  if (isOwner === false || serviceContext()) throw new RoleNotOfferedError("role-owner-gives", "Only the owner gives this role.", 403);
  if ((await client.query("select 1 from organizations where id = $1 and access_policy = 'approved'", [tenantId])).rowCount !== 1) {
    throw new RoleNotOfferedError("role-needs-switch", "This role can be given after the owner switches to the new access rules.", 409);
  }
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

export interface AssignableRole { role: string; nameAr: string; nameEn: string; system: boolean }
export interface RoleChange {
  from: Omit<AssignableRole, "system"> & { allLocations: boolean };
  to: Omit<AssignableRole, "system"> & { allLocations: boolean };
  added: string[];
  removed: string[];
  /** Places already given to the person; without `allLocations` they work only there. */
  locations: number;
  /** Sent back with the change; another role or another version of it does not match. */
  seen: string;
}
const seenMark = (from: RoleFacts, to: RoleFacts) => `${from.key}@${from.version}>${to.key}@${to.version}`;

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
    const role = typeof input.role === "string" ? input.role : "";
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
        const facts = await roleOf(client, tenantId, role);
        await assertOffered(client, tenantId, facts, options.actorIsOwner);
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
          roleNameAr: facts.nameAr,
          roleNameEn: facts.nameEn,
          roleSystem: !role.startsWith("custom_"),
          active: true,
          createdAt: now,
          allLocations: facts.allLocations,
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
    change: { role?: unknown; active?: unknown; fullName?: unknown; email?: unknown; /** From `roleChange`: what the person giving the role was shown. */ seen?: unknown },
    /** Whether the caller is an owner; only owners may make or change owners. */
    options: { actorIsOwner?: boolean } = {},
  ): Promise<{ before: TeamMember; after: TeamMember }> {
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

      // A role is not changed between what was shown and what is given (`RoleService` takes the same lock).
      if (change.role !== undefined) await client.query("select pg_advisory_xact_lock_shared(hashtextextended('roles:' || $1, 0))", [tenantId]);
      const next = change.role === undefined ? null : await roleOf(client, tenantId, change.role);
      const newRole = next?.key ?? before.role;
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

      if (newActive && (newRole !== before.role || !before.active)) {
        const given = next ?? await roleOf(client, tenantId, newRole);
        await assertOffered(client, tenantId, given, options.actorIsOwner);
        // A new or custom role is given only after looking at what it changes, as it is now.
        const from = await roleOf(client, tenantId, before.role);
        if (newRole !== before.role && (change.seen !== undefined || given.approvedOnly || from.approvedOnly) && !serviceContext() && change.seen !== seenMark(from, given)) {
          throw new RoleNotOfferedError("role-look-first", "Look at what this change gives and takes, then save it.", 409);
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
  async assignableRoles(tenantId: string): Promise<AssignableRole[]> {
    return withOrg(this.pool, tenantId, async (client) => (await client.query<AssignableRole>(
      `select r.name as role, r.display_name_ar as "nameAr", r.display_name_en as "nameEn", r.is_system as system
         from roles r join organizations o on o.id = r.organization_id
        where r.organization_id = $1 and r.active and (not r.approved_only or o.access_policy = 'approved')
          and ($2::boolean or app_covers_role($1, r.name))
        order by r.is_system desc, array_position($3::text[], r.name), r.created_at, r.name`,
      [tenantId, serviceContext(), ROLES])).rows);
  }

  /** What giving this member another role would give and take. Changes nothing. */
  async roleChange(tenantId: string, membershipId: string, role: unknown, options: { actorIsOwner?: boolean } = {}): Promise<RoleChange> {
    if (!UUID_PATTERN.test(membershipId)) throw new MemberNotFoundError();
    return withOrg(this.pool, tenantId, async (client) => {
      const member = (await client.query<{ role: string; locations: number }>(
        `select m.role, (select count(*)::int from user_locations ul where ul.user_id = m.user_id and ul.organization_id = $1) as locations
           from memberships m where m.organization_id = $1 and m.id = $2`, [tenantId, membershipId])).rows[0];
      if (!member) throw new MemberNotFoundError();
      const [from, to] = [await roleOf(client, tenantId, member.role), await roleOf(client, tenantId, role)];
      await assertOffered(client, tenantId, to, options.actorIsOwner);
      const names = (r: RoleFacts) => ({ role: r.key, nameAr: r.nameAr, nameEn: r.nameEn, allLocations: r.allLocations });
      return { from: names(from), to: names(to), ...rightsChange(from.rights, to.rights), locations: member.locations, seen: seenMark(from, to) };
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
