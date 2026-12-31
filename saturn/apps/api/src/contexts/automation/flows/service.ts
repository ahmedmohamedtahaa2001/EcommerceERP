import { asksForConfirmation, CUSTOMER_STEPS, FLOW_TRIGGERS, flowProblems, readGraph, RUN_STATUSES, type FlowGraph, type FlowStatus, type RunStatus } from "@saturn/contracts";
import type { Pool, PoolClient, QueryResultRow } from "pg";

import { notTold } from "../recipes/once-per-event";
import { runAsServer } from "../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../infrastructure/supabase/with-org";
import { FlowError, UUID, uuidOr404 } from "./errors";
import { ordersNow } from "./facts";
import { previewFlow, SAMPLE_ORDER, type PreviewStep } from "./preview";

/** Drawing, publishing and watching flows. Carrying them out is `runner.ts`. */

export interface FlowRow {
  id: string;
  name: string;
  status: FlowStatus;
  trigger: string;
  /** The state it starts at, for a trigger that has one. */
  triggerIs: string | null;
  latestVersion: number;
  liveVersion: number | null;
  publishedAt: Date | null;
  publishedBy: string | null;
  updatedAt: Date;
  runs: { total: number; active: number; completed: number; failed: number; cancelled: number };
  lastRunAt: Date | null;
  /** Failed runs nobody has dealt with yet. */
  attention: number;
  /** The last runs that ended all failed, and nobody has looked at them. */
  failing: boolean;
}
/** A live flow a person may start for one order. */
export interface StartableFlow {
  id: string;
  name: string;
  steps: string[];
  /** What it would write to the customer, before the order's words are filled in. */
  texts: string[];
  writes: boolean;
  ships: boolean;
  /** It gives the call to somebody, which only who leads the callers may do. */
  assigns: boolean;
  /** One run for an order, ever. */
  once: boolean;
}
/** What the person who starts a flow may do themselves. */
export interface Starter { ship: boolean; assign: boolean }
export interface RunFilter {
  flowId?: string | undefined;
  orderId?: string | undefined;
  /** A state, "active", or "attention": failed and nobody has dealt with it. */
  view?: string | undefined;
  /** The beginning of an order number. */
  q?: string | undefined;
  trigger?: string | undefined;
  reason?: string | undefined;
  /** Days in Egypt, both included. */
  from?: string | undefined;
  to?: string | undefined;
  before?: string | undefined;
}
export interface RunStats {
  days: number;
  started: number;
  completed: number;
  failed: number;
  cancelled: number;
  /** Of those that ended by themselves. Null: none did. */
  completedPercent: number | null;
  /** Now, whenever they began. */
  active: number;
  attention: number;
  /** Runs that should have gone on more than five minutes ago. */
  overdue: number;
  /** Half of the runs began within this time after their event. */
  startSeconds: number | null;
  reasons: { code: string; runs: number }[];
}
export interface FlowDetail extends FlowRow {
  version: number;
  graph: FlowGraph;
  versions: { version: number; createdAt: Date; createdBy: string | null; live: boolean }[];
}
export interface RunRow {
  id: string;
  flowId: string;
  flowName: string;
  version: number;
  orderId: string;
  orderNumber: string;
  status: RunStatus;
  waitingFor: string | null;
  resumeAt: Date | null;
  nodeId: string;
  attempt: number;
  errorCode: string | null;
  errorDetail: string | null;
  startedAt: Date;
  finishedAt: Date | null;
  trigger: string;
  triggerIs: string | null;
  /** When the thing happened that started it. */
  eventAt: Date | null;
  /** Who started it by hand. */
  startedBy: string | null;
  /** Failed, and a person said it is dealt with. */
  handledAt: Date | null;
  handledBy: string | null;
}
export interface RunStep {
  id: string;
  nodeId: string;
  kind: string;
  attempt: number;
  status: "running" | "waiting" | "done" | "failed";
  exit: string | null;
  output: Record<string, unknown>;
  errorCode: string | null;
  errorDetail: string | null;
  channel: string | null;
  /** What the provider reported about the message later. */
  delivery: string | null;
  deliveryProblem: string | null;
  startedAt: Date;
  finishedAt: Date | null;
}

/** After these the step may already have reached the customer: a repeat needs a person's yes. */
export const MAY_REPEAT: readonly string[] = ["no_answer", "cut_off", "step_error", "ship_unclear", "settled"];
/** Ends that a person may settle: nobody knows whether it happened. */
export const UNCLEAR: readonly string[] = ["no_answer", "cut_off", "ship_unclear"];
const PAGE = 50;
/** So many failed runs one after the other: the flow itself is broken, not one order. */
export const FAILING_RUNS = 3;
/** A failed run somebody still has to look at. */
export const NEEDS_PERSON = "r.status = 'failed' and r.handled_at is null and r.error_code is distinct from 'settled'";
/** Whether flow `f` keeps failing. */
export const IS_FAILING = `(select count(*) = ${FAILING_RUNS} and bool_and(${NEEDS_PERSON}) from
  (select * from flow_runs where flow_id = f.id and status in ('completed', 'failed') order by finished_at desc limit ${FAILING_RUNS}) r)`;
const HAND_STARTS_A_DAY = 5;

const FLOW_SQL = `
  select f.id, f.name, f.status, f.trigger_type, f.latest_version, f.live_version, f.published_at, f.updated_at,
         app_member_name(f.organization_id, f.published_by) as published_name, r.*, v.trigger_is,
         (select count(*)::int from flow_runs r where r.flow_id = f.id and ${NEEDS_PERSON}) as attention, ${IS_FAILING} as failing
    from flows f
    left join lateral (select n #>> '{config,is}' as trigger_is from flow_versions fv, jsonb_array_elements(fv.graph -> 'nodes') n
                        where fv.flow_id = f.id and fv.version = coalesce(f.live_version, f.latest_version) and n ->> 'kind' = 'trigger' limit 1) v on true
    left join lateral (select count(*)::int as total, count(*) filter (where status in ('pending', 'running', 'waiting'))::int as active,
                              count(*) filter (where status = 'completed')::int as completed, count(*) filter (where status = 'failed')::int as failed,
                              count(*) filter (where status = 'cancelled')::int as stopped, max(started_at) as last_run
                         from flow_runs where flow_id = f.id) r on true`;
const toFlow = (r: QueryResultRow): FlowRow => ({
  id: r.id, name: r.name, status: r.status, trigger: r.trigger_type, triggerIs: r.trigger_is, latestVersion: r.latest_version, liveVersion: r.live_version,
  publishedAt: r.published_at, publishedBy: r.published_name, updatedAt: r.updated_at,
  runs: { total: r.total, active: r.active, completed: r.completed, failed: r.failed, cancelled: r.stopped }, lastRunAt: r.last_run,
  attention: r.attention, failing: r.failing,
});
const RUN_SQL = `
  select r.*, to_char(r.started_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_at, f.name as flow_name, o.order_number, w.type as trigger_type, w.is as trigger_is,
         app_member_name(r.organization_id, r.started_by) as started_name, app_member_name(r.organization_id, r.handled_by) as handled_name
    from flow_runs r join flows f on f.id = r.flow_id join orders o on o.id = r.order_id
    left join lateral (select n #>> '{config,type}' as type, n #>> '{config,is}' as is from flow_versions fv, jsonb_array_elements(fv.graph -> 'nodes') n
                        where fv.flow_id = r.flow_id and fv.version = r.version and n ->> 'kind' = 'trigger' limit 1) w on true`;
const toRun = (r: QueryResultRow): RunRow => ({
  id: r.id, flowId: r.flow_id, flowName: r.flow_name, version: r.version, orderId: r.order_id, orderNumber: r.order_number, status: r.status,
  waitingFor: r.waiting_for, resumeAt: r.status === "waiting" ? r.resume_at : null, nodeId: r.node_id, attempt: r.attempt,
  errorCode: r.error_code, errorDetail: r.error_detail, startedAt: r.started_at, finishedAt: r.finished_at,
  trigger: r.trigger_type ?? "", triggerIs: r.trigger_is, eventAt: r.event_at, startedBy: r.started_name, handledAt: r.handled_at, handledBy: r.handled_name,
});

export class FlowService {
  constructor(private readonly pool: Pool) {}

  async list(tenantId: string): Promise<FlowRow[]> {
    return withOrg(this.pool, tenantId, async (c) =>
      (await c.query(`${FLOW_SQL} where f.organization_id = $1 order by f.status = 'archived', f.updated_at desc`, [tenantId])).rows.map(toFlow));
  }

  /** The flow with one of its versions; the newest when none is named. */
  async get(tenantId: string, id: string, version?: number): Promise<FlowDetail> {
    return withOrg(this.pool, tenantId, (c) => this.detail(c, tenantId, id, version));
  }

  private async detail(c: PoolClient, tenantId: string, id: string, version?: number): Promise<FlowDetail> {
    const row = (await c.query(`${FLOW_SQL} where f.organization_id = $1 and f.id = $2`, [tenantId, uuidOr404(id, "Flow")])).rows[0];
    if (!row) throw new FlowError("Flow not found.", 404, "flow-missing");
    const flow = toFlow(row);
    const wanted = version ?? flow.latestVersion;
    const versions = (await c.query<{ version: number; created_at: Date; by: string | null }>(
      "select version, created_at, app_member_name(organization_id, created_by) as by from flow_versions where flow_id = $1 order by version desc limit 100", [id])).rows;
    const graph = (await c.query<{ graph: FlowGraph }>("select graph from flow_versions where flow_id = $1 and version = $2", [id, wanted])).rows[0]?.graph;
    if (!graph) throw new FlowError("This version does not exist.", 404, "flow-missing");
    return { ...flow, version: wanted, graph, versions: versions.map((v) => ({ version: v.version, createdAt: v.created_at, createdBy: v.by, live: v.version === flow.liveVersion })) };
  }

  /** A new flow is a draft: it does nothing until it is published. */
  async create(tenantId: string, userId: string | null, input: { name?: unknown; graph?: unknown }): Promise<FlowDetail> {
    const name = flowName(input.name);
    const graph = flowGraph(input.graph);
    return withOrg(this.pool, tenantId, async (c) => {
      const { id } = (await c.query<{ id: string }>(
        "insert into flows (organization_id, name, trigger_type, created_by) values ($1, $2, $3, $4) returning id", [tenantId, name, triggerOf(graph), userId])).rows[0]!;
      await this.addVersion(c, tenantId, id, 1, graph, userId);
      return this.detail(c, tenantId, id);
    });
  }

  /**
   * Saves a new version. What runs now keeps the live one until this is
   * published. `from` is the version the person was editing.
   */
  async save(tenantId: string, userId: string | null, id: string, input: { name?: unknown; graph?: unknown; from?: unknown }): Promise<FlowDetail> {
    const name = flowName(input.name);
    const graph = flowGraph(input.graph);
    return withOrg(this.pool, tenantId, async (c) => {
      const flow = await this.locked(c, tenantId, id);
      if (flow.status === "archived") throw new FlowError("Bring the flow back from the archive first.", 409, "flow-archived");
      if (input.from !== flow.latest_version) throw new FlowError("Someone saved a newer version meanwhile. Open it again.", 409, "flow-changed");
      const last = await this.detail(c, tenantId, id);
      if (JSON.stringify(last.graph) === JSON.stringify(graph)) {
        await c.query("update flows set name = $2, updated_at = now() where id = $1", [id, name]);
        return this.detail(c, tenantId, id);
      }
      await this.addVersion(c, tenantId, id, flow.latest_version + 1, graph, userId);
      await c.query("update flows set name = $2, latest_version = latest_version + 1, updated_at = now(), trigger_type = case when live_version is null then $3 else trigger_type end where id = $1",
        [id, name, triggerOf(graph)]);
      return this.detail(c, tenantId, id);
    });
  }

  /** Puts the newest version to work, for events from now on. `version` is the one the person has read; without it, the newest. */
  async publish(tenantId: string, userId: string | null, id: string, version?: unknown): Promise<FlowDetail> {
    return withOrg(this.pool, tenantId, async (c) => {
      const flow = await this.locked(c, tenantId, id);
      if (flow.status === "archived") throw new FlowError("Bring the flow back from the archive first.", 409, "flow-archived");
      if (version !== undefined && version !== flow.latest_version) throw new FlowError("Someone saved a newer version meanwhile. Open it again.", 409, "flow-changed");
      const { graph } = await this.detail(c, tenantId, id);
      const live = (await c.query<{ graph: FlowGraph }>("select v.graph from flows f join flow_versions v on v.flow_id = f.id and v.version = f.live_version where f.id = $1 and f.status = 'published'", [id])).rows[0]?.graph;
      const problems = [...flowProblems(graph), ...(await this.missing(c, tenantId, graph))];
      if (problems.length > 0) throw new FlowError("The flow is not ready yet.", 422, "flow-problems", problems);
      await c.query(
        `update flows set status = 'published', live_version = latest_version, trigger_type = $2, published_by = $3, updated_at = now(),
                -- A new version of a running flow leaves no gap. One that stood still, or that listens
                -- to anything else than before, starts from now: what happened earlier is not its news.
                published_at = case when $4 then published_at else now() end
          where id = $1`, [id, triggerOf(graph), userId, live !== undefined && listensTo(live) === listensTo(graph)]);
      return this.detail(c, tenantId, id);
    });
  }

  /** Goes on with the version that was live when it was paused, for events from now on. Newer drafts stay drafts. */
  async resume(tenantId: string, userId: string | null, id: string): Promise<FlowDetail> {
    return withOrg(this.pool, tenantId, async (c) => {
      const flow = await this.locked(c, tenantId, id);
      if (flow.status !== "paused" || flow.live_version === null) throw new FlowError("The flow is not in a state for this.", 409, "flow-state");
      const { graph } = await this.detail(c, tenantId, id, flow.live_version);
      const problems = [...flowProblems(graph), ...(await this.missing(c, tenantId, graph))];
      if (problems.length > 0) throw new FlowError("The flow is not ready yet.", 422, "flow-problems", problems);
      await c.query("update flows set status = 'published', trigger_type = $2, published_by = $3, published_at = now(), updated_at = now() where id = $1", [id, triggerOf(graph), userId]);
      return this.detail(c, tenantId, id);
    });
  }

  /** Paused and archived flows start nothing new. Runs under way go on, unless they are stopped too. */
  async setStatus(tenantId: string, id: string, to: "paused" | "archived" | "draft"): Promise<{ before: FlowStatus; flow: FlowDetail }> {
    return withOrg(this.pool, tenantId, async (c) => {
      const flow = await this.locked(c, tenantId, id);
      const allowed = to === "paused" ? flow.status === "published" : to === "archived" ? flow.status !== "archived" : flow.status === "archived";
      if (!allowed) throw new FlowError("The flow is not in a state for this.", 409, "flow-state");
      await c.query("update flows set status = $2, updated_at = now() where id = $1", [id, to]);
      return { before: flow.status, flow: await this.detail(c, tenantId, id) };
    });
  }

  async duplicate(tenantId: string, userId: string | null, id: string): Promise<FlowDetail> {
    const source = await this.get(tenantId, id);
    return this.create(tenantId, userId, { name: `${source.name.slice(0, 74)} (2)`, graph: source.graph });
  }

  /** What a flow points at that is not there any more. */
  private async missing(c: PoolClient, tenantId: string, graph: FlowGraph): Promise<{ nodeId: string; code: string }[]> {
    const out: { nodeId: string; code: string }[] = [];
    const have = async (sql: string, ids: (string | undefined)[]) => {
      const given = [...new Set(ids.filter((x): x is string => !!x))];
      if (given.length === 0) return new Set<string>();
      return new Set((await c.query<{ id: string }>(sql, [tenantId, given])).rows.map((r) => r.id));
    };
    const nodes = graph.nodes;
    const tags = await have("select id::text from tags where organization_id = $1 and id::text = any($2) and archived_at is null", nodes.flatMap((n) => [...(n.config.add ?? []), ...(n.config.remove ?? [])]));
    const offers = await have("select id::text from upsell_offers where organization_id = $1 and id::text = any($2) and active", nodes.map((n) => n.config.offerId));
    const people = await have("select user_id::text as id from memberships where organization_id = $1 and user_id::text = any($2) and active", nodes.map((n) => n.config.userId));
    for (const n of nodes) {
      if (n.kind === "tag" && [...(n.config.add ?? []), ...(n.config.remove ?? [])].some((t) => !tags.has(t))) out.push({ nodeId: n.id, code: "tag_gone" });
      if (n.kind === "upsell" && n.config.offerId && !offers.has(n.config.offerId)) out.push({ nodeId: n.id, code: "offer_gone" });
      if ((n.kind === "assign" || n.kind === "issue") && n.config.userId && !people.has(n.config.userId)) out.push({ nodeId: n.id, code: "person_gone" });
    }
    return out;
  }

  /** WhatsApp templates the live flows send, for the list of templates. */
  async templateUses(tenantId: string): Promise<{ place: string; name: string; values: number; on: boolean }[]> {
    return withOrg(this.pool, tenantId, async (c) =>
      (await c.query<{ status: string; graph: FlowGraph }>(
        `select f.status, v.graph from flows f join flow_versions v on v.flow_id = f.id and v.version = coalesce(f.live_version, f.latest_version)
          where f.organization_id = $1 and f.status <> 'archived'`, [tenantId])).rows.flatMap(({ status, graph }) =>
        graph.nodes.flatMap((n) => n.config.template ? [{ place: "flow", name: n.config.template, values: (n.config.params ?? []).length, on: status === "published" }] : [])));
  }

  /** What the flow would do with an order, without doing any of it. */
  async preview(tenantId: string, input: { graph?: unknown; orderNumber?: unknown; picks?: unknown }, now = new Date()): Promise<{ orderNumber: string | null; steps: PreviewStep[] }> {
    const graph = flowGraph(input.graph);
    const picks = (typeof input.picks === "object" && input.picks !== null ? input.picks : {}) as Record<string, unknown>;
    const number = typeof input.orderNumber === "string" ? input.orderNumber.trim().replace(/^#/, "") : "";
    if (!number) return { orderNumber: null, steps: previewFlow(graph, SAMPLE_ORDER, picks, now) };
    const order = await withOrg(this.pool, tenantId, async (c) => {
      const id = (await c.query<{ id: string }>("select id from orders where organization_id = $1 and ltrim(order_number, '#') = $2 limit 1", [tenantId, number])).rows[0]?.id;
      return id ? (await ordersNow(c, tenantId, [id], now)).get(id) : undefined;
    });
    if (!order) throw new FlowError("There is no order with this number.", 404, "flow-order-missing");
    return { orderNumber: order.orderNumber, steps: previewFlow(graph, order, picks, now) };
  }

  /* ── Runs ─────────────────────────────────────────────────────────── */

  async runs(tenantId: string, filter: RunFilter): Promise<{ runs: RunRow[]; next: string | null }> {
    const view = filter.view === "active" ? ["pending", "running", "waiting"] : (RUN_STATUSES as readonly string[]).includes(filter.view ?? "") ? [filter.view] : null;
    const attention = filter.view === "attention";
    const trigger = (FLOW_TRIGGERS as readonly string[]).includes(filter.trigger ?? "") ? filter.trigger : null;
    const number = (one(filter.q) ?? "").trim().replace(/^#/, "").slice(0, 40);
    const [from, to] = [day(filter.from), day(filter.to)];
    const [at, id] = (one(filter.before) ?? "").split("|");
    const cursor = at && id && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/.test(at) && day(at.slice(0, 10)) && !Number.isNaN(Date.parse(at)) ? [at, uuidOr404(id, "Run")] : [null, null];
    return withOrg(this.pool, tenantId, async (c) => {
      const { rows } = await c.query(
        // The page before ends at an exact moment: the browser's clock knows only milliseconds, so the cursor is written by the database.
        `${RUN_SQL} where r.organization_id = $1 and ($2::uuid is null or r.flow_id = $2) and ($3::uuid is null or r.order_id = $3) and ($4::text[] is null or r.status = any($4))
            and (not $7 or (${NEEDS_PERSON})) and ($8::text is null or w.type = $8) and ($9::text is null or r.error_code = $9)
            and ($10 = '' or r.order_id in (select id from orders where organization_id = $1 and starts_with(ltrim(order_number, '#'), $10)))
            and ($11::date is null or r.started_at >= $11::date::timestamp at time zone 'Africa/Cairo') and ($12::date is null or r.started_at < ($12::date + 1)::timestamp at time zone 'Africa/Cairo')
            and ($5::timestamptz is null or (r.started_at, r.id) < ($5, $6::uuid))
          order by r.started_at desc, r.id desc limit ${PAGE + 1}`,
        [tenantId, filter.flowId ? uuidOr404(filter.flowId, "Flow") : null, filter.orderId ? uuidOr404(filter.orderId, "Order") : null, view, ...cursor,
          attention, trigger, one(filter.reason)?.slice(0, 60) || null, number, from, to]);
      const runs = rows.slice(0, PAGE).map(toRun);
      const last = rows.length > PAGE ? rows[PAGE - 1] : null;
      return { runs, next: last ? `${last.cursor_at}|${last.id}` : null };
    });
  }

  /** How flows did lately, and what waits now. */
  async stats(tenantId: string, days: number): Promise<RunStats> {
    return withOrg(this.pool, tenantId, async (c) => {
      const lately = (await c.query(
        `select count(*)::int as started, count(*) filter (where status = 'completed')::int as completed, count(*) filter (where status = 'failed')::int as failed,
                count(*) filter (where status = 'cancelled')::int as cancelled,
                percentile_cont(0.5) within group (order by greatest(extract(epoch from started_at - event_at), 0)) filter (where event_at is not null and started_by is null) as start_seconds
           from flow_runs where organization_id = $1 and started_at > now() - make_interval(days => $2)`, [tenantId, days])).rows[0]!;
      const now = (await c.query(
        `select (select count(*)::int from flow_runs where organization_id = $1 and status in ('pending', 'waiting', 'running')) as active,
                (select count(*)::int from flow_runs where organization_id = $1 and status in ('pending', 'waiting') and resume_at < now() - interval '5 minutes') as overdue,
                (select count(*)::int from flow_runs r where r.organization_id = $1 and ${NEEDS_PERSON}) as attention`, [tenantId])).rows[0]!;
      const reasons = (await c.query<{ code: string; runs: number }>(
        `select error_code as code, count(*)::int as runs from flow_runs where organization_id = $1 and status = 'failed' and error_code is not null and error_code <> 'settled' and started_at > now() - make_interval(days => $2)
          group by 1 order by 2 desc, 1 limit 5`, [tenantId, days])).rows;
      const ended = lately.completed + lately.failed;
      return {
        days, started: lately.started, completed: lately.completed, failed: lately.failed, cancelled: lately.cancelled,
        completedPercent: ended > 0 ? Math.round((lately.completed / ended) * 1000) / 10 : null, ...now, reasons,
        startSeconds: lately.start_seconds === null ? null : Math.round(Number(lately.start_seconds)),
      } as RunStats;
    });
  }

  /** Live flows that a person starts, for the page of an order. */
  async startable(tenantId: string): Promise<StartableFlow[]> {
    return withOrg(this.pool, tenantId, async (c) =>
      (await c.query<{ id: string; name: string; graph: FlowGraph }>(
        `select f.id, f.name, v.graph from flows f join flow_versions v on v.flow_id = f.id and v.version = f.live_version
          where f.organization_id = $1 and f.status = 'published' and f.trigger_type = 'manual' order by lower(f.name)`, [tenantId])).rows.map(({ id, name, graph }) => ({
        id, name, steps: graph.nodes.filter((n) => n.kind !== "trigger").map((n) => n.kind), ships: graph.nodes.some((n) => n.kind === "ship"),
        writes: graph.nodes.some((n) => (CUSTOMER_STEPS as readonly string[]).includes(n.kind)), assigns: graph.nodes.some((n) => n.kind === "assign"),
        texts: graph.nodes.filter((n) => n.kind === "message" || n.kind === "ask").map((n) => n.config.text ?? n.config.template ?? "").filter(Boolean),
        once: graph.nodes.find((n) => n.kind === "trigger")?.config.oncePerOrder !== false,
      })));
  }

  /**
   * Starts a live flow for one order on a person's word. `requestId` names the
   * click: the same one twice is one run.
   */
  async start(tenantId: string, userId: string | null, id: string, input: { orderId?: unknown; requestId?: unknown }, may: Starter): Promise<{ runId: string; orderId: string; version: number; repeated: boolean }> {
    // One spelling, or the same order in capitals would get its own lock.
    id = uuidOr404(id, "Flow").toLowerCase();
    if (typeof input.orderId !== "string" || !UUID.test(input.orderId)) throw new FlowError("Choose an order.", 422, "flow-order-missing");
    if (typeof input.requestId !== "string" || !UUID.test(input.requestId)) throw new FlowError("The request has no number of its own.", 422, "flow-request");
    const [orderId, requestId] = [input.orderId.toLowerCase(), input.requestId.toLowerCase()];
    return runAsServer(() => withOrg(this.pool, tenantId, async (c) => {
      // Two people, or two clicks, on the same order at once.
      await c.query("select pg_advisory_xact_lock(hashtextextended($1, 11))", [`${id}:${orderId}`]);
      const flow = (await c.query<{ version: number; graph: FlowGraph }>(
        `select f.live_version as version, v.graph from flows f join flow_versions v on v.flow_id = f.id and v.version = f.live_version
          where f.organization_id = $1 and f.id = $2 and f.status = 'published' for share of f`, [tenantId, id])).rows[0];
      const start = flow?.graph.nodes.find((n) => n.kind === "trigger");
      if (!flow || start?.config.type !== "manual") throw new FlowError("This flow can't be started by hand now.", 409, "flow-state");
      if (!may.assign && flow.graph.nodes.some((n) => n.kind === "assign")) throw new FlowError("This flow gives the call to somebody. Only someone who leads the callers can start it.", 403, "forbidden");
      if (!may.ship && flow.graph.nodes.some((n) => n.kind === "ship")) throw new FlowError("This flow can create a parcel. Only someone who may create parcels can start it.", 403, "forbidden");
      const order = (await c.query<{ status: string }>("select status from orders where organization_id = $1 and id = $2", [tenantId, orderId])).rows[0];
      if (!order) throw new FlowError("Order not found.", 404, "flow-order-missing");
      const before = (await c.query<{ id: string; order_id: string; version: number }>("select id, order_id, version from flow_runs where flow_id = $1 and source_id = $2", [id, requestId])).rows[0];
      if (before) {
        if (before.order_id !== orderId) throw new FlowError("This request was already used for another order.", 409, "flow-request");
        return { runId: before.id, orderId, version: before.version, repeated: true };
      }
      if (order.status === "cancelled") throw new FlowError("This order is cancelled.", 409, "flow-order-cancelled");
      const others = (await c.query<{ active: number; today: number }>(
        `select count(*) filter (where status in ('pending', 'running', 'waiting'))::int as active, count(*) filter (where started_at > now() - interval '1 day')::int as today
           from flow_runs where flow_id = $1 and order_id = $2`, [id, orderId])).rows[0]!;
      if (others.active > 0) throw new FlowError("This flow is already running for this order.", 409, "flow-running");
      if (others.today >= HAND_STARTS_A_DAY || (start.config.oncePerOrder !== false && (await c.query("select 1 from flow_runs where flow_id = $1 and order_id = $2 limit 1", [id, orderId])).rowCount)) {
        throw new FlowError("This flow has already run for this order.", 409, "flow-ran");
      }
      const run = (await c.query<{ id: string }>(
        `insert into flow_runs (organization_id, flow_id, version, order_id, source_id, node_id, asks_confirmation, event_at, started_by, notes)
         values ($1, $2, $3, $4, $5, $6, $7, now(), $8, jsonb_build_object('start', $9::text)) on conflict (flow_id, source_id) do nothing returning id`,
        [tenantId, id, flow.version, orderId, requestId, start.id, asksForConfirmation(flow.graph), userId, order.status])).rows[0];
      // The same request for another order, at the very same moment.
      if (!run) throw new FlowError("This request was already used for another order.", 409, "flow-request");
      return { runId: run.id, orderId, version: flow.version, repeated: false };
    }));
  }

  /**
   * A person has dealt with these failed runs in another way. Nothing is sent
   * or repeated. Runs where nobody knows whether the step happened are left:
   * those are settled one by one, with an answer.
   */
  async handled(tenantId: string, userId: string | null, ids: unknown): Promise<{ handled: string[]; left: number }> {
    const given = Array.isArray(ids) ? [...new Set(ids.filter((x): x is string => typeof x === "string" && UUID.test(x)))] : [];
    if (given.length < 1 || given.length > PAGE) throw new FlowError(`Choose 1 to ${PAGE} runs.`, 422, "flow-handled");
    return runAsServer(() => withOrg(this.pool, tenantId, async (c) => {
      const done = (await c.query<{ id: string }>(
        `update flow_runs r set handled_at = now(), handled_by = $3 where r.organization_id = $1 and r.id = any($2::uuid[]) and ${NEEDS_PERSON} and not (r.error_code = any($4)) returning r.id`,
        [tenantId, given, userId, UNCLEAR])).rows.map((r) => r.id);
      return { handled: done, left: given.length - done.length };
    }));
  }

  async run(tenantId: string, id: string): Promise<RunRow & { graph: FlowGraph; steps: RunStep[]; liveVersion: number | null }> {
    return withOrg(this.pool, tenantId, async (c) => {
      const row = (await c.query(`${RUN_SQL} where r.organization_id = $1 and r.id = $2`, [tenantId, uuidOr404(id, "Run")])).rows[0];
      if (!row) throw new FlowError("Run not found.", 404, "flow-run-missing");
      const more = (await c.query<{ graph: FlowGraph; live_version: number | null }>(
        "select v.graph, f.live_version from flow_versions v join flows f on f.id = v.flow_id where v.flow_id = $1 and v.version = $2", [row.flow_id, row.version])).rows[0]!;
      const steps = (await c.query(
        `select s.*, d.status as delivery, d.error_detail as delivery_problem from flow_run_steps s
           left join message_deliveries d on d.organization_id = s.organization_id and d.provider_message_id = s.provider_message_id and d.channel = s.channel
          where s.run_id = $1 order by s.started_at, s.id`, [id])).rows;
      return {
        ...toRun(row), graph: more.graph, liveVersion: more.live_version,
        steps: steps.map((s) => ({
          id: s.id, nodeId: s.node_id, kind: s.kind, attempt: s.attempt, status: s.status, exit: s.exit, output: s.output, errorCode: s.error_code, errorDetail: s.error_detail,
          channel: s.channel, delivery: s.delivery, deliveryProblem: s.delivery_problem, startedAt: s.started_at, finishedAt: s.finished_at,
        })),
      };
    });
  }

  /** Stops runs that have not ended. One that is working at this moment finishes its step first, then stops. */
  async stop(tenantId: string, which: { runId?: string; flowId?: string }): Promise<number> {
    const id = uuidOr404(which.runId ?? which.flowId ?? "", "Run");
    return runAsServer(() => withOrg(this.pool, tenantId, async (c) => {
      const stopped = (await c.query<{ id: string; order_id: string; asked: boolean; telling: string | null }>(
        `with was as (select id, status from flow_runs where organization_id = $1 and ${which.runId ? "id" : "flow_id"} = $2 and status in ('pending', 'waiting', 'running') for update)
         update flow_runs r set status = 'cancelled', waiting_for = null, error_code = 'stopped', finished_at = now() from was where r.id = was.id
         returning r.id, r.order_id, r.asked_at is not null as asked, case when was.status <> 'running' then r.notes ->> 'telling' end as telling`, [tenantId, id])).rows;
      // It was still trying to tell something: the automatic message may do it now.
      // One that is sending right now settles that itself, when it knows how it ended.
      for (const r of stopped) if (r.telling) await notTold(c, tenantId, r.order_id, r.telling, "flow", r.id);
      await c.query("update flow_run_steps set status = 'done', finished_at = now() where run_id = any($1::uuid[]) and status = 'waiting'", [stopped.map((r) => r.id)]);
      // They were asked and nobody listens any more: a person calls.
      await c.query("update cod_tasks set status = 'needs_agent' where organization_id = $1 and order_id = any($2::uuid[]) and status = 'pending'", [tenantId, stopped.filter((r) => r.asked).map((r) => r.order_id)]);
      if (which.runId && stopped.length === 0) throw new FlowError("This run has already ended.", 409, "flow-run-ended");
      return stopped.length;
    }));
  }

  /** Whether trying this run again could make a parcel, with its own version or the live one. */
  async ahead(tenantId: string, id: string, version: unknown): Promise<{ ships: boolean; assigns: boolean }> {
    const run = await this.run(tenantId, id);
    const { graph } = version === "live" && run.liveVersion !== null ? await this.get(tenantId, run.flowId, run.liveVersion) : run;
    const ahead = new Set([run.nodeId]);
    for (const at of ahead) for (const e of graph.edges) if (e.from === at) ahead.add(e.to);
    const has = (kind: string) => graph.nodes.some((n) => n.kind === kind && ahead.has(n.id));
    // A flow that starts by itself gives calls out as the owner drew it; one started by hand does it for a person.
    return { ships: has("ship"), assigns: (run.trigger === "manual" || run.startedBy !== null) && has("assign") };
  }

  /** Starts a failed run again at the step it failed on, with its own version or the live one. */
  async retry(tenantId: string, id: string, input: { version?: unknown; mayRepeat?: unknown }): Promise<{ version: number; nodeId: string }> {
    uuidOr404(id, "Run");
    return runAsServer(() => withOrg(this.pool, tenantId, async (c) => {
      const run = (await c.query<{ status: string; version: number; node_id: string; error_code: string | null; flow_id: string; live_version: number | null }>(
        "select r.status, r.version, r.node_id, r.error_code, r.flow_id, f.live_version from flow_runs r join flows f on f.id = r.flow_id where r.organization_id = $1 and r.id = $2 for update of r", [tenantId, id])).rows[0];
      if (!run) throw new FlowError("Run not found.", 404, "flow-run-missing");
      if (run.status !== "failed") throw new FlowError("Only a failed run can be tried again.", 409, "flow-run-state");
      if (MAY_REPEAT.includes(run.error_code ?? "") && input.mayRepeat !== true) {
        throw new FlowError("This step may already have been done. Doing it again could repeat it.", 409, "flow-may-repeat");
      }
      let version = run.version;
      const graphs = (await c.query<{ version: number; graph: FlowGraph }>("select version, graph from flow_versions where flow_id = $1 and version = any($2)", [run.flow_id, [run.version, run.live_version]])).rows;
      if (input.version === "live" && run.live_version !== null && run.live_version !== run.version) {
        const kind = (v: number) => graphs.find((g) => g.version === v)?.graph.nodes.find((n) => n.id === run.node_id)?.kind;
        if (kind(run.live_version) === undefined || kind(run.live_version) !== kind(run.version)) {
          throw new FlowError("The step it failed on is not in the newer version.", 409, "flow-step-gone");
        }
        version = run.live_version;
      }
      await c.query(
        `update flow_runs set status = 'pending', version = $3, attempt = attempt + 1, tries = 0, waiting_for = null, answer = null, resume_at = now(), asks_confirmation = $4,
                error_code = null, error_detail = null, finished_at = null, handled_at = null, handled_by = null where organization_id = $1 and id = $2`, [tenantId, id, version, asksForConfirmation(graphs.find((g) => g.version === version)!.graph)]);
      return { version, nodeId: run.node_id };
    }));
  }

  /**
   * A message with no clear answer from the provider: a person found out
   * whether it arrived. "arrived": the run goes on as if it had been told so,
   * and a question waits for its answer. "closed": it stays ended, and nobody
   * is asked about it again. Neither sends anything.
   */
  async settle(tenantId: string, id: string, outcome: unknown, userId: string | null = null): Promise<{ before: string; nodeId: string }> {
    if (outcome !== "arrived" && outcome !== "closed") throw new FlowError("Say whether it arrived.", 422, "flow-settle");
    uuidOr404(id, "Run");
    return runAsServer(() => withOrg(this.pool, tenantId, async (c) => {
      const run = (await c.query<{ status: string; node_id: string; error_code: string | null; graph: FlowGraph; order_id: string; asks_confirmation: boolean }>(
        `select r.status, r.node_id, r.error_code, r.order_id, r.asks_confirmation, v.graph from flow_runs r join flow_versions v on v.flow_id = r.flow_id and v.version = r.version
          where r.organization_id = $1 and r.id = $2 for update of r`, [tenantId, id])).rows[0];
      if (!run) throw new FlowError("Run not found.", 404, "flow-run-missing");
      const node = run.graph.nodes.find((n) => n.id === run.node_id);
      if (run.status !== "failed" || !UNCLEAR.includes(run.error_code ?? "")) throw new FlowError("There is nothing open to settle in this run.", 409, "flow-run-state");
      if (outcome === "closed" || !node) {
        await c.query("update flow_runs set error_code = 'settled', finished_at = now(), handled_at = now(), handled_by = $2 where id = $1", [id, userId]);
      } else if (node.kind === "message" || node.kind === "notify_team") {
        const next = run.graph.edges.find((e) => e.from === node.id && e.exit === "sent")?.to;
        await c.query(`update flow_run_steps set status = 'done', exit = 'sent', error_code = null, error_detail = null, output = output || '{"settled": true}'::jsonb
                        where id = (select id from flow_run_steps where run_id = $1 and node_id = $2 order by started_at desc limit 1)`, [id, node.id]);
        // A person took their time: from here on what the drawing says next is still meant.
        await c.query(
          `update flow_runs set status = $3, node_id = $2, error_code = null, error_detail = null, resume_at = now(), tries = 0, waiting_for = null,
                  notes = notes || '{"later": true, "again": true}'::jsonb, finished_at = case when $3 = 'completed' then now() end where id = $1`, [id, next ?? node.id, next ? "pending" : "completed"]);
      } else if (node.kind === "ask" || node.kind === "upsell") {
        await c.query("update flow_run_steps set status = 'waiting', error_code = null, error_detail = null, finished_at = null where id = (select id from flow_run_steps where run_id = $1 and node_id = $2 order by started_at desc limit 1)", [id, node.id]);
        await c.query(
          `update flow_runs set status = 'waiting', waiting_for = 'answer', error_code = null, error_detail = null, finished_at = null,
                  notes = notes || '{"again": true}'::jsonb, resume_at = now() + make_interval(mins => $2) where id = $1`, [id, node.config.minutes ?? 60]);
      } else throw new FlowError("Only a message can be settled like this. Look at the order or at Bosta, then close it.", 409, "flow-settle-kind");
      await c.query(
        "update exceptions set status = 'resolved', resolved_at = now() where organization_id = $1 and order_id = $2 and reason_code = 'FLOW_UNCLEAR' and status = 'open' and metadata ->> 'runId' = $3", [tenantId, run.order_id, id]);
      return { before: run.error_code!, nodeId: run.node_id };
    }));
  }

  private async locked(c: PoolClient, tenantId: string, id: string): Promise<{ status: FlowStatus; latest_version: number; live_version: number | null }> {
    const flow = (await c.query<{ status: FlowStatus; latest_version: number; live_version: number | null }>(
      "select status, latest_version, live_version from flows where organization_id = $1 and id = $2 for update", [tenantId, uuidOr404(id, "Flow")])).rows[0];
    if (!flow) throw new FlowError("Flow not found.", 404, "flow-missing");
    return flow;
  }

  private addVersion = (c: PoolClient, tenantId: string, id: string, version: number, graph: FlowGraph, userId: string | null) =>
    c.query("insert into flow_versions (organization_id, flow_id, version, graph, created_by) values ($1, $2, $3, $4::jsonb, $5)", [tenantId, id, version, JSON.stringify(graph), userId]);
}

/** Everything that decides which events a flow starts from. */
const listensTo = (graph: FlowGraph): string => {
  const c = graph.nodes.find((n) => n.kind === "trigger")?.config;
  return JSON.stringify([c?.type ?? "", c?.is ?? "", c?.oncePerOrder !== false, ...(c?.type === "order_waiting" ? [c.minutes] : [])]);
};
const triggerOf = (graph: FlowGraph): string => graph.nodes.find((n) => n.kind === "trigger")?.config.type ?? "";

/** A query can bring a name twice (a list) or a zero byte, which Postgres refuses. */
const one = (v: unknown): string | undefined => (typeof v === "string" ? v.replaceAll("\0", "") : undefined);
/** A day like 2026-12-31, or null when it is none. */
const day = (v: string | undefined): string | null => (typeof v === "string" && /^[12]\d{3}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v) ? v : null);

function flowName(value: unknown): string {
  const name = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  if (name.length < 1 || name.length > 80) throw new FlowError("Give it a name of up to 80 characters.", 422, "flow-name");
  return name;
}

function flowGraph(value: unknown): FlowGraph {
  const graph = readGraph(value);
  if (!graph) throw new FlowError("This is not a flow SATURN can read.", 422, "flow-unreadable");
  return graph;
}
