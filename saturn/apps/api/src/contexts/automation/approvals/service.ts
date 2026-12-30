import type { Permission } from "@saturn/domain";
import type { Pool, PoolClient } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";

/**
 * Approvals (Botopia comparison, "human in the loop"): an action that needs
 * a second pair of eyes is raised as a request with a summary and payload;
 * a manager approves or rejects it with a reason. What happens on approval
 * is up to the module that raised it (it registers an `onDecided` handler
 * for its `kind`), so the request itself stays generic and fully audited.
 */

export type ApprovalStatus = "pending" | "approved" | "rejected" | "cancelled";

export interface ApprovalRequest {
  id: string;
  kind: string;
  subjectType: string;
  subjectId: string | null;
  summary: string;
  payload: Record<string, unknown>;
  amountMinor: number | null;
  status: ApprovalStatus;
  requestedBy: string | null;
  requestedByName: string | null;
  decidedBy: string | null;
  decidedByName: string | null;
  decisionReason: string | null;
  createdAt: Date;
  decidedAt: Date | null;
}

export class ApprovalError extends Error {
  readonly statusCode: number;
  readonly code = "approval-invalid";
  constructor(message: string, statusCode = 422) {
    super(message);
    this.name = "ApprovalError";
    this.statusCode = statusCode;
  }
}

type DecidedHandler = (
  tenantId: string,
  request: ApprovalRequest,
  client: PoolClient,
) => Promise<void>;

const SELECT = `select a.id, a.kind, a.subject_type, a.subject_id, a.summary, a.payload, a.amount_minor,
                       a.status, a.requested_by, ru.full_name as requested_by_name, a.decided_by,
                       du.full_name as decided_by_name, a.decision_reason, a.created_at, a.decided_at
                  from approval_requests a
                  left join users ru on ru.id = a.requested_by
                  left join users du on du.id = a.decided_by`;

const toRequest = (r: Record<string, unknown>): ApprovalRequest => ({
  id: r.id as string,
  kind: r.kind as string,
  subjectType: r.subject_type as string,
  subjectId: (r.subject_id as string | null) ?? null,
  summary: r.summary as string,
  payload: (r.payload as Record<string, unknown>) ?? {},
  amountMinor: r.amount_minor === null ? null : Number(r.amount_minor),
  status: r.status as ApprovalStatus,
  requestedBy: (r.requested_by as string | null) ?? null,
  requestedByName: (r.requested_by_name as string | null) ?? null,
  decidedBy: (r.decided_by as string | null) ?? null,
  decidedByName: (r.decided_by_name as string | null) ?? null,
  decisionReason: (r.decision_reason as string | null) ?? null,
  createdAt: r.created_at as Date,
  decidedAt: (r.decided_at as Date | null) ?? null,
});

export class ApprovalService {
  private readonly handlers = new Map<string, DecidedHandler>();

  constructor(private readonly pool: Pool) {}

  /** Registers what happens when a request of `kind` is approved or rejected. */
  onDecided(kind: string, handler: DecidedHandler): void {
    this.handlers.set(kind, handler);
  }

  /** The right a kind needs instead of `approvals:decide`. */
  readonly rightFor: Record<string, Permission> = { "order.cancel": "orders:approve_cancel" };

  /** Raises a request inside the caller's transaction (so it lands with the change it guards). */
  async raise(
    client: PoolClient,
    tenantId: string,
    input: {
      kind: string;
      subjectType: string;
      subjectId: string | null;
      summary: string;
      payload?: Record<string, unknown>;
      amountMinor?: number | null;
      requestedBy: string | null;
    },
  ): Promise<string> {
    const { rows } = await client.query<{ id: string }>(
      `insert into approval_requests
         (organization_id, kind, subject_type, subject_id, summary, payload, amount_minor, requested_by)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
      [
        tenantId,
        input.kind,
        input.subjectType,
        input.subjectId,
        input.summary.slice(0, 500),
        JSON.stringify(input.payload ?? {}),
        input.amountMinor ?? null,
        input.requestedBy,
      ],
    );
    return rows[0]!.id;
  }

  async list(tenantId: string, status: unknown, limit = 200): Promise<ApprovalRequest[]> {
    const filter = ["pending", "approved", "rejected", "cancelled"].includes(status as string) ? status : null;
    return withOrg(this.pool, tenantId, async (c) => {
      const { rows } = await c.query(
        `${SELECT} where a.organization_id = $1 and ($2::text is null or a.status = $2)
          order by case when a.status = 'pending' then a.created_at end asc, a.decided_at desc nulls last
          limit $3`,
        [tenantId, filter, limit],
      );
      return rows.map(toRequest);
    });
  }

  async get(tenantId: string, id: string): Promise<ApprovalRequest> {
    const row = await withOrg(this.pool, tenantId, async (c) =>
      (await c.query(`${SELECT} where a.organization_id = $1 and a.id = $2`, [tenantId, id])).rows[0],
    );
    if (!row) throw new ApprovalError("Approval request not found.", 404);
    return toRequest(row);
  }

  /**
   * Approves or rejects. Nobody approves their own request, except an owner
   * (so a one-person business isn't blocked). Rejection needs a reason.
   */
  async decide(
    tenantId: string,
    id: string,
    decider: { userId: string; isOwner: boolean },
    input: { decision?: unknown; reason?: unknown },
  ): Promise<ApprovalRequest> {
    const decision = input.decision;
    if (decision !== "approved" && decision !== "rejected") {
      throw new ApprovalError("decision must be approved or rejected.");
    }
    const reason = typeof input.reason === "string" ? input.reason.trim().slice(0, 500) : "";
    if (decision === "rejected" && reason === "") {
      throw new ApprovalError("Say why it's rejected, so the requester knows what to change.");
    }
    await withOrg(this.pool, tenantId, async (c) => {
      const current = (
        await c.query<{ status: string; requested_by: string | null; kind: string }>(
          "select status, requested_by, kind from approval_requests where organization_id = $1 and id = $2 for update",
          [tenantId, id],
        )
      ).rows[0];
      if (!current) throw new ApprovalError("Approval request not found.", 404);
      if (current.status !== "pending") throw new ApprovalError("This request was already decided.", 409);
      if (current.requested_by === decider.userId && !decider.isOwner) {
        throw new ApprovalError("You can't approve your own request; ask another manager.", 403);
      }
      await c.query(
        `update approval_requests set status = $3, decided_by = $4, decision_reason = $5, decided_at = now()
          where organization_id = $1 and id = $2`,
        [tenantId, id, decision, decider.userId, reason || null],
      );
      const handler = this.handlers.get(current.kind);
      if (handler) {
        const updated = (await c.query(`${SELECT} where a.organization_id = $1 and a.id = $2`, [tenantId, id])).rows[0];
        await handler(tenantId, toRequest(updated), c);
      }
    });
    return this.get(tenantId, id);
  }

  async pendingCount(tenantId: string): Promise<number> {
    return withOrg(this.pool, tenantId, async (c) =>
      Number(
        (await c.query<{ n: string }>(
          "select count(*) as n from approval_requests where organization_id = $1 and status = 'pending'",
          [tenantId],
        )).rows[0]!.n,
      ),
    );
  }
}
