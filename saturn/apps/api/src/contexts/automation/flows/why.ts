import { DOMAIN_EVENT_TYPES, isDomainEventType, TRIGGER_EVENTS, type FlowGraph, type FlowTrigger } from "@saturn/contracts";
import type { Pool, PoolClient } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import { FlowError, UUID, uuidOr404 } from "./errors";
import { LOOKBACK_HOURS, onceForOrder, orderAgeDays, overFor, payloadFits, startOf } from "./starts";

/**
 * What happened in the business, and what automations made of it: for every
 * event the flows that wait for its kind, and for each one the run it started
 * or the reason it did not. Worked out when somebody asks, by the same rules
 * the runner starts by (`starts.ts`), so nothing has to be kept for it.
 */

const PAGE = 50;

export interface EventRow {
  id: string;
  type: string;
  version: number;
  producer: string | null;
  aggregateType: string | null;
  aggregateId: string | null;
  orderId: string | null;
  orderNumber: string | null;
  payload: Record<string, unknown>;
  occurredAt: Date;
  recordedAt: Date;
  /** Waiting to be read, open, quiet (on record only), or refused as unsound. */
  state: "waiting" | "open" | "quiet" | "refused";
  quiet: string | null;
  refused: string | null;
  correlationId: string | null;
  /** The automation run that caused it. */
  causedByRun: string | null;
  runs: number;
}
export type WhyNot = "not_read" | "refused" | "quiet" | "no_order" | "order_gone" | "not_live" | "before_live" | "other_choice" | "by_automation" | "order_over" | "order_old" | "once" | "too_old" | "soon";
export interface Consequence {
  flowId: string;
  flowName: string;
  /** The run it started. */
  run: { id: string; status: string; errorCode: string | null } | null;
  /** Without a run: why. "soon": nothing stands against it, it begins with the next pass. */
  why: WhyNot | null;
}
export interface EventDetail extends EventRow {
  flows: Consequence[];
  /** Everything of the same story, oldest first. */
  story: { events: EventRow[]; runs: { id: string; flowName: string; status: string; errorCode: string | null; startedAt: Date; eventId: string | null }[] };
}

const SELECT = `select e.*, o.order_number, (select count(*)::int from flow_runs r where r.event_id = e.id) as runs
  from outbox_events e left join orders o on o.organization_id = e.organization_id and o.id = e.order_id`;
interface Raw { [key: string]: unknown }
// The two oldest kinds hold a whole record: only its id is shown.
const shown = (type: string, { customerId, ...payload }: Record<string, unknown>, sight: Sight) =>
  type.startsWith("product.") || type === "exception.overdue" ? { id: payload.id } : sight.customers && customerId !== undefined ? { ...payload, customerId } : payload;
const toRow = (r: Raw, sight: Sight): EventRow => ({
  id: r.id as string, type: r.event_type as string, version: r.event_version as number, producer: r.producer as string | null, aggregateType: r.aggregate_type as string | null,
  aggregateId: r.aggregate_id as string | null, orderId: r.order_id as string | null, orderNumber: r.order_number as string | null, payload: shown(r.event_type as string, (r.payload ?? {}) as Record<string, unknown>, sight),
  occurredAt: (r.occurred_at ?? r.created_at) as Date, recordedAt: r.created_at as Date,
  state: r.refused ? "refused" : r.published_at === null ? "waiting" : r.quiet ? "quiet" : "open",
  quiet: r.quiet as string | null, refused: r.refused as string | null, correlationId: r.correlation_id as string | null, causedByRun: r.causation_id as string | null, runs: r.runs as number,
});

/** What of it this person may see. Ids and states only, but the domains keep those from some roles too. */
export interface Sight { customers: boolean; refunds: boolean }
const hidden = (s: Sight): string[] => [...(s.refunds ? [] : ["refund.%"]), ...(s.customers ? [] : ["customer.%"])];

export class FlowWhy {
  constructor(private readonly pool: Pool) {}

  /** Newest first. */
  async events(tenantId: string, sight: Sight, filter: { orderId?: unknown; q?: unknown; type?: unknown; state?: unknown; before?: unknown }): Promise<{ events: EventRow[]; next: string | null; types: readonly string[] }> {
    const orderId = typeof filter.orderId === "string" && filter.orderId ? uuidOr404(filter.orderId, "Order") : null;
    const type = typeof filter.type === "string" && isDomainEventType(filter.type) ? filter.type : null;
    const state = ["waiting", "open", "quiet", "refused"].includes(String(filter.state)) ? String(filter.state) : null;
    const number = typeof filter.q === "string" && filter.q.trim() ? filter.q.trim().replace(/^#/, "").slice(0, 60) : null;
    const [at, id] = typeof filter.before === "string" ? filter.before.split("~") : [];
    const from = at && id && UUID.test(id) && !Number.isNaN(Date.parse(at)) ? [at, id] : [null, null];
    const rows = await withOrg(this.pool, tenantId, async (c) => (await c.query<Raw>(
      `${SELECT} where e.organization_id = $1 and ($2::uuid is null or e.order_id = $2) and ($3::text is null or e.event_type = $3)
          and ($4::text is null or $4 = case when e.refused is not null then 'refused' when e.published_at is null then 'waiting' when e.quiet is not null then 'quiet' else 'open' end)
          and not e.event_type like any($8::text[])
          and ($7::text is null or starts_with(ltrim(o.order_number, '#'), $7))
          and ($5::timestamptz is null or (e.created_at, e.id) < ($5::timestamptz, $6::uuid))
        order by e.created_at desc, e.id desc limit ${PAGE + 1}`.replace("select e.*,", "select e.*, e.created_at::text as cursor,"), [tenantId, orderId, type, state, ...from, number, hidden(sight)])).rows);
    const page = rows.slice(0, PAGE);
    const last = page.at(-1);
    return { events: page.map((r) => toRow(r, sight)), next: rows.length > PAGE && last ? `${last.cursor}~${last.id}` : null, types: DOMAIN_EVENT_TYPES };
  }

  async event(tenantId: string, sight: Sight, id: string): Promise<EventDetail> {
    return withOrg(this.pool, tenantId, async (c) => {
      const raw = (await c.query<Raw>(`${SELECT} where e.organization_id = $1 and e.id = $2 and not e.event_type like any($3::text[])`, [tenantId, uuidOr404(id, "Event"), hidden(sight)])).rows[0];
      if (!raw) throw new FlowError("Event not found.", 404, "event-missing");
      const event = toRow(raw, sight);
      return { ...event, flows: await this.consequences(c, tenantId, event, raw.source_id as string | null, (raw.payload ?? {}) as Record<string, unknown>), story: await this.story(c, tenantId, sight, event.correlationId ?? event.id, event.orderId) };
    });
  }

  /** One request can import many orders: this order's part comes first when it is too much to show. */
  private async story(c: PoolClient, tenantId: string, sight: Sight, correlationId: string, orderId: string | null): Promise<EventDetail["story"]> {
    const events = (await c.query<Raw>(`${SELECT} where e.organization_id = $1 and e.correlation_id = $2 and not e.event_type like any($3::text[]) order by (e.order_id is not distinct from $4) desc, e.created_at, e.id limit 200`, [tenantId, correlationId, hidden(sight), orderId])).rows.map((r) => toRow(r, sight)).sort((a, b) => a.recordedAt.getTime() - b.recordedAt.getTime());
    const runs = (await c.query<Raw>(
      `select r.id, f.name, r.status, r.error_code, r.started_at, r.event_id from flow_runs r join flows f on f.id = r.flow_id
        where r.organization_id = $1 and r.correlation_id = $2 order by (r.order_id is not distinct from $3) desc, r.started_at, r.id limit 100`, [tenantId, correlationId, orderId])).rows;
    return { events, runs: runs.map((r) => ({ id: r.id as string, flowName: r.name as string, status: r.status as string, errorCode: r.error_code as string | null, startedAt: r.started_at as Date, eventId: r.event_id as string | null })) };
  }

  private async consequences(c: PoolClient, tenantId: string, e: EventRow, sourceId: string | null, payload: Record<string, unknown>): Promise<Consequence[]> {
    const triggers = (Object.keys(TRIGGER_EVENTS) as FlowTrigger[]).filter((t) => TRIGGER_EVENTS[t]?.event === e.type);
    const flows = (await c.query<{ id: string; name: string; status: string; graph: FlowGraph; before: boolean; run: string | null; run_status: string | null; error_code: string | null; other: boolean }>(
      `select f.id, f.name, f.status, v.graph, $4::timestamptz <= f.published_at as before, r.id as run, r.status as run_status, r.error_code,
              exists (select 1 from flow_runs x where x.flow_id = f.id and x.order_id = $5 and x.source_id is distinct from $3) as other
         from flows f join flow_versions v on v.flow_id = f.id and v.version = coalesce(f.live_version, f.latest_version)
         left join flow_runs r on r.flow_id = f.id and (r.source_id = $3 or r.event_id = $6)
        where f.organization_id = $1 and (r.id is not null or (f.trigger_type = any($2) and f.status in ('published', 'paused'))) order by f.created_at`,
      [tenantId, triggers, sourceId, e.occurredAt, e.orderId, e.id])).rows;
    const order = e.orderId ? (await c.query<{ status: string; created_at: Date }>("select status, created_at from orders where organization_id = $1 and id = $2", [tenantId, e.orderId])).rows[0] : undefined;
    return flows.map((f) => ({
      flowId: f.id, flowName: f.name,
      run: f.run ? { id: f.run, status: f.run_status!, errorCode: f.error_code } : null,
      why: f.run ? null : this.why(e, payload, f, order),
    }));
  }

  private why(e: EventRow, payload: Record<string, unknown>, f: { status: string; graph: FlowGraph; before: boolean; other: boolean }, order: { status: string; created_at: Date } | undefined): WhyNot {
    const start = startOf(f.graph);
    if (e.state === "refused") return "refused";
    if (!start?.config.type || !payloadFits(start, payload)) return "other_choice";
    if (e.quiet) return "quiet";
    if (!e.orderId) return "no_order";
    if (!order) return "order_gone";
    if (e.causedByRun && TRIGGER_EVENTS[start.config.type]?.notByAutomation) return "by_automation";
    if (f.status !== "published") return "not_live";
    if (f.before) return "before_live";
    if (overFor(start.config.type).includes(order.status)) return "order_over";
    const days = orderAgeDays(f.graph);
    if (days !== null && order.created_at.getTime() < Date.now() - days * 86_400_000) return "order_old";
    if (onceForOrder(start) && f.other) return "once";
    if (e.occurredAt.getTime() < Date.now() - LOOKBACK_HOURS * 3_600_000) return "too_old";
    return e.state === "waiting" ? "not_read" : "soon";
  }
}
