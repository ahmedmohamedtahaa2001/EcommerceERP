import type { Pool } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";

/**
 * Work locks: one person at a time on a ticket, a problem (order exception)
 * or a COD confirmation task. Someone "starts working" on an item, their
 * screen keeps the lock alive with a heartbeat, and everyone else sees who
 * has it. While the lock is live, the API refuses changes to the item from
 * anyone else (see `guard.ts`). A lock whose heartbeat stops expires on its
 * own after `LOCK_TTL_SECONDS`, so a closed tab never blocks an item for long.
 */

export const WORK_LOCK_TYPES = ["ticket", "exception", "cod_task"] as const;
export type WorkLockType = (typeof WORK_LOCK_TYPES)[number];

/** A lock with no heartbeat for this long is expired. Screens beat every ~40s. */
export const LOCK_TTL_SECONDS = 120;

const TABLE_OF: Record<WorkLockType, string> = {
  ticket: "tickets",
  exception: "exceptions",
  cod_task: "cod_tasks",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface WorkLock {
  type: WorkLockType;
  id: string;
  userId: string;
  userName: string;
  startedAt: string;
  heartbeatAt: string;
}

export class WorkLockError extends Error {
  readonly statusCode: number;
  readonly code?: string;
  readonly problemParams?: Record<string, string>;
  /** Who holds the item, when the error is a conflict. */
  readonly holder?: WorkLock;
  constructor(message: string, statusCode = 422, extra?: { code?: string; holder?: WorkLock }) {
    super(message);
    this.name = "WorkLockError";
    this.statusCode = statusCode;
    if (extra?.code) this.code = extra.code;
    if (extra?.holder) {
      this.holder = extra.holder;
      this.problemParams = {
        name: extra.holder.userName,
        userId: extra.holder.userId,
        since: extra.holder.startedAt,
      };
    }
  }
}

/** "Sara is working on this" — a 409 carrying the holder for the screen. */
export function lockedError(holder: WorkLock): WorkLockError {
  return new WorkLockError(`${holder.userName} is working on this right now.`, 409, {
    code: "work-locked",
    holder,
  });
}

export function isWorkLockType(value: unknown): value is WorkLockType {
  return typeof value === "string" && (WORK_LOCK_TYPES as readonly string[]).includes(value);
}

interface LockRow {
  object_type: WorkLockType;
  object_id: string;
  user_id: string;
  user_name: string | null;
  started_at: Date | string;
  heartbeat_at: Date | string;
}

const iso = (v: Date | string) => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());

function toLock(r: LockRow): WorkLock {
  return {
    type: r.object_type,
    id: r.object_id,
    userId: r.user_id,
    userName: r.user_name ?? "—",
    startedAt: iso(r.started_at),
    heartbeatAt: iso(r.heartbeat_at),
  };
}

const LIVE = `l.heartbeat_at > now() - make_interval(secs => ${LOCK_TTL_SECONDS})`;
// app_member_name, not a join on users: users_read hides coworkers from
// people without users:read, and they are the ones who need to see the name.
const SELECT_LOCK = `select l.object_type, l.object_id, l.user_id, l.started_at, l.heartbeat_at,
                            app_member_name(l.organization_id, l.user_id) as user_name
                       from work_locks l`;

function check(type: unknown, id: unknown): asserts type is WorkLockType {
  if (!isWorkLockType(type)) {
    throw new WorkLockError(`type must be one of: ${WORK_LOCK_TYPES.join(", ")}.`);
  }
  if (typeof id !== "string" || !UUID.test(id)) {
    throw new WorkLockError("Not found.", 404);
  }
}

export class WorkLockService {
  constructor(private readonly pool: Pool) {}

  /**
   * Starts (or keeps alive) `userId`'s work on an item. Repeating it is the
   * heartbeat. Fails with 409 and the holder when someone else has a live
   * lock, unless `force` (a manager taking the item over).
   */
  async claim(
    tenantId: string,
    userId: string,
    type: unknown,
    id: unknown,
    options: { force?: boolean } = {},
  ): Promise<WorkLock> {
    check(type, id);
    return withOrg(this.pool, tenantId, async (c) => {
      const exists = await c.query(
        `select 1 from ${TABLE_OF[type]} where organization_id = $1 and id = $2`,
        [tenantId, id],
      );
      if (exists.rowCount === 0) throw new WorkLockError("Not found.", 404);

      const taken = await c.query(
        `insert into work_locks as l (organization_id, object_type, object_id, user_id)
         values ($1, $2, $3, $4)
         on conflict (organization_id, object_type, object_id) do update
           set user_id = excluded.user_id,
               started_at = case when l.user_id = excluded.user_id then l.started_at else now() end,
               heartbeat_at = now()
         where l.user_id = excluded.user_id or not (${LIVE}) or $5
         returning l.object_id`,
        [tenantId, type, id, userId, options.force === true],
      );
      const row = (
        await c.query<LockRow>(
          `${SELECT_LOCK} where l.organization_id = $1 and l.object_type = $2 and l.object_id = $3`,
          [tenantId, type, id],
        )
      ).rows[0]!;
      const lock = toLock(row);
      if (taken.rowCount === 0) throw lockedError(lock);
      return lock;
    });
  }

  /** Stops `userId`'s work on an item. Releasing what you don't hold does nothing. */
  async release(tenantId: string, userId: string, type: unknown, id: unknown): Promise<{ released: boolean }> {
    check(type, id);
    return withOrg(this.pool, tenantId, async (c) => {
      const r = await c.query(
        `delete from work_locks
          where organization_id = $1 and object_type = $2 and object_id = $3 and user_id = $4`,
        [tenantId, type, id, userId],
      );
      return { released: (r.rowCount ?? 0) > 0 };
    });
  }

  /**
   * Keeps `userId`'s locks alive. Returns the items still held; an item
   * missing from the answer was lost (expired and taken, or taken over).
   */
  async heartbeat(
    tenantId: string,
    userId: string,
    items: { type: unknown; id: unknown }[],
  ): Promise<{ type: WorkLockType; id: string }[]> {
    const valid = items.filter(
      (i): i is { type: WorkLockType; id: string } =>
        isWorkLockType(i.type) && typeof i.id === "string" && UUID.test(i.id),
    );
    if (valid.length === 0) return [];
    return withOrg(this.pool, tenantId, async (c) => {
      const { rows } = await c.query<{ object_type: WorkLockType; object_id: string }>(
        `update work_locks l set heartbeat_at = now()
           from unnest($3::text[], $4::uuid[]) as k(object_type, object_id)
          where l.organization_id = $1 and l.user_id = $2
            and l.object_type = k.object_type and l.object_id = k.object_id
          returning l.object_type, l.object_id`,
        [tenantId, userId, valid.map((i) => i.type), valid.map((i) => i.id)],
      );
      return rows.map((r) => ({ type: r.object_type, id: r.object_id }));
    });
  }

  /** Every live lock in the business (optionally of one type), with the holder's name. */
  async list(tenantId: string, type?: unknown): Promise<WorkLock[]> {
    const only = isWorkLockType(type) ? type : null;
    return withOrg(this.pool, tenantId, async (c) => {
      const { rows } = await c.query<LockRow>(
        `${SELECT_LOCK}
          where l.organization_id = $1 and ($2::text is null or l.object_type = $2) and ${LIVE}
          order by l.started_at`,
        [tenantId, only],
      );
      return rows.map(toLock);
    });
  }

  /** The live lock on an item held by someone other than `userId`, if any. */
  async heldByOther(tenantId: string, userId: string, type: WorkLockType, id: string): Promise<WorkLock | null> {
    if (!UUID.test(id)) return null;
    return withOrg(this.pool, tenantId, async (c) => {
      const row = (
        await c.query<LockRow>(
          `${SELECT_LOCK}
            where l.organization_id = $1 and l.object_type = $2 and l.object_id = $3
              and l.user_id <> $4 and ${LIVE}`,
          [tenantId, type, id, userId],
        )
      ).rows[0];
      return row ? toLock(row) : null;
    });
  }

  /** Throws the 409 when someone else is working on the item. */
  async assertFree(tenantId: string, userId: string, type: WorkLockType, id: string): Promise<void> {
    const holder = await this.heldByOther(tenantId, userId, type, id);
    if (holder) throw lockedError(holder);
  }
}
