import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addTestMember, asUser, removeTestMembers } from "./helpers/act-as";

/**
 * The database-level RBAC guards of supabase/migrations/20261119000200_operix_rbac.sql,
 * exercised the way the API runs a signed-in user (ops_app + JWT claims).
 * These are the escalation paths found in the 2026-11-18 audit review.
 */
const databaseUrl =
  process.env.DATABASE_URL ?? "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";

const ORG_A = "00000000-0000-4000-8000-00000000f0a1";
const ORG_B = "00000000-0000-4000-8000-00000000f0b1";

describe.skipIf(!runDbTests)("RBAC guards in the database", () => {
  const client = new Client({ connectionString: databaseUrl });
  let owner: string, owner2: string, hr: string, staff: string, ownerB: string;
  let wh: string, shop: string;

  /** Runs `sql` as `user`; resolves to the error message, or null on success. */
  async function attempt(user: string | null, sql: string, params: unknown[] = []) {
    try {
      await asUser(client, user, () => client.query(sql, params));
      return null;
    } catch (error) {
      return (error as Error).message;
    }
  }

  beforeAll(async () => {
    await client.connect();
    await client.query("delete from organizations where id in ($1, $2)", [ORG_A, ORG_B]);
    await client.query(
      "insert into organizations (id, slug, name) values ($1, 'guard-a', 'Guard A'), ($2, 'guard-b', 'Guard B')",
      [ORG_A, ORG_B],
    );
    owner = await addTestMember(client, ORG_A, "owner");
    staff = await addTestMember(client, ORG_A, "warehouse");
    ownerB = await addTestMember(client, ORG_B, "owner");
    // A custom HR role: may manage users, holds nothing else. Such roles are given under the approved rules only.
    await client.query("update organizations set access_policy = 'approved' where id = $1", [ORG_A]);
    const { rows } = await client.query<{ id: string }>(
      `insert into roles (organization_id, name, display_name_ar, display_name_en)
       values ($1, 'custom_0000000000aa', 'موارد بشرية', 'HR') returning id`,
      [ORG_A],
    );
    await client.query(
      `insert into role_permissions (organization_id, role_id, permission_key)
       values ($1, $2, 'users:read'), ($1, $2, 'users:manage')`,
      [ORG_A, rows[0]!.id],
    );
    hr = await addTestMember(client, ORG_A, "custom_0000000000aa");
    const loc = await client.query<{ id: string }>(
      `insert into locations (organization_id, type, name, code)
       values ($1, 'warehouse', 'WH', $2), ($1, 'shop', 'Shop', $3) returning id`,
      [ORG_A, `g-${randomUUID().slice(0, 4)}`, `g-${randomUUID().slice(0, 4)}`],
    );
    [wh, shop] = [loc.rows[0]!.id, loc.rows[1]!.id];
  });

  afterAll(async () => {
    await client.query("delete from organizations where id in ($1, $2)", [ORG_A, ORG_B]);
    await removeTestMembers(client);
    await client.end();
  });

  it("Supabase's REST roles cannot reach any table or helper", async () => {
    const { rows } = await client.query<{ n: number }>(
      `select count(*)::int as n from pg_class c
        where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
          and (has_table_privilege('anon', c.oid, 'select')
            or has_table_privilege('authenticated', c.oid, 'select'))`,
    );
    expect(rows[0]!.n).toBe(0);
    const fn = await client.query<{ ok: boolean }>(
      "select has_function_privilege('authenticated', 'app_has_perm(uuid,text)', 'execute') as ok",
    );
    expect(fn.rows[0]!.ok).toBe(false);
  });

  it("an unauthenticated ops_app session sees nothing", async () => {
    const n = await asUser(client, null, () =>
      client.query<{ n: number }>("select (select count(*) from organizations) + (select count(*) from memberships) as n"),
    );
    expect(Number(n.rows[0]!.n)).toBe(0);
  });

  it("another organization's data is invisible", async () => {
    const n = await asUser(client, ownerB, () =>
      client.query<{ n: number }>("select count(*)::int as n from locations where organization_id = $1", [ORG_A]),
    );
    expect(n.rows[0]!.n).toBe(0);
  });

  it("nobody can change their own role, status or identity", async () => {
    expect(await attempt(hr, "update memberships set role = 'owner' where user_id = $1", [hr]))
      .toMatch(/cannot_change_own_role_or_status/);
    expect(await attempt(owner, "update memberships set active = false where user_id = $1", [owner]))
      .toMatch(/cannot_change_own_role_or_status/);
    expect(await attempt(owner, "update memberships set organization_id = $1 where user_id = $2", [ORG_B, staff]))
      .toMatch(/immutable_identity|row-level security/);
  });

  it("you can only grant or manage roles you outrank", async () => {
    expect(await attempt(hr, "update memberships set role = 'owner' where user_id = $1", [staff]))
      .toMatch(/above_own_permissions/);
    expect(await attempt(hr, "update memberships set active = false where user_id = $1", [owner]))
      .toMatch(/above_own_permissions/);
    expect(await attempt(owner, "update memberships set role = 'viewer' where user_id = $1", [staff]))
      .toBeNull();
  });

  it("system roles are read-only and permissions can't exceed your own", async () => {
    const ownerRole = (await client.query<{ id: string }>(
      "select id from roles where organization_id = $1 and name = 'owner'", [ORG_A],
    )).rows[0]!.id;
    expect(await attempt(owner, "update roles set display_name_en = 'x' where id = $1", [ownerRole]))
      .toMatch(/system_role_is_read_only/);
    expect(await attempt(owner, "delete from role_permissions where role_id = $1", [ownerRole]))
      .toMatch(/system_role_is_read_only/);
    expect(await attempt(owner,
      `insert into roles (organization_id, name, display_name_ar, display_name_en, is_system)
       values ($1, 'fake', 'x', 'x', true)`, [ORG_A]))
      .toMatch(/system_role_is_read_only/);
    // Not even the owner puts the reserved rights in a custom role, or changes a row in place.
    const hrRole = (await client.query<{ id: string }>("select id from roles where organization_id = $1 and name like 'custom\\_%'", [ORG_A])).rows[0]!.id;
    for (const right of ["roles:manage", "orders:cancel", "settings:manage", "supplier_bills:override"]) {
      expect(await attempt(owner, "insert into role_permissions (organization_id, role_id, permission_key) values ($1, $2, $3)", [ORG_A, hrRole, right]), right)
        .toMatch(/right_not_for_custom_roles/);
    }
    expect(await attempt(owner, "update role_permissions set permission_key = 'roles:manage' where role_id = $1", [hrRole])).toMatch(/permission denied/);
    expect(await attempt(owner, "insert into roles (organization_id, name, display_name_ar, display_name_en) values ($1, 'boss', 'x', 'x')", [ORG_A])).toMatch(/custom_role_key/);
    // HR holds roles:manage? No: it can't even create roles.
    expect(await attempt(hr,
      "insert into roles (organization_id, name, display_name_ar, display_name_en) values ($1, 'custom_0000000000bb', 'x', 'x')", [ORG_A]))
      .toMatch(/row-level security/);
  });

  it("location assignments: never your own, only where you can reach", async () => {
    expect(await attempt(hr, "insert into user_locations (organization_id, user_id, location_id) values ($1, $2, $3)",
      [ORG_A, hr, wh])).toMatch(/cannot_change_own_locations/);
    expect(await attempt(hr, "insert into user_locations (organization_id, user_id, location_id) values ($1, $2, $3)",
      [ORG_A, staff, wh])).toMatch(/forbidden_location/);
    expect(await attempt(owner, "insert into user_locations (organization_id, user_id, location_id) values ($1, $2, $3)",
      [ORG_A, staff, wh])).toBeNull();
    const seen = await asUser(client, staff, () =>
      client.query<{ id: string }>("select id from locations where organization_id = $1", [ORG_A]),
    );
    expect(seen.rows.map((r) => r.id)).toEqual([wh]);
    expect(shop).toBeDefined();
  });

  it("the last active owner can't be removed by a person", async () => {
    owner2 = await addTestMember(client, ORG_A, "owner");
    expect(await attempt(owner2, "update memberships set active = false where user_id = $1", [owner])).toBeNull();
    // owner2 is now the only active owner; owner (inactive) can't act, and
    // nobody else outranks owner2.
    expect(await attempt(hr, "update memberships set role = 'viewer' where user_id = $1", [owner2]))
      .toMatch(/above_own_permissions/);
  });

  it("the audit trail is append-only and can't name someone else", async () => {
    expect(await attempt(owner2,
      `insert into audit_log (organization_id, actor_type, actor_id, action, object_type)
       values ($1, 'user', $2, 'test.forged', 'x')`, [ORG_A, staff]))
      .toMatch(/row-level security/);
    expect(await attempt(owner2,
      `insert into audit_log (organization_id, actor_type, actor_id, action, object_type)
       values ($1, 'user', $2, 'test.real', 'x')`, [ORG_A, owner2])).toBeNull();
    expect(await attempt(owner2, "update audit_log set action = 'tampered' where organization_id = $1", [ORG_A]))
      .toMatch(/permission denied/);
    expect(await attempt(owner2, "delete from audit_log where organization_id = $1", [ORG_A]))
      .toMatch(/permission denied/);
  });

  it("organizations are created only through bootstrap", async () => {
    expect(await attempt(owner, "insert into organizations (slug, name) values ('rogue', 'Rogue')"))
      .toMatch(/row-level security/);
    const fresh = randomUUID();
    await client.query("insert into users (id, email) values ($1, $2)", [fresh, `${fresh}@test.invalid`]);
    const created = await asUser(client, fresh, () =>
      client.query<{ id: string }>("select bootstrap_organization('Boot', $1, 'Boot Owner') as id", [`boot-${fresh.slice(0, 8)}`]),
    );
    const orgId = created.rows[0]!.id;
    const role = await client.query<{ role: string }>("select role from memberships where user_id = $1", [fresh]);
    expect(role.rows[0]!.role).toBe("owner");
    expect(await attempt(fresh, "select bootstrap_organization('Again', 'boot-again', 'x')"))
      .toMatch(/already_in_organization/);
    await client.query("delete from organizations where id = $1", [orgId]);
    await client.query("delete from users where id = $1", [fresh]);
  });
});
