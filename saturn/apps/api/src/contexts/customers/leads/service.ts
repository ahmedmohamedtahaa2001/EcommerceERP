import { withOrg } from "../../../infrastructure/supabase/with-org";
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
  source: string | null;
  summary: string | null;
  quantity: number | null;
  nextStep: string | null;
  nextStepAt: Date | null;
  assignedAt: Date | null;
  firstResponseAt: Date | null;
  returningCustomer: boolean;
  reassignCount: number;
  createdAt: Date;
  updatedAt: Date;
}

/** What Botopia says to record from a chat: source, the request, the next step and its date. */
export interface LeadDetails {
  source?: string | null;
  summary?: string | null;
  quantity?: number | null;
  nextStep?: string | null;
  nextStepAt?: string | null;
}

function cleanDetails(input: LeadDetails): Required<{ [K in keyof LeadDetails]: unknown }> {
  const text = (v: unknown, max: number) =>
    v === null ? null : typeof v === "string" && v.trim() !== "" ? v.trim().slice(0, max) : undefined;
  const quantity =
    input.quantity === null ? null : input.quantity === undefined ? undefined : Number(input.quantity);
  if (quantity !== undefined && quantity !== null && (!Number.isInteger(quantity) || quantity <= 0)) {
    throw new LeadError("quantity must be a whole number above 0.");
  }
  let nextStepAt: Date | null | undefined = input.nextStepAt === null ? null : undefined;
  if (typeof input.nextStepAt === "string" && input.nextStepAt !== "") {
    nextStepAt = new Date(input.nextStepAt);
    if (Number.isNaN(nextStepAt.getTime())) throw new LeadError("nextStepAt must be a date.");
  }
  return {
    source: text(input.source, 60),
    summary: text(input.summary, 1000),
    quantity,
    nextStep: text(input.nextStep, 300),
    nextStepAt,
  };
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
    } & LeadDetails,
  ): Promise<LeadRecord> {
    if (!input.channel || input.channel.trim() === "") {
      throw new LeadError("A lead needs a channel.");
    }
    const details = cleanDetails(input);
    const id = randomUUID();
    const history = input.customerId ? await this.customerHistory(tenantId, input.customerId) : null;
    // Routing rules (Botopia): a returning customer goes back to the same
    // owner while that person is still active; otherwise round-robin.
    const assigneeId =
      input.assigneeId ?? history?.previousOwner ?? (await this.pickAgent(tenantId));
    const stage: LeadStage = assigneeId ? "assigned" : "new";
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<Row>(
        `insert into leads
           (id, organization_id, channel, customer_id, product_interest, stage, assignee_id,
            source, summary, quantity, next_step, next_step_at, assigned_at, returning_customer)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,
                 case when $7::uuid is null then null else now() end, $13) returning *`,
        [
          id,
          tenantId,
          input.channel.trim(),
          input.customerId ?? null,
          input.productInterest ?? null,
          stage,
          assigneeId,
          details.source ?? null,
          details.summary ?? null,
          details.quantity ?? null,
          details.nextStep ?? null,
          details.nextStepAt ?? null,
          history?.returning ?? false,
        ],
      );
      return toLead(r.rows[0]!);
    });
  }

  /**
   * The customer's past with the business: their last lead owner who is
   * still an active member, and whether they bought before (delivered order
   * or won lead) — "an old customer is back".
   */
  private async customerHistory(
    tenantId: string,
    customerId: string,
  ): Promise<{ previousOwner: string | null; returning: boolean }> {
    return withOrg(this.pool, tenantId, async (client) => {
      const owner = await client.query<{ assignee_id: string }>(
        `select l.assignee_id from leads l
           join memberships m on m.organization_id = l.organization_id and m.user_id = l.assignee_id and m.active
          where l.organization_id = $1 and l.customer_id = $2 and l.assignee_id is not null
          order by l.created_at desc limit 1`,
        [tenantId, customerId],
      );
      const bought = await client.query(
        `select 1 from orders where organization_id = $1 and customer_id = $2 and status in ('delivered','closed')
         union all
         select 1 from leads where organization_id = $1 and customer_id = $2 and stage = 'won'
         limit 1`,
        [tenantId, customerId],
      );
      return { previousOwner: owner.rows[0]?.assignee_id ?? null, returning: (bought.rowCount ?? 0) > 0 };
    });
  }

  /** Updates what was recorded from the conversation (source, request, next step). */
  async updateDetails(tenantId: string, leadId: string, input: LeadDetails & { productInterest?: string | null }): Promise<LeadRecord> {
    await this.get(tenantId, leadId);
    const d = cleanDetails(input);
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<Row>(
        `update leads set
           source = case when $3 then $4 else source end,
           summary = case when $5 then $6 else summary end,
           quantity = case when $7 then $8::int else quantity end,
           next_step = case when $9 then $10 else next_step end,
           next_step_at = case when $11 then $12::timestamptz else next_step_at end,
           product_interest = case when $13 then $14 else product_interest end,
           updated_at = now()
         where organization_id = $1 and id = $2 returning *`,
        [
          tenantId, leadId,
          d.source !== undefined, d.source ?? null,
          d.summary !== undefined, d.summary ?? null,
          d.quantity !== undefined, d.quantity ?? null,
          d.nextStep !== undefined, d.nextStep ?? null,
          d.nextStepAt !== undefined, d.nextStepAt ?? null,
          input.productInterest !== undefined, input.productInterest ?? null,
        ],
      );
      return toLead(r.rows[0]!);
    });
  }

  /**
   * SLA routing (Botopia): a lead nobody answered within `minutes` of being
   * assigned goes to the next on-shift agent. Runs on a timer as the server.
   * Returns the leads that moved.
   */
  async reassignUnanswered(minutes: number): Promise<{ leadId: string; tenantId: string; from: string | null; to: string }[]> {
    const client = await this.pool.connect();
    let due: { id: string; organization_id: string; assignee_id: string | null }[];
    try {
      due = (
        await client.query(
          `select id, organization_id, assignee_id from leads
            where stage = 'assigned' and first_response_at is null
              and assigned_at < now() - make_interval(mins => $1)
            order by assigned_at limit 200`,
          [minutes],
        )
      ).rows;
    } finally {
      client.release();
    }
    const moved: { leadId: string; tenantId: string; from: string | null; to: string }[] = [];
    for (const lead of due) {
      let next = await this.pickAgent(lead.organization_id);
      if (next === lead.assignee_id) next = await this.pickAgent(lead.organization_id);
      if (!next || next === lead.assignee_id) {
        // Nobody else to take it: restart the clock so it isn't retried every tick.
        await withOrg(this.pool, lead.organization_id, (c) =>
          c.query(
            `update leads set assigned_at = now(), reassign_count = reassign_count + 1
              where organization_id = $1 and id = $2`,
            [lead.organization_id, lead.id],
          ),
        );
        continue;
      }
      await withOrg(this.pool, lead.organization_id, (c) =>
        c.query(
          `update leads set assignee_id = $3, assigned_at = now(), reassign_count = reassign_count + 1, updated_at = now()
            where organization_id = $1 and id = $2 and stage = 'assigned' and first_response_at is null`,
          [lead.organization_id, lead.id, next],
        ),
      );
      moved.push({ leadId: lead.id, tenantId: lead.organization_id, from: lead.assignee_id, to: next });
    }
    return moved;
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
        `update leads set assignee_id=$3, assigned_at=now(), updated_at=now()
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
           assigned_at = case when $3 = 'assigned' then now() else assigned_at end,
           first_response_at = case when $3 not in ('new','assigned') then coalesce(first_response_at, now())
                                    else first_response_at end,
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
  source: string | null;
  summary: string | null;
  quantity: number | null;
  next_step: string | null;
  next_step_at: Date | null;
  assigned_at: Date | null;
  first_response_at: Date | null;
  returning_customer: boolean;
  reassign_count: number;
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
    source: row.source ?? null,
    summary: row.summary ?? null,
    quantity: row.quantity ?? null,
    nextStep: row.next_step ?? null,
    nextStepAt: row.next_step_at ?? null,
    assignedAt: row.assigned_at ?? null,
    firstResponseAt: row.first_response_at ?? null,
    returningCustomer: row.returning_customer ?? false,
    reassignCount: row.reassign_count ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
