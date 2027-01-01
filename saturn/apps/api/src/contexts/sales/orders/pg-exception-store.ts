import { runAsServer } from "../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../infrastructure/supabase/with-org";
import { appendOutboxEvent } from "@saturn/events";
import type { Pool, PoolClient } from "pg";

import { OrderValidationError } from "./errors";
import type { ExceptionRecord, ExceptionStore, WaitingFor } from "./types";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

interface ExceptionRow {
  id: string;
  organization_id: string;
  order_id: string;
  reason_code: string;
  status: string;
  metadata: Record<string, unknown> | null;
  owner_id: string | null;
  due_at: Date;
  resolution: string | null;
  outcome?: string | null;
  resolved_at?: Date | null;
  overdue_notified_at: Date | null;
  created_at: Date;
  waiting_for?: string | null;
  waiting_since?: Date | null;
  owner_name?: string | null;
  /** Present only on list queries, which look it up for display. */
  order_number?: string | null;
}

function toRecord(row: ExceptionRow): ExceptionRecord {
  return {
    id: row.id,
    tenantId: row.organization_id,
    orderId: row.order_id,
    reasonCode: row.reason_code,
    status: row.status,
    metadata: row.metadata,
    ownerId: row.owner_id,
    dueAt: row.due_at,
    resolution: row.resolution,
    outcome: row.outcome ?? null,
    resolvedAt: row.resolved_at ?? null,
    overdueNotifiedAt: row.overdue_notified_at,
    createdAt: row.created_at,
    waitingFor: (row.waiting_for as WaitingFor | null | undefined) ?? null,
    waitingSince: row.waiting_since ?? null,
    ...(row.owner_name !== undefined ? { ownerName: row.owner_name } : {}),
    ...(row.order_number !== undefined ? { orderNumber: row.order_number } : {}),
  };
}

export class PgExceptionStore implements ExceptionStore {
  constructor(private readonly pool: Pool) {}

  async create(
    tenantId: string,
    orderId: string,
    reasonCode: string,
    dueAt: Date,
    metadata?: Record<string, unknown>,
  ): Promise<ExceptionRecord> {
    return withOrg(this.pool, tenantId, async (client) => {
      const result = await client.query<ExceptionRow>(
        `insert into exceptions (organization_id, order_id, reason_code, due_at, metadata)
         values ($1, $2, $3, $4, $5::jsonb)
         returning *`,
        [
          tenantId,
          orderId,
          reasonCode,
          dueAt,
          metadata ? JSON.stringify(metadata) : null,
        ],
      );
      return toRecord(result.rows[0]!);
    });
  }

  async createWhileOnHold(tenantId: string, orderId: string, reasonCode: string, dueAt: Date): Promise<ExceptionRecord | null> {
    return withOrg(this.pool, tenantId, async (client) => {
      const order = await client.query("select 1 from orders where organization_id = $1 and id = $2 and status = 'on_hold' for update", [tenantId, orderId]);
      if (!order.rowCount) return null;
      const made = await client.query<ExceptionRow>(
        "insert into exceptions (organization_id, order_id, reason_code, due_at) values ($1, $2, $3, $4) returning *", [tenantId, orderId, reasonCode, dueAt]);
      return toRecord(made.rows[0]!);
    });
  }

  /** Like `create`, but null when there is one already whose metadata holds `same`. Two servers at once make one. */
  async createOnce(tenantId: string, orderId: string, reasonCode: string, dueAt: Date, metadata: Record<string, unknown>, same: Record<string, unknown>): Promise<ExceptionRecord | null> {
    return withOrg(this.pool, tenantId, async (client) => {
      await client.query("select pg_advisory_xact_lock(hashtextextended($1, 13))", [`${orderId} ${reasonCode}`]);
      const result = await client.query<ExceptionRow>(
        `insert into exceptions (organization_id, order_id, reason_code, due_at, metadata)
         select $1, $2, $3, $4, $5::jsonb
          where not exists (select 1 from exceptions where organization_id = $1 and order_id = $2 and reason_code = $3 and metadata @> $6::jsonb)
         returning *`,
        [tenantId, orderId, reasonCode, dueAt, JSON.stringify(metadata), JSON.stringify(same)],
      );
      return result.rows[0] ? toRecord(result.rows[0]) : null;
    });
  }

  /** What an automation opened itself is answered: closed in its own transaction. */
  async settleOf(c: Pick<PoolClient, "query">, tenantId: string, orderId: string, reasonCode: string, same: Record<string, unknown>, resolution: string | null): Promise<void> {
    await c.query(
      `update exceptions set status = 'resolved', resolution = coalesce($5, resolution), resolved_at = now()
        where organization_id = $1 and order_id = $2 and reason_code = $3 and status = 'open' and metadata @> $4::jsonb`, [tenantId, orderId, reasonCode, JSON.stringify(same), resolution]);
  }

  async getById(tenantId: string, id: string): Promise<ExceptionRecord | null> {
    return withOrg(this.pool, tenantId, async (client) => {
      const result = await client.query<ExceptionRow>(
        `select * from exceptions where organization_id = $1 and id = $2`,
        [tenantId, id],
      );
      const row = result.rows[0];
      return row ? toRecord(row) : null;
    });
  }

  async countOpen(tenantId: string, now: Date): Promise<{ open: number; overdue: number }> {
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{ open: number; overdue: number }>(
        `select count(*)::int as open, count(*) filter (where due_at < $2)::int as overdue
           from exceptions where organization_id = $1 and status = 'open'`,
        [tenantId, now],
      );
      return r.rows[0] ?? { open: 0, overdue: 0 };
    });
  }

  async list(
    tenantId: string,
    filter: {
      status?: string;
      orderId?: string;
      waitingFor?: WaitingFor | "none";
      limit?: number;
      cursor?: { createdAt: string; id: string } | null;
    },
  ): Promise<ExceptionRecord[]> {
    return withOrg(this.pool, tenantId, async (client) => {
      const conditions = ["organization_id = $1"];
      const params: unknown[] = [tenantId];
      if (filter.status !== undefined) {
        params.push(filter.status);
        conditions.push(`status = $${params.length}`);
      }
      if (filter.orderId !== undefined) {
        params.push(filter.orderId);
        conditions.push(`order_id = $${params.length}`);
      }
      if (filter.waitingFor === "none") conditions.push("waiting_for is null");
      else if (filter.waitingFor !== undefined) {
        params.push(filter.waitingFor);
        conditions.push(`waiting_for = $${params.length}`);
      }
      if (filter.cursor) {
        params.push(filter.cursor.createdAt, filter.cursor.id);
        conditions.push(
          "(created_at, id) < ($" +
            params.length +
            "::timestamptz, $" +
            (params.length + 1) +
            "::uuid)",
        );
      }
      const limitClause =
        filter.limit === undefined
          ? ""
          : ` limit $${(params.push(filter.limit), params.length)}`;
      const result = await client.query<ExceptionRow>(
        `select exceptions.*, app_member_name(exceptions.organization_id, exceptions.owner_id) as owner_name,
                (select o.order_number from orders o
                  where o.id = exceptions.order_id
                    and o.organization_id = exceptions.organization_id) as order_number
           from exceptions where ${conditions.join(" and ")}
          order by created_at desc, id desc${limitClause}`,
        params,
      );
      return result.rows.map(toRecord);
    });
  }

  async assign(
    tenantId: string,
    id: string,
    ownerId: string,
  ): Promise<ExceptionRecord | null> {
    // Somebody who left the team still has a name here, but takes on nothing.
    const active = UUID.test(ownerId) && (await runAsServer(() => withOrg(this.pool, tenantId, (client) =>
      client.query("select 1 from memberships where organization_id = $1 and user_id = $2 and active", [tenantId, ownerId])))).rowCount === 1;
    return withOrg(this.pool, tenantId, async (client) => {
      const known = active && (await client.query<{ name: string | null }>("select app_member_name($1, $2) as name", [tenantId, ownerId])).rows[0]?.name;
      if (!known) throw new OrderValidationError("Choose somebody of your team.");
      const result = await client.query<ExceptionRow>(
        `update exceptions set owner_id = $3
          where organization_id = $1 and id = $2
          returning *`,
        [tenantId, id, ownerId],
      );
      const row = result.rows[0];
      return row ? toRecord(row) : null;
    });
  }

  async setWaiting(tenantId: string, id: string, waitingFor: WaitingFor | null, now: Date): Promise<ExceptionRecord | null> {
    return withOrg(this.pool, tenantId, async (client) => {
      const result = await client.query<ExceptionRow>(
        `update exceptions
            set waiting_since = case when $3::text is null then null when waiting_for = $3 then waiting_since else $4 end,
                waiting_for = $3
          where organization_id = $1 and id = $2 and status = 'open'
          returning *`,
        [tenantId, id, waitingFor, now],
      );
      return result.rows[0] ? toRecord(result.rows[0]) : null;
    });
  }

  async resolveOpenForOrder(
    tenantId: string,
    orderId: string,
    reasonCodes: readonly string[],
    resolution: string,
  ): Promise<number> {
    return withOrg(this.pool, tenantId, async (client) => {
      const result = await client.query(
        `update exceptions set status = 'resolved', resolution = $4
          where organization_id = $1 and order_id = $2 and status = 'open'
            and reason_code = any($3::text[])`,
        [tenantId, orderId, [...reasonCodes], resolution],
      );
      return result.rowCount ?? 0;
    });
  }

  async resolve(
    tenantId: string,
    id: string,
    resolution: string,
    decision?: { outcome: string; by: string },
  ): Promise<boolean> {
    return withOrg(this.pool, tenantId, async (client) => {
      const result = await client.query(
        `update exceptions set status = 'resolved', resolution = $3, resolved_at = now(), outcome = $4, resolved_by = $5
          where organization_id = $1 and id = $2 and status = 'open'`,
        [tenantId, id, resolution, decision?.outcome ?? null, decision?.by ?? null],
      );
      return result.rowCount === 1;
    });
  }

  /** Marks overdue exceptions notified and appends their `exception.overdue`
   * outbox event in the SAME transaction: a crash between the two can never
   * leave an exception marked-notified with no event actually queued. */
  async claimOverdue(tenantId: string, asOf: Date): Promise<ExceptionRecord[]> {
    return withOrg(this.pool, tenantId, async (client) => {
      const result = await client.query<ExceptionRow>(
        `update exceptions
            set overdue_notified_at = $2
          where organization_id = $1
            and status = 'open'
            and due_at <= $2
            and overdue_notified_at is null
          returning *`,
        [tenantId, asOf],
      );
      const records = result.rows.map(toRecord);
      for (const record of records) {
        await appendOutboxEvent(client, {
          tenantId,
          eventType: "exception.overdue",
          payload: record,
        });
      }
      return records;
    });
  }
}
