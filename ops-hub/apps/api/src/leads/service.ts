import { withOrg } from "../supabase/with-org";
import { randomUUID } from "node:crypto";

import type { Pool } from "pg";

export class LeadError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 422) {
    super(message);
    this.name = "LeadError";
    this.statusCode = statusCode;
  }
}

export const LEAD_STAGES = [
  "new",
  "assigned",
  "in_contact",
  "qualified",
  "follow_up",
  "quote",
  "order_created",
  "payment_pending",
  "won",
  "lost",
] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];

export const LOST_REASONS = [
  "purchased_elsewhere",
  "price",
  "stock",
  "delivery",
  "no_response",
] as const;
export type LostReason = (typeof LOST_REASONS)[number];

/** Allowed moves between stages (MR-05). `won` and `lost` are terminal. */
export const LEAD_TRANSITIONS: Record<LeadStage, LeadStage[]> = {
  new: ["assigned", "lost"],
  assigned: ["in_contact", "lost"],
  in_contact: ["qualified", "follow_up", "lost"],
  follow_up: ["in_contact", "qualified", "lost"],
  qualified: ["quote", "follow_up", "lost"],
  quote: ["order_created", "follow_up", "lost"],
  order_created: ["payment_pending", "won", "lost"],
  payment_pending: ["won", "lost"],
  won: [],
  lost: [],
};

/** True when a lead may move from one stage to another. */
export function canMoveLead(from: LeadStage, to: LeadStage): boolean {
  return LEAD_TRANSITIONS[from].includes(to);
}

export interface LeadRecord {
  id: string;
  channel: string;
  customerId: string | null;
  productInterest: string | null;
  stage: LeadStage;
  assigneeId: string | null;
  orderId: string | null;
  lostReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Routing settings (MR-06), stored under `leads.routing`. */
export interface LeadRoutingConfig {
  /** Membership role whose members take leads. */
  agentRole: string;
  /** Agents who are off shift and must not be given new leads. */
  offShiftUserIds: string[];
}

export const DEFAULT_LEAD_ROUTING: LeadRoutingConfig = {
  agentRole: "sales_agent",
  offShiftUserIds: [],
};
export const LEAD_ROUTING_KEY = "leads.routing";
export const LEAD_ROUTING_CURSOR_KEY = "leads.routing.last";

/** Fills missing routing fields with the defaults. */
export function resolveRoutingConfig(
  stored: Partial<LeadRoutingConfig>,
): LeadRoutingConfig {
  return {
    agentRole:
      typeof stored.agentRole === "string" && stored.agentRole !== ""
        ? stored.agentRole
        : DEFAULT_LEAD_ROUTING.agentRole,
    offShiftUserIds: Array.isArray(stored.offShiftUserIds)
      ? stored.offShiftUserIds.map(String)
      : DEFAULT_LEAD_ROUTING.offShiftUserIds,
  };
}

/**
 * The next agent in a fixed order after `last`, skipping agents not in
 * `agents`. Returns null when there is no one to take the lead (MR-06).
 */
export function nextRoundRobin(
  agents: string[],
  last: string | null,
): string | null {
  if (agents.length === 0) return null;
  const sorted = [...agents].sort();
  const index = last === null ? -1 : sorted.indexOf(last);
  return sorted[(index + 1) % sorted.length] ?? null;
}

export class LeadService {
  constructor(
    private readonly pool: Pool,
    private readonly settings?: {
      get<T>(tenantId: string, key: string, fallback: T): Promise<T>;
      set<T>(tenantId: string, key: string, value: T): Promise<T>;
    },
  ) {}

  /** The next agent for a new lead, round-robin over the on-shift agents. */
  async pickAgent(tenantId: string): Promise<string | null> {
    const stored = this.settings
      ? await this.settings.get<Partial<LeadRoutingConfig>>(tenantId, LEAD_ROUTING_KEY, {})
      : {};
    const config = resolveRoutingConfig(stored);
    const agents = await withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{ user_id: string }>(
        `select user_id from memberships
          where organization_id=$1 and role=$2 and active = true`,
        [tenantId, config.agentRole],
      );
      return r.rows
        .map((row) => row.user_id)
        .filter((id) => !config.offShiftUserIds.includes(id));
    });
    const last = this.settings
      ? await this.settings.get<string | null>(tenantId, LEAD_ROUTING_CURSOR_KEY, null)
      : null;
    const chosen = nextRoundRobin(agents, last);
    if (chosen !== null && this.settings) {
      await this.settings.set(tenantId, LEAD_ROUTING_CURSOR_KEY, chosen);
    }
    return chosen;
  }

  async create(
    tenantId: string,
    input: {
      channel: string;
      customerId?: string | null;
      productInterest?: string | null;
      assigneeId?: string | null;
    },
  ): Promise<LeadRecord> {
    if (!input.channel || input.channel.trim() === "") {
      throw new LeadError("A lead needs a channel.");
    }
    const id = randomUUID();
    const assigneeId = input.assigneeId ?? (await this.pickAgent(tenantId));
    const stage: LeadStage = assigneeId ? "assigned" : "new";
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<Row>(
        `insert into leads
           (id, organization_id, channel, customer_id, product_interest, stage, assignee_id)
         values ($1,$2,$3,$4,$5,$6,$7) returning *`,
        [
          id,
          tenantId,
          input.channel.trim(),
          input.customerId ?? null,
          input.productInterest ?? null,
          stage,
          assigneeId,
        ],
      );
      return toLead(r.rows[0]!);
    });
  }

  async get(tenantId: string, leadId: string): Promise<LeadRecord> {
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<Row>(
        `select * from leads where organization_id=$1 and id=$2`,
        [tenantId, leadId],
      );
      const row = r.rows[0];
      if (!row) throw new LeadError("Lead not found.", 404);
      return toLead(row);
    });
  }

  async list(
    tenantId: string,
    filter: {
      stage?: string;
      assigneeId?: string;
      limit: number;
      cursor?: { createdAt: string; id: string } | null;
    },
  ): Promise<LeadRecord[]> {
    return withOrg(this.pool, tenantId, async (client) => {
      const conditions = ["organization_id = $1"];
      const params: unknown[] = [tenantId];
      if (filter.stage) {
        params.push(filter.stage);
        conditions.push(`stage = $${params.length}`);
      }
      if (filter.assigneeId) {
        params.push(filter.assigneeId);
        conditions.push(`assignee_id = $${params.length}`);
      }
      if (filter.cursor) {
        params.push(filter.cursor.createdAt, filter.cursor.id);
        conditions.push(
          `(created_at, id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`,
        );
      }
      params.push(filter.limit);
      const r = await client.query<Row>(
        `select * from leads where ${conditions.join(" and ")}
          order by created_at desc, id desc limit $${params.length}`,
        params,
      );
      return r.rows.map(toLead);
    });
  }

  /** Gives an open lead to another agent (MR-07). Closed leads cannot move. */
  async reassign(
    tenantId: string,
    leadId: string,
    assigneeId: string,
  ): Promise<LeadRecord> {
    if (!assigneeId) throw new LeadError("Reassigning a lead needs an assignee.");
    const current = await this.get(tenantId, leadId);
    if (current.stage === "won" || current.stage === "lost") {
      throw new LeadError(`A ${current.stage} lead cannot be reassigned.`);
    }
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<Row>(
        `update leads set assignee_id=$3, updated_at=now()
          where organization_id=$1 and id=$2 returning *`,
        [tenantId, leadId, assigneeId],
      );
      return toLead(r.rows[0]!);
    });
  }

  /**
   * Per-agent sales scorecard (MR-08): leads assigned, won, lost, open and
   * the conversion rate (won ÷ closed). Response time and repeat purchase are
   * not recorded yet, so they are not reported here.
   */
  async agentScorecard(tenantId: string): Promise<
    {
      assigneeId: string;
      assigned: number;
      won: number;
      lost: number;
      open: number;
      conversionRate: number;
    }[]
  > {
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{
        assignee_id: string;
        assigned: string;
        won: string;
        lost: string;
        open: string;
      }>(
        `select assignee_id,
                count(*)::text as assigned,
                count(*) filter (where stage='won')::text as won,
                count(*) filter (where stage='lost')::text as lost,
                count(*) filter (where stage not in ('won','lost'))::text as open
           from leads
          where organization_id=$1 and assignee_id is not null
          group by assignee_id
          order by assignee_id`,
        [tenantId],
      );
      return r.rows.map((row) => {
        const won = Number(row.won);
        const lost = Number(row.lost);
        const closed = won + lost;
        return {
          assigneeId: row.assignee_id,
          assigned: Number(row.assigned),
          won,
          lost,
          open: Number(row.open),
          conversionRate: closed === 0 ? 0 : Math.round((won / closed) * 1000) / 1000,
        };
      });
    });
  }

  /** Open leads per assignee (MR-07): the supervisor's workload view. */
  async workload(tenantId: string): Promise<
    { assigneeId: string | null; openLeads: number }[]
  > {
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{ assignee_id: string | null; open_leads: string }>(
        `select assignee_id, count(*)::text as open_leads
           from leads
          where organization_id=$1 and stage not in ('won','lost')
          group by assignee_id
          order by count(*) desc, assignee_id nulls last`,
        [tenantId],
      );
      return r.rows.map((row) => ({
        assigneeId: row.assignee_id,
        openLeads: Number(row.open_leads),
      }));
    });
  }

  /**
   * Moves a lead to a new stage. `assigned` needs an assignee, `won` needs
   * the order it became, and `lost` needs a reason from the fixed list.
   */
  async moveStage(
    tenantId: string,
    leadId: string,
    to: LeadStage,
    options: {
      assigneeId?: string | null;
      orderId?: string | null;
      lostReason?: string | null;
    } = {},
  ): Promise<LeadRecord> {
    if (!(LEAD_STAGES as readonly string[]).includes(to)) {
      throw new LeadError(`Unknown stage "${to}".`);
    }
    const current = await this.get(tenantId, leadId);
    if (!canMoveLead(current.stage, to)) {
      throw new LeadError(`Cannot move a lead from ${current.stage} to ${to}.`);
    }
    if (to === "assigned" && !options.assigneeId) {
      throw new LeadError("Assigning a lead needs an assignee.");
    }
    if (to === "lost") {
      if (!(LOST_REASONS as readonly string[]).includes(options.lostReason ?? "")) {
        throw new LeadError("A lost lead needs a reason from the list.");
      }
    }
    if (to === "won") {
      if (!options.orderId) {
        throw new LeadError("A won lead must be linked to its order.");
      }
      const found = await withOrg(this.pool, tenantId, async (client) => {
        const r = await client.query(
          `select 1 from orders where organization_id=$1 and id=$2`,
          [tenantId, options.orderId],
        );
        return (r.rowCount ?? 0) > 0;
      });
      if (!found) throw new LeadError("Order not found.", 404);
    }

    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<Row>(
        `update leads set
           stage = $3,
           assignee_id = coalesce($4::uuid, assignee_id),
           order_id = coalesce($5::uuid, order_id),
           lost_reason = case when $3 = 'lost' then $6 else lost_reason end,
           updated_at = now()
         where organization_id=$1 and id=$2
         returning *`,
        [
          tenantId,
          leadId,
          to,
          options.assigneeId ?? null,
          options.orderId ?? null,
          options.lostReason ?? null,
        ],
      );
      return toLead(r.rows[0]!);
    });
  }
}

interface Row {
  id: string;
  channel: string;
  customer_id: string | null;
  product_interest: string | null;
  stage: string;
  assignee_id: string | null;
  order_id: string | null;
  lost_reason: string | null;
  created_at: Date;
  updated_at: Date;
}

function toLead(row: Row): LeadRecord {
  return {
    id: row.id,
    channel: row.channel,
    customerId: row.customer_id,
    productInterest: row.product_interest,
    stage: row.stage as LeadStage,
    assigneeId: row.assignee_id,
    orderId: row.order_id,
    lostReason: row.lost_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
