import {
  asksForConfirmation, CUSTOMER_STEPS, fillWords, FLOW_CALL_RESULTS, rulesHold, type FlowChoice, type FlowGraph, type FlowNode, type FlowTrigger,
} from "@saturn/contracts";
import { AWAITING_ANSWER, isCancelReason, nextCallingTime } from "@saturn/domain";
import type { Pool, PoolClient } from "pg";

import { readAs, readFor } from "../../integration/connections/message-log";
import { ACCOUNT_WAIT_MINUTES, digitsOnly, failureOf, MAX_TRIES, retryAfterMinutes, type MessagingError, type OrgMessenger, type OutboundMessage } from "../../integration/connections/messaging";
import { runAsServer } from "../../../infrastructure/supabase/request-context";
import { mayTell, notTold, stillTrying, told } from "../recipes/once-per-event";
import type { RecipeKey } from "../recipes/service";
import { ordersNow, type OrderNow } from "./facts";
import type { FlowPorts } from "./ports";

/**
 * Carries flows out. A run belongs to one event of one order. It is claimed
 * before anything is done, and every step is written down before it starts,
 * so a server that stops in the middle leaves a run a person can judge, never
 * a silent second message. A message with no clear answer from the provider
 * is not sent again, and does not go on by the "failed" exit either.
 */

/** Events older than this start nothing: a late import must not message yesterday's customers. */
const LOOKBACK_HOURS = 24;
const CUT_OFF_MINUTES = 10;
/** The waits of a drawing add up to 30 days at most; nights and pauses of a provider may add a little. */
const RUN_DAYS = 35;
/** A change was announced: wait this long for more of them, and look for this business at most this often. */
const WAKE_AFTER_MS = 2_000;
const WAKE_GAP_MS = 5_000;
const PER_PASS = 100;
/** For flows that may run again for an order: a stop for two flows that wake each other. */
const RUNS_PER_ORDER_A_DAY = 5;
/** An old order that moves in a clean-up must not message its customer: the usual confirmation has the same limit. */
const ORDER_AGE_DAYS = 14;
/** Orders on the way or delivered may be older. */
const SENT_ORDER_AGE_DAYS = 60;
/** What waited longer than this for a channel or for the morning is old news. */
const STALE_HOURS = 24;
/** One business can't keep the others waiting. */
const PASS_MS = 60_000;
const SIDE_BY_SIDE = 3;
/** So many messages in a row without a clear answer: each one more is one more for a person to settle. */
const UNCLEAR_IN_A_ROW = 3;
const REST_MS = 5 * 60_000;
const CLOSE_MS = 12_000;
/** Typed words within this time after a flow's message may be about it. */
const RECENT_HOURS = 14 * 24;
/** A button older than this no longer changes the order by itself. */
const BUTTON_DAYS = 7;
/** Another flow asked for the confirmation in this time: one question is enough. */
const ASKED_DAYS = 7;
/** Ends of a run after which the customer may still have our question in their hands. */
const PERHAPS_ASKED = ["no_answer", "cut_off"];

/** A business that will be looked at soon, or is now. */
interface Waking { busy: boolean; again: boolean; timer: NodeJS.Timeout | undefined; onError: (error: unknown) => void }

interface Run {
  id: string;
  organization_id: string;
  flow_id: string;
  flow_name: string;
  version: number;
  order_id: string;
  node_id: string;
  waiting_for: "time" | "answer" | "hours" | "retry" | null;
  attempt: number;
  tries: number;
  claimed_at: string;
  answer: Answer | null;
  notes: Notes;
  graph: FlowGraph;
  /** It should have gone on more than a day ago. */
  late: boolean;
  /** It began longer ago than any flow may take, and neither a customer nor a person has just spoken. */
  old: boolean;
  /** How it ended in this pass. */
  ended?: string | null;
  /** What a fault means now that something was sent or asked for; null: nothing was. */
  acted?: "no_answer" | "ship_unclear" | null;
}
interface Notes {
  /** The order's state when the run began. */
  start?: string;
  /** The customer cancelled through this run: it may go on, for example to ask why. */
  cancelled?: boolean;
  /** The customer confirmed through this run. */
  confirmed?: boolean;
  /** Events this run already told about, or left to the automatic message. */
  told?: string[];
  /** The state this run itself moved the order to: that is no news from outside. */
  moved?: string;
  /** A wait or an answer that was drawn has passed: from here on the drawing decides what is still true. */
  later?: boolean;
  /** A drawn wait has passed: what is said now is not the news it began with, so the automatic message doesn't stand for it. */
  waited?: boolean;
  /** The event it is telling about now: claimed, and not known to be out. */
  telling?: string;
}
interface Answer {
  value: string;
  messageId: string;
  /** Only an address: the customer's own words. */
  text?: string;
}
export interface InboundAnswer {
  from: string;
  text: string;
  messageId: string;
  choiceId?: string;
  answersTo?: string;
}

/** Something a flow wrote to a customer. */
interface Asked { runId: string; orderId: string; nodeId: string; kind: string; at: Date; graph: FlowGraph; open: boolean }

type Outcome =
  | { exit: string; output?: Record<string, unknown>; channel?: string; messageId?: string | null }
  | { wait: "time" | "answer" | "hours" | "retry"; until: Date; output?: Record<string, unknown>; channel?: string; messageId?: string | null;
      /** Not a try of ours: another message is on its way first. */ polite?: boolean };

class StepFailed extends Error {
  /** `closed`: the "failed" exit must not be taken, as the message may have arrived. */
  constructor(readonly code: string, readonly detail: string | null = null, readonly closed = false) { super(code); }
}

/** The run was stopped, or taken for cut off: nothing more is done in its name. */
class RunLost extends Error {}

/** What the composition root adds from other contexts: fixed answers, and reading "yes" and "no". */
export interface FlowWords {
  days(now: Date): { id: string; title: string }[];
  reasons: readonly { id: string; title: string }[];
  yesOrNo(text: string): "confirmed" | "cancelled" | null;
  /** Without the ways of writing that don't matter (أ and ا, ة and ه, spaces). */
  plain(text: string): string;
}

/** What starts a flow, as rows: id of the event, order, and when. A flow that is started by hand has none. */
const EVENTS: Record<Exclude<FlowTrigger, "manual">, string> = {
  order_created: "select x.id as source_id, x.id as order_id, x.created_at as at from orders x where x.organization_id = $1 and ($2 = '' or x.channel = $2)",
  order_status: `select x.id, x.order_id, x.created_at from order_events x where x.organization_id = $1 and x.to_status = $2 and coalesce(x.metadata ->> 'implied', 'false') <> 'true'`,
  // Linking an old parcel is not news for the customer: by hand never, by the sync only when the parcel itself is new.
  shipment_created: `select x.id, x.order_id, least(x.created_at, (select min(e.occurred_at) from shipment_events e where e.shipment_id = x.id))
                       from shipments x join orders q on q.id = x.order_id and q.status not in ('delivered', 'closed', 'returned_to_sender', 'cancelled')
                      where x.organization_id = $1 and ($2 = '' or x.carrier = $2) and x.created_at > now() - interval '25 hours' and x.link_method is distinct from 'manual'`,
  // The courier may say the same again: only a change is news.
  shipment_status: `select x.id, s.order_id, least(x.occurred_at, x.created_at) from shipment_events x join shipments s on s.id = x.shipment_id
                     where x.organization_id = $1 and x.status = $2 and x.created_at > now() - interval '25 hours'
                       and (select p.status from shipment_events p where p.shipment_id = x.shipment_id and (p.occurred_at, p.created_at, p.id) < (x.occurred_at, x.created_at, x.id)
                             order by p.occurred_at desc, p.created_at desc, p.id desc limit 1) is distinct from x.status`,
  call_released: "select x.id, x.order_id, x.created_at from flow_signals x where x.organization_id = $1 and $2 = ''",
  // A parcel refused at the door is written down as a return too, but nobody asked for one.
  return_requested: "select x.id, x.order_id, x.created_at from returns x where x.organization_id = $1 and $2 = '' and x.kind is distinct from 'refused'",
  // The event is that its time is over: `:minutes` after the order came to this state, if it is still there.
  // Coming back to the state starts the time again, so only the last time counts. Last is what was written last:
  // the courier's and the store's news carry the time it happened there, which can be before ours.
  order_waiting: `select x.id, x.order_id, x.created_at + make_interval(mins => :minutes) from order_events x join orders q on q.id = x.order_id and q.status = $2
                   where x.organization_id = $1 and x.to_status = $2 and x.created_at <= now() - make_interval(mins => :minutes)
                     and x.created_at > now() - make_interval(mins => :minutes, hours => 25)
                     and not exists (select 1 from order_events y where y.order_id = x.order_id and y.to_status is not null and (y.recorded_at, y.id) > (x.recorded_at, x.id))`,
  // Only calls by people: an answer a flow asked for must not start the next flow.
  call_result: `select x.id, t.order_id, x.created_at from cod_attempts x join cod_tasks t on t.id = x.task_id
                 where x.organization_id = $1 and x.channel = 'call' and x.outcome in (${FLOW_CALL_RESULTS.map((r) => `'${r}'`).join(", ")}) and ($2 = '' or x.outcome = $2)`,
  payment_collected: "select x.id, x.order_id, x.collected_at from payments x where x.organization_id = $1 and $2 = '' and x.method = 'cod' and x.status = 'collected' and x.collected_at is not null",
  // What flows open themselves starts nothing, or two flows could wake each other for ever.
  problem_opened: `select x.id, x.order_id, x.created_at from exceptions x where x.organization_id = $1 and ($2 = '' or x.reason_code = $2)
                      and x.reason_code not like 'FLOW\\_%' and not coalesce((x.metadata ->> 'historical')::boolean, false)`,
};
const eventsOf = (type: FlowTrigger, minutes: number | undefined): string | null =>
  // A whole number, checked again here because it goes into the text of the query.
  type === "manual" || !EVENTS[type] ? null : EVENTS[type].replaceAll(":minutes", String(Math.max(1, Math.trunc(Number(minutes) || 0))));
/** Triggers that have no "which one"; a leftover setting must not silence them. */
const NO_CHOICE: readonly FlowTrigger[] = ["call_released", "return_requested", "payment_collected"];

const NO_OFFER = ["opted_out", "marketing_limit"];
const OFFER_OPEN = ["pending", "on_hold", "validated", "confirmed"];
/** Events an order can have before it is sent; later ones come with older orders. */
const early = (type: FlowTrigger, is: string | undefined) =>
  type === "order_created" || type === "call_released" || type === "call_result" || ((type === "order_status" || type === "order_waiting") && ["pending", "validated", "on_hold", "confirmed"].includes(is ?? ""));
/** The automatic messages about the same event: to the customer, and to the team. */
const SAME_AS: { customer: Record<string, RecipeKey>; team: Record<string, RecipeKey> } = {
  customer: {
    "order_status confirmed": "order_confirmed", "order_status shipped": "order_shipped", "order_status out_for_delivery": "cash_reminder",
    "shipment_created": "order_shipped", "shipment_status label_created": "order_shipped", "shipment_status handed_to_carrier": "order_shipped",
    "shipment_status carrier_accepted": "order_shipped", "shipment_status in_transit": "order_shipped", "shipment_status arrived_hub": "order_shipped",
    "shipment_status out_for_delivery": "cash_reminder",
  },
  team: { "order_status returned_to_sender": "refused_alert", "shipment_status returned_to_sender": "refused_alert", "return_requested": "return_alert" },
};
/** "Shall we send it?" looks for itself whether the order still waits for the answer. */
const asksOrder = (node: FlowNode): boolean => node.kind === "ask" && node.config.question === "choices" && (node.config.choices ?? []).some((x) => x.means === "confirm");
/** States that mean the same to a customer. News of one is old once the order or parcel has gone past it. */
const SAME_TO_CUSTOMER: readonly (readonly string[])[] = [
  ["pending", "validated"], ["on_hold"], ["confirmed", "allocated", "label_created"], ["shipped", "out_for_delivery"], ["delivered", "closed"], ["returned_to_sender"], ["cancelled"],
];
const PARCEL_ON_ITS_WAY = ["label_created", "handed_to_carrier", "carrier_accepted", "in_transit", "arrived_hub", "out_for_delivery"];
/** Whether what happened then can still be told, now that it is in this state. */
export function stillNews(type: FlowTrigger, is: string, now: string | null): boolean {
  if (now === null || now === is) return true;
  if (type === "order_created") return now !== "cancelled";
  // It moved on, or somebody solved it.
  if (type === "order_waiting" || type === "problem_opened") return false;
  if (type === "call_result") return (AWAITING_ANSWER as readonly string[]).includes(now);
  if (type === "order_status") return is !== "out_for_delivery" && (SAME_TO_CUSTOMER.find((s) => s.includes(is)) ?? [is]).includes(now);
  if (type === "shipment_created") return PARCEL_ON_ITS_WAY.includes(now);
  if (type === "shipment_status") return is !== "out_for_delivery" && PARCEL_ON_ITS_WAY.includes(is) && PARCEL_ON_ITS_WAY.includes(now);
  return true;
}
/** WhatsApp takes no more than this with buttons or a picture; cutting words off could change what they say. */
const SHORT_TEXT = 1024;

const inArabic = (text: string) => /[\u0600-\u06ff]/.test(text);
const TAP = /^flow:([0-9a-f-]{36}):([a-z0-9_-]{1,40}):([a-z0-9_-]{1,40})$/i;

export class FlowRunner {
  private closing = false;
  /** Businesses whose provider gives no clear answers; only this process's patience, nothing depends on it. */
  private readonly resting = new Map<string, number>();
  private readonly working = new Set<Promise<unknown>>();
  private readonly waking = new Map<string, Waking>();
  private readonly woken = new Map<string, number>();
  /** Businesses to look at now, and how many are being looked at. */
  private readonly toLook: string[] = [];
  private looking = 0;
  /** The last pass of each business: the next one waits for it, so a provider that is down is asked by one at a time. */
  private readonly passing = new Map<string, Promise<unknown>>();

  constructor(private readonly deps: {
    pool: Pool; messenger: OrgMessenger; ports: FlowPorts; words: FlowWords; clock: { now(): Date };
    /** The emergency switch: nothing is started or carried on, and answers go to a person. */
    off?: boolean;
  }) {}

  /** Before the server stops: takes nothing new and lets what is being sent end, so it is written down. */
  async close(): Promise<void> {
    this.closing = true;
    for (const w of this.waking.values()) clearTimeout(w.timer);
    this.toLook.length = 0;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.allSettled([...this.working]), new Promise((r) => { timer = setTimeout(r, CLOSE_MS); })]);
    clearTimeout(timer);
  }

  /**
   * Something of this business changed: look soon instead of at the next
   * minute. Only a hint. Nothing is lost when it is missed, as events stay in
   * their tables until a pass has seen them.
   */
  wake(tenantId: string, onError: (error: unknown) => void = () => undefined): void {
    if (this.deps.off || this.closing) return;
    const known = this.waking.get(tenantId);
    // Being looked at right now: once more when that ends. Never two at a time.
    if (known) { known.again ||= known.busy; return; }
    const state: Waking = { busy: false, again: false, timer: undefined, onError };
    const wait = Math.max(WAKE_AFTER_MS, (this.woken.get(tenantId) ?? 0) + WAKE_GAP_MS - Date.now());
    state.timer = setTimeout(() => { this.toLook.push(tenantId); this.look(); }, wait);
    state.timer.unref();
    this.waking.set(tenantId, state);
  }

  /** Only a few businesses side by side, or many changes at once would take every connection to the database. */
  private look(): void {
    while (this.looking < SIDE_BY_SIDE && this.toLook.length > 0 && !this.closing) {
      const tenantId = this.toLook.shift()!;
      const state = this.waking.get(tenantId);
      if (!state) continue;
      state.busy = true;
      this.looking++;
      const pass = (async () => {
        const live = await this.server((c) => c.query("select 1 from flows where organization_id = $1 and status = 'published' limit 1", [tenantId]));
        if (live.rowCount) await this.runFor(tenantId);
      })().catch(state.onError).finally(() => {
        this.working.delete(pass);
        this.looking--;
        this.waking.delete(tenantId);
        this.woken.set(tenantId, Date.now());
        if (state.again) this.wake(tenantId, state.onError);
        this.look();
      });
      this.working.add(pass);
    }
  }

  /** One pass over every business with a live flow or an unfinished run. */
  async runAll(onError: (tenantId: string, error: unknown) => void = () => undefined): Promise<{ started: number; handled: number }> {
    if (this.deps.off) return { started: 0, handled: 0 };
    await this.server((c) => c.query("delete from inbound_messages where taken_at < now() - interval '30 days'"));
    const orgs = await this.server(async (c) => (await c.query<{ id: string }>(
      "select organization_id as id from flows where status = 'published' union select organization_id from flow_runs where status in ('pending', 'waiting', 'running')")).rows);
    const total = { started: 0, handled: 0 };
    const next = async () => {
      for (let org = orgs.shift(); org && !this.closing; org = orgs.shift()) {
        const { id } = org;
        try {
          const r = await this.runFor(id, (error) => onError(id, error));
          total.started += r.started;
          total.handled += r.handled;
        } catch (error) {
          onError(id, error);
        }
      }
    };
    await Promise.all(Array.from({ length: SIDE_BY_SIDE }, next));
    return total;
  }

  /** `onFault`: one part broke down and the rest went on. Without it the first fault is thrown, after the rest was done. */
  async runFor(tenantId: string, onFault?: (error: unknown) => void): Promise<{ started: number; handled: number }> {
    if (this.deps.off || this.closing) return { started: 0, handled: 0 };
    const faults: unknown[] = [];
    const [started, handled] = await this.inTurn(tenantId, async () =>
      this.closing ? [0, 0] as const : [await this.note(tenantId, (error) => faults.push(error)), await this.pass(tenantId)] as const);
    if (onFault) faults.forEach(onFault);
    else if (faults.length > 0) throw faults[0];
    return { started, handled };
  }

  /** Carries on with everything that is due now. Safe beside another process: each run is claimed. */
  runDue(tenantId: string): Promise<number> {
    return this.inTurn(tenantId, () => this.pass(tenantId));
  }

  /** One piece of work for a business after the other. Another process may still work beside it. */
  private async inTurn<T>(tenantId: string, work: () => Promise<T>): Promise<T> {
    const before = this.passing.get(tenantId);
    const pass = (async () => { await before?.catch(() => undefined); return work(); })();
    this.working.add(pass);
    this.passing.set(tenantId, pass);
    try {
      return await pass;
    } finally {
      this.working.delete(pass);
      if (this.passing.get(tenantId) === pass) this.passing.delete(tenantId);
    }
  }

  private async pass(tenantId: string): Promise<number> {
    const until = Date.now() + PASS_MS;
    let handled = 0;
    let unclear = 0;
    if ((this.resting.get(tenantId) ?? 0) > Date.now()) return 0;
    while (handled < PER_PASS && !this.deps.off && !this.closing && Date.now() < until) {
      const run = await this.claim(tenantId);
      if (!run) break;
      // Never in the name of whoever is signed in: their edits go to Shopify, a program's don't.
      await runAsServer(() => this.carryOn(run));
      handled++;
      unclear = run.ended === "no_answer" ? unclear + 1 : 0;
      if (unclear >= UNCLEAR_IN_A_ROW) {
        this.resting.set(tenantId, Date.now() + REST_MS);
        break;
      }
    }
    return handled;
  }

  /** New events of the live flows, once each. */
  private async note(tenantId: string, fault: (error: unknown) => void): Promise<number> {
    // One flow, or one kind of cleaning, that breaks down must not hold up the rest.
    const apart = async (work: () => Promise<unknown>) => { try { await work(); } catch (error) { fault(error); } };
    // What asks another service, which takes its own connection: only after this one is given back.
    const after: (() => Promise<unknown>)[] = [];
    const count = await this.server(async (c) => {
      const flows = (await c.query<{ id: string; version: number; graph: FlowGraph; published_at: Date }>(
        `select f.id, f.live_version as version, v.graph, f.published_at::text from flows f
           join flow_versions v on v.flow_id = f.id and v.version = f.live_version
          where f.organization_id = $1 and f.status = 'published' order by f.created_at`, [tenantId])).rows;
      let started = 0;
      for (const flow of flows) await apart(async () => {
        const start = flow.graph.nodes.find((n) => n.kind === "trigger");
        const type = start?.config.type;
        const events = type ? eventsOf(type, start?.config.minutes) : null;
        if (!start || !type || !events) return;
        const once = start.config.oncePerOrder !== false;
        const toCustomer = flow.graph.nodes.some((n) => (CUSTOMER_STEPS as readonly string[]).includes(n.kind));
        // One at a time for a flow, also between servers: "once for an order" looks at what is there.
        const made = await together(c, async () => {
          await c.query("select pg_advisory_xact_lock(hashtextextended($1, 12))", [flow.id]);
          return c.query<{ status: string }>(
          `insert into flow_runs (organization_id, flow_id, version, order_id, source_id, node_id, asks_confirmation, event_at, notes, status, error_code, finished_at)
           select $1, $3, $4, e.order_id, e.source_id, $5, $6, e.at, jsonb_build_object('start', o.status),
                  -- One too many is written down as such, or it would start tomorrow with yesterday's news.
                  case when x.many then 'cancelled' else 'pending' end, case when x.many then 'too_many' end, case when x.many then now() end
             from (select z.*, row_number() over (partition by z.order_id order by z.at, z.source_id) as nth from (${events}) as z(source_id, order_id, at)
                    where z.at > $7::timestamptz and z.at > now() - make_interval(hours => $8)
                      and not exists (select 1 from flow_runs r where r.flow_id = $3 and r.source_id = z.source_id)) e
             join orders o on o.id = e.order_id and o.organization_id = $1
             cross join lateral (select not $9 and e.nth + (select count(*) from flow_runs r where r.flow_id = $3 and r.order_id = e.order_id
                                    and r.error_code is distinct from 'too_many' and r.started_at > now() - interval '1 day') > $10 as many) x
            where (not $9 or (e.nth = 1 and not exists (select 1 from flow_runs r where r.flow_id = $3 and r.order_id = e.order_id)))
              and ($11::int is null or o.created_at > now() - make_interval(days => $11::int))
              and (not $12 or o.status <> 'cancelled')
            order by e.at limit 500
           on conflict do nothing returning status`,
          [tenantId, NO_CHOICE.includes(type) ? "" : start.config.is ?? "", flow.id, flow.version, start.id, asksForConfirmation(flow.graph), flow.published_at, LOOKBACK_HOURS, once, RUNS_PER_ORDER_A_DAY,
            !toCustomer ? null : (early(type, start.config.is) ? ORDER_AGE_DAYS : SENT_ORDER_AGE_DAYS)
              // The time it had to wait is not its fault.
              + (type === "order_waiting" ? Math.ceil((start.config.minutes ?? 0) / 1440) : 0), type === "order_created"]);
        });
        started += made.rows.filter((r) => r.status === "pending").length;
      });
      await apart(async () => { after.push(...(await this.undelivered(c, tenantId))); });
      await c.query("delete from flow_signals where organization_id = $1 and created_at < now() - interval '2 days'", [tenantId]);
      // Cut off in the middle: nobody knows how far it came, so nothing is repeated by itself.
      await together(c, async () => {
        const rows = (await c.query<{ id: string; order_id: string }>(
          `update flow_runs set status = 'failed', waiting_for = null, error_code = 'cut_off', finished_at = now(), handled_at = null, handled_by = null
            where organization_id = $1 and status = 'running' and claimed_at < now() - make_interval(mins => $2) returning id, order_id`, [tenantId, CUT_OFF_MINUTES])).rows;
        for (const r of rows) {
          await c.query("update flow_run_steps set status = 'failed', error_code = 'cut_off', finished_at = now() where run_id = $1 and status = 'running'", [r.id]);
          await this.handBack(c, tenantId, r.order_id, r.id);
        }
      });
      // Asked for again until the problem is there: the server can stop between the two.
      const cut = (await c.query<{ id: string; order_id: string; node_id: string; answer: Answer | null; graph: FlowGraph }>(
        `select r.id, r.order_id, r.node_id, r.answer, v.graph from flow_runs r join flow_versions v on v.flow_id = r.flow_id and v.version = r.version
          where r.organization_id = $1 and r.status = 'failed' and r.handled_at is null and r.error_code = 'cut_off' and r.finished_at > now() - interval '1 day'
            and exists (select 1 from (values ('FLOW_UNCLEAR', true, null), ('FLOW_CUSTOMER_ANSWER', r.answer is not null, r.answer ->> 'messageId')) as wanted(code, needed, message)
                         where needed and not exists (select 1 from exceptions e where e.organization_id = $1 and e.order_id = r.order_id and e.reason_code = wanted.code
                                                         and e.metadata ->> 'runId' = r.id::text and e.metadata ->> 'nodeId' = r.node_id
                                                         and (message is null or e.metadata ->> 'messageId' = message)))`, [tenantId])).rows;
      // Their answer was being acted on: nobody knows how far that came.
      for (const r of cut) {
        const { answer } = r;
        const at = { runId: r.id, orderId: r.order_id, nodeId: r.node_id };
        const node = r.graph.nodes.find((n) => n.id === r.node_id);
        // Also when they had answered this question before: this answer was on its way.
        if (answer) after.push(() => this.leave(tenantId, at, answer.text ?? (node ? this.titleOf(node, answer.value) : answer.value), answer.messageId, true));
        after.push(() => this.unclear(tenantId, at, "cut_off"));
      }
      return started;
    });
    for (const work of after) await apart(() => runAsServer(work));
    return count;
  }

  /** The provider took a message and said later that it never arrived. */
  private async undelivered(c: PoolClient, tenantId: string): Promise<(() => Promise<unknown>)[]> {
    // A question nobody got: the run goes on at once, by the "failed" way.
    await c.query(
      `update flow_runs r set resume_at = now() from message_deliveries d
        where r.organization_id = $1 and r.status = 'waiting' and r.waiting_for = 'answer' and r.answer is null and r.resume_at > now()
          and d.organization_id = $1 and d.channel = 'whatsapp' and d.provider_message_id = r.asked_message_id and d.status = 'failed'`, [tenantId]);
    const lost = (await c.query<{ id: string; run_id: string; order_id: string; node_id: string }>(
      `select s.id, s.run_id, r.order_id, s.node_id from flow_run_steps s, message_deliveries d, flow_runs r
        where s.organization_id = $1 and s.kind = 'message' and s.status = 'done' and s.started_at > now() - interval '2 days' and not s.output ? 'undelivered'
          and d.organization_id = $1 and d.channel = s.channel and d.provider_message_id = s.provider_message_id and d.status = 'failed' and r.id = s.run_id
        order by s.started_at limit 200`, [tenantId])).rows;
    // The problem first (it is made once for a step), then the mark: stopped in between, it is only looked at again.
    return lost.map((s) => async () => {
      await this.deps.ports.problem(tenantId, s.order_id, "FLOW_NOT_DELIVERED", { runId: s.run_id, nodeId: s.node_id }, 24, null);
      await this.server((x) => x.query(`update flow_run_steps set output = output || '{"undelivered": true}'::jsonb where id = $1`, [s.id]));
    });
  }

  /** Nobody knows whether it happened, so nothing repeats it. A person looks, and says so on the run's page. */
  private unclear(tenantId: string, at: { runId: string; orderId: string; nodeId: string }, code: string): Promise<void> {
    return this.deps.ports.problem(tenantId, at.orderId, "FLOW_UNCLEAR", { runId: at.runId, nodeId: at.nodeId, code }, 4, null);
  }

  private async claim(tenantId: string): Promise<Run | null> {
    return this.server(async (c) => (await c.query<Run>(
      `with due as (select id from flow_runs where organization_id = $1 and status in ('pending', 'waiting') and resume_at <= now()
                     order by resume_at, id limit 1 for update skip locked),
            mine as (update flow_runs r set status = 'running', claimed_at = clock_timestamp() from due where r.id = due.id returning r.*)
       select m.id, m.organization_id, m.flow_id, f.name as flow_name, m.version, m.order_id, m.node_id, m.waiting_for, m.attempt, m.tries,
              m.claimed_at::text, m.answer, m.notes, v.graph, m.answer is null and m.resume_at < now() - make_interval(hours => $2) as late, m.answer is null and m.attempt = 1 and not m.notes ? 'again' and m.started_at < now() - make_interval(days => $3) as old
         from mine m join flows f on f.id = m.flow_id join flow_versions v on v.flow_id = m.flow_id and v.version = m.version`, [tenantId, STALE_HOURS, RUN_DAYS])).rows[0] ?? null);
  }

  private async carryOn(run: Run): Promise<void> {
    // After a long standstill its news is old: "arriving today" must not be sent days later.
    if (run.late) return this.end(run, "failed", "too_late");
    if (run.old) return this.end(run, "failed", "too_old");
    // A flow has no circles, so it ends; the count is only a belt.
    for (let i = 0; i <= run.graph.nodes.length; i++) {
      const node = run.graph.nodes.find((n) => n.id === run.node_id);
      const order = await this.order(run.organization_id, run.order_id);
      if (!node || !order) return this.end(run, "failed", node ? "order_gone" : "step_gone");
      if (order.status === "cancelled" && run.notes.start !== "cancelled" && !run.notes.cancelled) return this.end(run, "cancelled", "order_cancelled");
      const { id: stepId, stale } = await this.open(run, node);
      let outcome: Outcome;
      run.acted = null;
      try {
        await this.ours(run);
        if ((CUSTOMER_STEPS as readonly string[]).includes(node.kind) && run.waiting_for !== "answer" && !asksOrder(node) && !(await this.isNews(run, order))) {
          await this.said(run, false);
          await this.closeStep(stepId, "failed", { code: "order_moved", exit: null });
          return this.end(run, "cancelled", "order_moved");
        }
        if (stale && (run.waiting_for === "hours" || run.waiting_for === "retry")) throw new StepFailed("too_late");
        outcome = await this.step(run, node, order);
      } catch (error) {
        if (error instanceof RunLost) {
          await this.said(run, false);
          return this.closeStep(stepId, "failed", { code: "stopped", exit: null });
        }
        // After something left this computer, a fault here doesn't undo it: like no answer at all.
        const failed = error instanceof StepFailed ? error : new StepFailed(run.acted ?? "step_error", (error as Error).message, run.acted !== null);
        if (!(error instanceof StepFailed) && run.answer) {
          await this.leave(run.organization_id, { runId: run.id, orderId: run.order_id, nodeId: node.id }, run.answer.text ?? this.titleOf(node, run.answer.value), run.answer.messageId).catch(() => undefined);
        }
        await this.said(run, failed.closed);
        // No clear answer from the provider, but one from the customer: so they were asked.
        if (failed.code === "no_answer" && (node.kind === "ask" || node.kind === "upsell") && !run.answer && (await this.answeredAlready(run))) {
          return this.closeStep(stepId, "waiting", {});
        }
        await this.closeStep(stepId, "failed", { code: failed.code, detail: failed.detail, exit: failed.closed ? null : "failed" });
        const next = failed.closed ? undefined : this.next(run.graph, node.id, "failed");
        if (!next) return this.end(run, "failed", failed.code, failed.detail);
        if (!(await this.move(run, next))) return;
        continue;
      }
      if ("wait" in outcome) {
        await this.closeStep(stepId, "waiting", outcome);
        await this.pause(run, node, outcome);
        return;
      }
      await this.said(run, true);
      await this.closeStep(stepId, "done", outcome);
      if (node.kind === "wait" || run.waiting_for === "answer") {
        run.notes.later = true;
        if (node.kind === "wait") run.notes.waited = true;
        // What it says from now on is something else than "we moved your order".
        delete run.notes.moved;
      }
      const next = this.next(run.graph, node.id, outcome.exit);
      if (!next) return this.end(run, "completed");
      if (!(await this.move(run, next))) return;
      // The server is stopping: the next one goes on from here.
      if (this.closing) {
        await this.server((c) => c.query("update flow_runs set status = 'pending', resume_at = now() where id = $1 and status = 'running' and claimed_at = $2::timestamptz", [run.id, run.claimed_at]));
        return;
      }
    }
    await this.end(run, "failed", "step_error", "The flow did not come to an end.");
  }

  private next = (graph: FlowGraph, from: string, exit: string) => graph.edges.find((e) => e.from === from && e.exit === exit)?.to;

  /** "Arriving today" must not come after the parcel did, because the night or the provider held it up. */
  private async isNews(run: Run, order: OrderNow): Promise<boolean> {
    const start = run.graph.nodes.find((n) => n.kind === "trigger")?.config;
    if (!start?.type || run.notes.later || run.notes.confirmed || run.notes.cancelled) return true;
    if (start.type === "problem_opened") {
      const p = (await this.server((c) => c.query<{ status: string }>("select e.status from flow_runs r join exceptions e on e.id = r.source_id where r.id = $1", [run.id]))).rows[0];
      return !p || p.status === "open";
    }
    const parcel = start.type === "shipment_created" || start.type === "shipment_status";
    const now = !parcel ? order.status : (await this.server((c) => c.query<{ status: string }>(
      `select s.status from flow_runs r join shipments s on s.id = ${start.type === "shipment_created" ? "r.source_id" : "(select e.shipment_id from shipment_events e where e.id = r.source_id)"} where r.id = $1`,
      [run.id]))).rows[0]?.status ?? null;
    if (!parcel && run.notes.moved === order.status) return true;
    return stillNews(start.type, start.is ?? "", now);
  }

  private async answeredAlready(run: Run): Promise<boolean> {
    return (await this.server((c) => c.query(
      `update flow_runs set status = 'waiting', waiting_for = 'answer', resume_at = now()
        where id = $1 and status = 'running' and claimed_at = $2::timestamptz and answer is not null`, [run.id, run.claimed_at]))).rowCount === 1;
  }

  /** Asked right before anything that reaches a customer, a courier or an order. */
  private async ours(run: Run): Promise<void> {
    const r = await this.server((c) => c.query("select 1 from flow_runs where id = $1 and status = 'running' and claimed_at = $2::timestamptz", [run.id, run.claimed_at]));
    if (!r.rowCount) throw new RunLost();
  }

  /**
   * Whether this flow is the one that tells about its event. The automatic
   * message may have done so already, or be trying to: then the flow waits to see.
   */
  private async tells(run: Run, to: "customer" | "team"): Promise<null | Outcome> {
    if (run.notes.waited) return null;
    const start = run.graph.nodes.find((n) => n.kind === "trigger")?.config;
    const event = to === "customer" && (run.notes.confirmed || run.notes.moved === "confirmed") ? "order_confirmed"
      : SAME_AS[to][`${start?.type}${start?.type === "order_status" || start?.type === "shipment_status" ? ` ${start.is}` : ""}`];
    if (!event || run.notes.told?.includes(event)) return null;
    const trying = await this.server(async (c) => {
      if (await mayTell(c, run.organization_id, run.order_id, event, "flow", run.id)) return null;
      return stillTrying(c, run.organization_id, run.order_id, event);
    });
    if (trying === null) { run.notes.telling = event; return null; }
    if (trying) return { wait: "retry", until: new Date(this.deps.clock.now().getTime() + 5 * 60_000), polite: true };
    // The customer has this news already, so the flow goes on as if it had told it.
    run.notes.told = [...(run.notes.told ?? []), event];
    return { exit: "sent", output: { left: "recipe" } };
  }

  /** How telling about the event ended: out (or perhaps), or for certain not. */
  private async said(run: Run, out: boolean): Promise<void> {
    const event = run.notes.telling;
    if (!event) return;
    delete run.notes.telling;
    if (out) run.notes.told = [...(run.notes.told ?? []), event];
    await this.server((c) => (out ? told : notTold)(c, run.organization_id, run.order_id, event, "flow", run.id));
  }

  /* ── One step ─────────────────────────────────────────────────────── */

  private async step(run: Run, node: FlowNode, order: OrderNow): Promise<Outcome> {
    const c = node.config;
    const { ports } = this.deps;
    const tenant = run.organization_id;
    const now = this.deps.clock.now();
    if (run.waiting_for === "time") return { exit: "next" };
    if (run.waiting_for === "answer") return this.answered(run, node, order);
    if ((CUSTOMER_STEPS as readonly string[]).includes(node.kind) && !run.graph.anyHour) {
      const allowed = nextCallingTime(now);
      if (allowed > now) return { wait: "hours", until: allowed };
    }
    switch (node.kind) {
      case "trigger": return { exit: "next" };
      case "wait": return { wait: "time", until: new Date(now.getTime() + c.minutes! * 60_000) };
      case "check": return { exit: rulesHold(c.match ?? "all", c.rules ?? [], order.facts, c.groups) ? "yes" : "no" };
      case "check_address": return { exit: order.facts.address_complete === true ? "complete" : "incomplete" };
      case "message":
        if (!order.phone) throw new StepFailed("no_phone");
        return (await this.tells(run, "customer")) ?? this.deliver(run, order, {
          body: c.text!, only: c.channel ?? "whatsapp", ...(c.marketing ? { purpose: "marketing" as const } : {}), ...(c.imageUrl ? { imageUrl: c.imageUrl } : {}),
        }, c, (sent) => ({ exit: "sent", ...sent }));
      case "ask": return this.ask(run, node, order);
      case "upsell": return this.offer(run, node, order);
      case "notify_team": {
        const text = fillWords(c.text!, order.words(inArabic(c.text!) ? "ar" : "en", now));
        const other = await this.tells(run, "team");
        if (other) return other;
        const ok = await this.sending(run, () => this.deps.messenger.sendTelegram(tenant, text));
        if (ok === true) return { exit: "sent", output: { text }, channel: "telegram" };
        if (ok === false) throw new StepFailed("no_channel");
        return ok;
      }
      case "set_status": {
        if (order.status === c.to) return { exit: "updated", output: { status: order.status } };
        if (c.to === "cancelled") {
          // A program never cancels for the business: a person decides. Only the customer's own answer cancels by itself.
          await this.problem(run, node, "FLOW_CANCEL_ASKED", 24);
          return { exit: "not_updated", output: { status: order.status, wanted: c.to, asked: true } };
        }
        const done = run.notes.moved;
        run.notes.moved = c.to!;
        const moved = await ports.move(tenant, order.orderId, c.to as "confirmed" | "on_hold", `Automation: ${run.flow_name}`);
        if (!moved) { if (done) run.notes.moved = done; else delete run.notes.moved; }
        else if (c.to === "confirmed") delete run.notes.waited; // Fresh news: the automatic message may tell it too.
        return { exit: moved ? "updated" : "not_updated", output: { status: moved ? c.to : order.status, wanted: c.to } };
      }
      case "assign": {
        const to = await ports.assignCaller(tenant, order.orderId, c.userId ?? null);
        return to ? { exit: "assigned", output: { name: to.name } } : { exit: "not_assigned" };
      }
      case "tag":
        await ports.tag(tenant, order.orderId, c.add ?? [], c.remove ?? []);
        return { exit: "next", output: { add: c.add ?? [], remove: c.remove ?? [] } };
      case "note": {
        const text = fillWords(c.text!, order.words(inArabic(c.text!) ? "ar" : "en", now));
        await ports.note(tenant, order.orderId, `${run.flow_name}: ${text}`, `${run.id} ${node.id}`);
        return { exit: "next", output: { text } };
      }
      case "issue":
        await this.problem(run, node, "FLOW_ISSUE", c.hours ?? 24, { title: c.title, note: c.text ? fillWords(c.text, order.words(inArabic(c.text) ? "ar" : "en", now)) : undefined }, c.userId);
        return { exit: "next" };
      case "ship": {
        run.acted = "ship_unclear";
        const r = await ports.ship(tenant, order.orderId);
        run.acted = null;
        // The parcel may exist: not by the "failed" way, which may tell the customer it doesn't.
        if (r.unclear) throw new StepFailed("ship_unclear", r.error ?? null, true);
        if (!r.ok) throw new StepFailed("not_shipped", r.error ?? null);
        return { exit: "created", output: { trackingNumber: r.trackingNumber ?? null } };
      }
    }
  }

  private async problem(run: Run, node: FlowNode, code: string, hours: number, more: Record<string, unknown> = {}, ownerId?: string): Promise<void> {
    await this.deps.ports.problem(run.organization_id, run.order_id, code, { flow: run.flow_name, runId: run.id, nodeId: node.id, messageId: run.answer?.messageId, ...more }, hours, ownerId ?? null);
  }

  /** Sends, and turns what the provider said into: sent, try later, or failed. */
  private async sending<T>(run: Run, send: () => Promise<T>): Promise<T | Extract<Outcome, { wait: string }>> {
    try {
      run.acted = "no_answer";
      return await send();
    } catch (error) {
      const failure = failureOf(error);
      if (failure !== "uncertain") run.acted = null;
      const detail = (error as Error).message.slice(0, 300);
      if (failure === "uncertain") throw new StepFailed("no_answer", detail, true);
      const minutes = failure === "temporary" ? retryAfterMinutes(run.tries + 1) : failure === "account" && run.tries + 1 < MAX_TRIES ? ACCOUNT_WAIT_MINUTES : null;
      if (minutes === null) throw new StepFailed((error as MessagingError).providerCode ?? failure, detail);
      return { wait: "retry", until: new Date(this.deps.clock.now().getTime() + minutes * 60_000), output: { problem: detail } };
    }
  }

  private async deliver(
    run: Run, order: OrderNow, message: Omit<OutboundMessage, "to" | "purpose"> & Partial<Pick<OutboundMessage, "purpose">>, c: { template?: string; params?: string[] },
    then: (sent: { output: Record<string, unknown>; channel: string; messageId: string | null }) => Outcome,
  ): Promise<Outcome> {
    if (!order.phone) throw new StepFailed("no_phone");
    const lang = inArabic(message.body) ? "ar" : "en";
    const words = order.words(lang, this.deps.clock.now());
    const body = fillWords(message.body, words);
    if (body.length > SHORT_TEXT && !c.template && (message.buttons || message.list || message.imageUrl)) throw new StepFailed("too_long");
    const sent = await this.sending(run, () => this.deps.messenger.send(run.organization_id, {
      purpose: "transactional", ...message, to: order.phone, body, ...(c.template ? { templateName: c.template, templateParams: (c.params ?? []).map((p) => fillWords(p, words)) } : {}),
    }));
    if ("wait" in sent) return sent;
    if (sent.channel === "simulated") { run.acted = null; throw new StepFailed("no_channel"); }
    // With a template the customer reads Meta's wording, not ours.
    return then({ output: c.template ? { template: c.template, values: (c.params ?? []).map((p) => fillWords(p, words)) } : { text: body }, channel: sent.channel, messageId: sent.providerMessageId });
  }

  private choices(node: FlowNode, now: Date): { id: string; title: string }[] {
    const c = node.config;
    return c.question === "choices" ? c.choices ?? [] : c.question === "call_day" ? this.deps.words.days(now) : c.question === "cancel_reason" ? [...this.deps.words.reasons] : [];
  }

  private async ask(run: Run, node: FlowNode, order: OrderNow): Promise<Outcome> {
    const c = node.config;
    const now = this.deps.clock.now();
    const confirms = asksOrder(node);
    // Answered meanwhile, by a call or in the shop: asking now would only confuse.
    if (confirms && !(AWAITING_ANSWER as readonly string[]).includes(order.status)) return { exit: "not_updated", output: { status: order.status, already: true } };
    const before = await this.ready(run, confirms);
    if (typeof before === "string") return { exit: "not_updated", output: { status: order.status, already: before } };
    const rows = this.choices(node, now).map((x) => ({ id: `flow:${run.id}:${node.id}:${x.id}`, title: x.title.trim() }));
    const arabic = inArabic(c.text!);
    let outcome: Outcome | undefined;
    try {
      outcome = await this.deliver(run, order, {
        body: c.text!, only: "whatsapp",
        ...(rows.length === 0 ? {} : rows.length <= 3 ? { buttons: rows } : { list: { open: arabic ? "اختار" : "Choose", rows } }),
      }, c, (sent) => ({ wait: "answer", until: new Date(now.getTime() + c.minutes! * 60_000), ...sent }));
      return outcome;
    } finally {
      // It clearly did not go out: the customer was not asked. In doubt, they were.
      if (before.first && run.acted === null) await this.server((db) => db.query("update flow_runs set asked_at = null where id = $1", [run.id]));
    }
  }

  /**
   * Before a question goes out it is written down that it may have: from then
   * on the usual confirmation keeps quiet, a tap that is faster than us is
   * kept, and whatever happens next, a person hears of it. A string: they must
   * not be asked now, as someone or something else already did.
   */
  private async ready(run: Run, confirms: boolean): Promise<{ first: boolean } | "asked" | "calling"> {
    return this.server((c) => together(c, async () => {
      if (confirms) {
        await c.query("select pg_advisory_xact_lock(hashtextextended($1, 7))", [run.order_id]);
        const task = (await c.query<{ sends: number; busy: boolean; sending: boolean }>(
          `select sends, assigned_to is not null or next_attempt_at is not null as busy, coalesce(next_send_at > now(), false) as sending from cod_tasks
            where organization_id = $1 and order_id = $2 and status in ('pending', 'needs_agent') order by created_at desc limit 1 for update`, [run.organization_id, run.order_id])).rows[0];
        const other = await c.query(
          "select 1 from flow_runs where order_id = $1 and id <> $2 and asked_at > now() - make_interval(days => $3) limit 1", [run.order_id, run.id, ASKED_DAYS]);
        if (task?.busy) return "calling";
        if (other.rowCount || (task && (task.sends > 0 || task.sending))) return "asked";
      }
      const mine = (await c.query<{ before: Date | null }>(
        `update flow_runs r set waiting_for = 'answer', asked_at = case when $3 then coalesce(r.asked_at, now()) else r.asked_at end from flow_runs b
          where r.id = $1 and b.id = r.id and r.status = 'running' and r.claimed_at = $2::timestamptz returning b.asked_at as before`, [run.id, run.claimed_at, confirms])).rows[0];
      if (!mine) throw new RunLost();
      return { first: confirms && mine.before === null };
    }));
  }

  private async offer(run: Run, node: FlowNode, order: OrderNow): Promise<Outcome> {
    const c = node.config;
    const offer = await this.eligible(run.organization_id, c.offerId!, order);
    if (!offer) return { exit: "not_eligible" };
    const arabic = inArabic(offer.message);
    await this.ready(run, false);
    // Before it is sent: an offer in a customer's hands must never be unknown here.
    await this.server((db) => db.query(
      "insert into upsell_answers (organization_id, offer_id, run_id, order_id, price_minor) values ($1, $2, $3, $4, $5) on conflict (run_id, offer_id) do update set result = 'sent', sent_at = now()",
      [run.organization_id, c.offerId, run.id, order.orderId, offer.price_minor]));
    const text = offer.message.replaceAll("{product}", offer.product).replaceAll("{price}", offer.price);
    try {
      return await this.deliver(run, order, {
        body: text, only: "whatsapp", purpose: "marketing",
        buttons: [
          { id: `flow:${run.id}:${node.id}:accept`, title: arabic ? "ضيفه للطلب" : "Add it" },
          { id: `flow:${run.id}:${node.id}:reject`, title: arabic ? "لا شكراً" : "No, thanks" },
        ],
      }, {}, (sent) => ({ wait: "answer", until: new Date(this.deps.clock.now().getTime() + c.minutes! * 60_000), ...sent }));
    } catch (error) {
      // They want no offers, or had enough: that is not a failure.
      if (error instanceof StepFailed && NO_OFFER.includes(error.code)) return { exit: "not_eligible", output: { why: error.code } };
      throw error;
    } finally {
      if (run.acted === null) await this.server((db) => db.query("delete from upsell_answers where run_id = $1 and offer_id = $2 and result = 'sent'", [run.id, c.offerId]));
    }
  }

  private async eligible(tenantId: string, offerId: string, order: OrderNow) {
    if (!OFFER_OPEN.includes(order.status) || order.facts.has_parcel === true) return null;
    const r = await this.server(async (db) => (await db.query<{ price_minor: number; message: string; name_ar: string; name_en: string; sku: string; currency: string }>(
      `select u.price_minor, u.message, p.name_ar, p.name_en, v.sku, o.currency
         from upsell_offers u join variants v on v.id = u.variant_id join products p on p.id = v.product_id
         join orders o on o.organization_id = u.organization_id and o.id = $3
        where u.organization_id = $1 and u.id = $2 and u.active and p.status = 'active'
          -- The product became cheaper than its offer.
          and (coalesce(v.price_minor, 0) = 0 or u.price_minor <= v.price_minor)
          and (not u.needs_product or exists (select 1 from order_lines l join variants lv on lv.id = l.variant_id where l.order_id = o.id and lv.product_id = u.trigger_product_id))
          and not exists (select 1 from order_lines l where l.order_id = o.id and l.variant_id = u.variant_id)`, [tenantId, offerId, order.orderId])).rows[0]);
    if (!r) return null;
    const arabic = inArabic(r.message);
    return {
      ...r, product: (arabic ? r.name_ar || r.name_en : r.name_en || r.name_ar),
      price: new Intl.NumberFormat(arabic ? "ar-EG" : "en-EG", { style: "currency", currency: r.currency, maximumFractionDigits: 2, minimumFractionDigits: 0 }).format(r.price_minor / 100),
    };
  }

  /** The customer answered, or the time for it is over. */
  private async answered(run: Run, node: FlowNode, order: OrderNow): Promise<Outcome> {
    const tenant = run.organization_id;
    if (!run.answer) {
      // Closed for answers, unless one came this very moment.
      const now = await this.server(async (db) => (await db.query<{ answer: Answer | null; lost: boolean }>(
        `with shut as (update flow_runs set waiting_for = null where id = $1 and status = 'running' and claimed_at = $2::timestamptz and answer is null returning asked_message_id)
         select r.answer, exists (select 1 from shut s join message_deliveries d on d.provider_message_id = s.asked_message_id
                                   where d.organization_id = r.organization_id and d.channel = 'whatsapp' and d.status = 'failed') as lost
           from flow_runs r where r.id = $1`, [run.id, run.claimed_at])).rows[0]);
      run.answer = now?.answer ?? null;
      if (!run.answer && now?.lost) {
        if (node.kind === "upsell") await this.server((db) => db.query("delete from upsell_answers where run_id = $1 and offer_id = $2 and result = 'sent'", [run.id, node.config.offerId]));
        throw new StepFailed("not_delivered");
      }
    }
    const { answer } = run;
    const { ports } = this.deps;
    const c = node.config;
    if (node.kind === "upsell") {
      const save = (result: string) => this.server((db) => db.query(
        "update upsell_answers set result = $3, answered_at = case when $3 = 'no_response' then null else now() end where run_id = $1 and offer_id = $2", [run.id, c.offerId, result]));
      if (!answer) { await save("no_response"); return { exit: "no_response" }; }
      if (answer.value !== "accept") { await save("rejected"); return { exit: "rejected" }; }
      const offer = await this.eligible(tenant, c.offerId!, order);
      if (!offer) {
        await save("not_eligible");
        // They said yes: someone has to tell them, even if it can't be added.
        await this.problem(run, node, "FLOW_OFFER_TOO_LATE", 24);
        return { exit: "not_eligible", output: { answer: "accept" } };
      }
      await save("accepted");
      await this.problem(run, node, "FLOW_OFFER_ACCEPTED", 12, { sku: offer.sku, note: `${offer.product} (${offer.sku}): ${offer.price}` });
      return { exit: "accepted", output: { answer: "accept", sku: offer.sku } };
    }
    if (!answer) return { exit: "no_response" };
    if (c.question === "address") {
      await this.problem(run, node, "FLOW_ADDRESS_ANSWER", 12, { note: answer.text });
      return { exit: "answered", output: { answer: "address" } };
    }
    if (c.question === "call_day") {
      if (await ports.callOn(tenant, order.orderId, answer.value, answer.messageId)) return { exit: "answered", output: { answer: answer.value } };
      await this.problem(run, node, "FLOW_CUSTOMER_ANSWER", 12, { note: answer.value });
      return { exit: "not_updated", output: { answer: answer.value } };
    }
    const choice = (c.choices ?? []).find((x) => x.id === answer.value);
    // "Why?" is asked after a cancellation. On an order that goes on, the answer is a matter for a person.
    if (c.question === "cancel_reason" && order.status !== "cancelled") {
      await this.problem(run, node, "FLOW_CUSTOMER_ANSWER", 12, { note: this.titleOf(node, answer.value) });
      return { exit: "not_updated", output: { answer: this.titleOf(node, answer.value) } };
    }
    const said = c.question === "cancel_reason" || choice?.means === "cancel" ? "cancelled" as const : choice?.means === "confirm" ? "confirmed" as const : null;
    const output = { answer: choice?.title ?? answer.value };
    if (said) {
      const reason = c.question === "cancel_reason" && isCancelReason(answer.value) ? answer.value : null;
      const result = await ports.customerSaid(tenant, order.orderId, said, answer.messageId, reason);
      if (result !== "done") {
        if (result === "refused") await this.problem(run, node, "FLOW_CUSTOMER_ANSWER", 4, { said, note: choice?.title });
        // Never tell a customer something is done while it is not.
        return { exit: "not_updated", output };
      }
      if (said === "cancelled") run.notes.cancelled = true;
      else {
        run.notes.confirmed = true;
        delete run.notes.waited; // Fresh news: the automatic message may tell it too.
      }
    }
    return { exit: c.question === "choices" ? answer.value : "answered", output };
  }

  /* ── Answers coming in ────────────────────────────────────────────── */

  /**
   * A message from a customer. Not null when it belongs to a flow, so nobody
   * else may read it as something else: a "no" to our question must never
   * cancel an order. Only a phone of that customer counts. Words that don't
   * clearly answer one open question change nothing; a person sees them.
   */
  async reply(tenantId: string, message: InboundAnswer): Promise<{ orderId: string | null } | null> {
    const digits = digitsOnly(message.from);
    const tap = TAP.exec(message.choiceId ?? "");
    if (message.choiceId?.startsWith("flow:") && (!tap || digits.length < 8)) return { orderId: null };
    // Another message's button names its own order.
    if (digits.length < 8 || (message.choiceId && !tap)) return null;
    if (tap) return this.tapped(tenantId, digits, tap[1]!, tap[2]!, tap[3]!, message.messageId);

    // Read before, and broken off after it was clear which order it is about.
    const before = await this.server((c) => readFor(c, tenantId, message.messageId));
    if (before?.by === "usual") return null;
    const found = await this.server(async (c) => ({
      // What flows wrote to this phone lately, newest first; `open`: a question that may still be answered.
      sent: (await c.query<Asked>(
        `select distinct on (r.id, s.node_id) r.id as "runId", r.order_id as "orderId", s.node_id as "nodeId", s.kind, s.started_at as at, v.graph,
                s.kind <> 'message' and r.node_id = s.node_id and r.answer is null
                  and ((r.status in ('running', 'waiting') and r.waiting_for = 'answer') or (r.status = 'failed' and r.error_code = any($5) and s.started_at > now() - interval '1 day')) as open
           from flow_run_steps s join flow_runs r on r.id = s.run_id join orders o on o.id = r.order_id join customers cu on cu.id = o.customer_id
           join flow_versions v on v.flow_id = r.flow_id and v.version = r.version
          where s.organization_id = $1 and s.kind in ('message', 'ask', 'upsell') and ${THEIR_PHONE}
            and (s.provider_message_id is not null or s.error_code = any($5) or s.status = 'running')
            and case when $3::text is null then s.started_at > now() - make_interval(hours => $4) or (r.status = 'waiting' and r.waiting_for = 'answer' and r.node_id = s.node_id)
                     else s.provider_message_id = $3 end
          order by r.id, s.node_id, s.started_at desc`, [tenantId, digits, message.answersTo ?? null, RECENT_HOURS, PERHAPS_ASKED])).rows
        .sort((a, b) => b.at.getTime() - a.at.getTime()),
      // The usual question, open for any customer with this phone.
      usual: (await c.query<{ order_id: string; at: Date | null }>(
        `select t.order_id, t.last_sent_at as at from cod_tasks t join orders o on o.id = t.order_id join customers cu on cu.id = o.customer_id
          where t.organization_id = $1 and t.sends > 0 and t.status in ('pending', 'needs_agent') and o.status in ('pending', 'on_hold', 'validated') and ${THEIR_PHONE}
          order by t.last_sent_at desc nulls last limit 10`, [tenantId, digits])).rows,
    }));
    const about = <T>(list: T[], order: (x: T) => string) => (before ? list.filter((x) => order(x) === before.orderId) : list);
    const sent = about(found.sent, (s) => s.orderId);
    const usual = about(found.usual, (t) => t.order_id);
    const last = sent[0];
    if (!last) return before ? { orderId: before.orderId } : null;
    const said = this.deps.words.yesOrNo(message.text);
    const open = sent.filter((s) => s.open);
    const others = message.answersTo ? [] : usual;
    const { messageId } = message;

    if (open.length === 0) {
      const question = sent.find((s) => s.kind !== "message");
      if (before) {
        // The answer was never saved, and the question closed meanwhile: a person reads it.
        if (before.by === "flow") await this.leave(tenantId, question ?? last, message.text, messageId);
        return { orderId: before.orderId };
      }
      if (!message.answersTo) {
        const usualLast = others[0]?.at?.getTime() ?? 0;
        // The usual question came later, or only news did: it is that one they answer.
        if (others.length > 0 && (question?.at.getTime() ?? 0) <= usualLast) return null;
      }
      if (!said && !message.answersTo) return null;
      await this.leave(tenantId, question ?? last, message.text, messageId);
      for (const t of others.filter((x) => x.order_id !== (question ?? last).orderId).slice(0, 3)) await this.deps.ports.customerWrote(tenantId, t.order_id, message.text, messageId);
      return { orderId: (question ?? last).orderId };
    }
    const [one] = open;
    if (open.length === 1 && others.length === 0 && one && !this.deps.off) {
      const node = one.graph.nodes.find((n) => n.id === one.nodeId);
      const answer = node ? this.understood(node, message.text, said) : null;
      if (answer) {
        await this.server((c) => readAs(c, tenantId, messageId, one.orderId, "flow"));
        if (await this.save(tenantId, one.runId, one.nodeId, { ...answer, messageId })) return { orderId: one.orderId };
      }
    }
    // Several questions wait, or the words fit none: nobody guesses.
    for (const s of open.slice(0, 3)) await this.leave(tenantId, s, message.text, messageId);
    for (const t of others.filter((x) => !open.some((s) => s.orderId === x.order_id)).slice(0, 3)) await this.deps.ports.customerWrote(tenantId, t.order_id, message.text, messageId);
    return { orderId: one!.orderId };
  }

  /** What typed words answer to this question; null when that is not clear. */
  private understood(node: FlowNode, text: string, said: "confirmed" | "cancelled" | null): Omit<Answer, "messageId"> | null {
    const { plain } = this.deps.words;
    if (node.kind === "ask" && node.config.question === "address") {
      // "No" or "cancel" is no address, and a word is not enough.
      return said || text.trim().length < 8 ? null : { value: "address", text: text.trim().slice(0, 500) };
    }
    if (node.kind !== "ask") return null;
    const byTitle = this.choices(node, this.deps.clock.now()).find((o) => plain(o.title) === plain(text));
    if (byTitle) return { value: byTitle.id };
    const byWord = node.config.question === "choices" && said
      ? (node.config.choices ?? []).filter((x: FlowChoice) => x.means === (said === "confirmed" ? "confirm" : "cancel")) : [];
    return byWord.length === 1 ? { value: byWord[0]!.id } : null;
  }

  /** The customer's words, for a person: on the order's timeline and on the Problems page. */
  private async leave(tenantId: string, at: { runId: string; orderId: string; nodeId: string }, words: string, messageId: string, eachMessage = false): Promise<void> {
    await this.deps.ports.customerWrote(tenantId, at.orderId, words, messageId);
    await this.deps.ports.problem(tenantId, at.orderId, "FLOW_CUSTOMER_ANSWER", { runId: at.runId, nodeId: at.nodeId, messageId, note: words.trim().slice(0, 300) }, 4, null, eachMessage);
  }

  private titleOf(node: FlowNode, value: string): string {
    if (node.kind === "upsell") return value === "accept" ? "✓" : "✗";
    return this.choices(node, this.deps.clock.now()).find((x) => x.id === value)?.title ?? value;
  }

  private async tapped(tenantId: string, digits: string, runId: string, nodeId: string, value: string, messageId: string): Promise<{ orderId: string | null }> {
    const run = await this.server(async (c) => (await c.query<{ order_id: string; graph: FlowGraph; status: string; fresh: boolean; chosen: string | null }>(
      `select r.order_id, v.graph, o.status, coalesce(s.started_at > now() - make_interval(days => $5), false) as fresh, s.exit as chosen
         from flow_runs r join orders o on o.id = r.order_id join customers cu on cu.id = o.customer_id
         join flow_versions v on v.flow_id = r.flow_id and v.version = r.version
         left join lateral (select started_at, exit from flow_run_steps where run_id = r.id and node_id = $4 order by started_at desc limit 1) s on true
        where r.organization_id = $1 and r.id = $3::uuid and ${THEIR_PHONE}`, [tenantId, digits, runId, nodeId, BUTTON_DAYS])).rows[0]);
    const node = run?.graph.nodes.find((n) => n.id === nodeId);
    // Only answers we offered: the id comes from outside.
    const offered = !node ? false : node.kind === "upsell" ? value === "accept" || value === "reject"
      : node.config.question === "choices" ? (node.config.choices ?? []).some((x) => x.id === value)
        : node.config.question === "call_day" ? /^\d{4}-\d{2}-\d{2}$/.test(value) : node.config.question === "cancel_reason" && isCancelReason(value);
    if (!run || !node || !offered) return { orderId: null };
    const done = { orderId: run.order_id };
    if (!this.deps.off && (await this.save(tenantId, runId, nodeId, { value, messageId }, run.fresh))) return done;
    // The same button once more.
    if (run.chosen === value || (node.kind === "upsell" && run.chosen === (value === "accept" ? "accepted" : "rejected"))) return done;

    // Too late for the flow. The customer's word on their order still counts, while the order waits for it.
    const at = { runId, nodeId, orderId: run.order_id };
    if (node.kind === "upsell") {
      const late = await this.server((c) => c.query(
        "update upsell_answers set result = case when $3 = 'accept' then 'too_late' else 'rejected' end, answered_at = now() where run_id = $1 and offer_id = $2 and result in ('sent', 'no_response')",
        [runId, node.config.offerId, value]));
      if (value === "accept" && (late.rowCount || run.chosen === "rejected")) await this.deps.ports.problem(tenantId, run.order_id, "FLOW_OFFER_TOO_LATE", { runId, nodeId }, 24, null);
      return done;
    }
    const means = node.config.question === "choices" ? node.config.choices?.find((x) => x.id === value)?.means : undefined;
    if (!this.deps.off && run.fresh && (means === "confirm" || means === "cancel")) {
      const said = means === "confirm" ? "confirmed" : "cancelled";
      if (run.status === said) return done;
      if ((AWAITING_ANSWER as readonly string[]).includes(run.status) && (await this.deps.ports.customerSaid(tenantId, run.order_id, said, messageId, null)) !== "refused") return done;
    }
    if (node.config.question === "cancel_reason" && run.status === "cancelled" && isCancelReason(value)) {
      await this.deps.ports.customerSaid(tenantId, run.order_id, "cancelled", messageId, value);
      return done;
    }
    await this.leave(tenantId, at, this.titleOf(node, value), messageId);
    return done;
  }

  /** The first answer counts. The run goes on at the next pass, or at once with `runDue`. */
  private async save(tenantId: string, runId: string, nodeId: string, answer: Answer, fresh = true): Promise<boolean> {
    return this.server(async (c) => (await c.query(
      // A run that is still sending goes on by itself; its own pass finds the answer.
      `with saved as (update flow_runs set answer = $4::jsonb, status = case when status = 'running' then status else 'waiting' end, waiting_for = 'answer',
              resume_at = now(), error_code = null, error_detail = null, finished_at = null
        where organization_id = $1 and id = $2 and node_id = $3 and answer is null
          and ((status in ('waiting', 'running') and waiting_for = 'answer') or ($7 and status = 'failed' and error_code = any($5))) returning 1),
            noted as (update inbound_messages set read_by = 'flow_saved' where organization_id = $1 and message_id = $6 and read_by = 'flow' and exists (select 1 from saved)),
            -- It did arrive, then: nobody has to find that out any more.
            known as (update exceptions set status = 'resolved', resolution = 'The customer answered it.', resolved_at = now()
                       where organization_id = $1 and reason_code = 'FLOW_UNCLEAR' and status = 'open' and metadata ->> 'runId' = $2::text and exists (select 1 from saved)
                         and order_id = (select order_id from flow_runs where id = $2))
       select 1 from saved`,
      [tenantId, runId, nodeId, JSON.stringify(answer), PERHAPS_ASKED, answer.messageId.slice(0, 300), fresh])).rowCount === 1);
  }

  /* ── Keeping the record ───────────────────────────────────────────── */

  private async order(tenantId: string, orderId: string): Promise<OrderNow | undefined> {
    return this.server(async (c) => (await ordersNow(c, tenantId, [orderId], this.deps.clock.now())).get(orderId));
  }

  /** Written before the step does anything. A step that was waiting goes on in its own line. */
  private async open(run: Run, node: FlowNode): Promise<{ id: string; stale: boolean }> {
    return this.server(async (c) => (await c.query<{ id: string; stale: boolean }>(
      `with again as (update flow_run_steps set status = 'running' where run_id = $2 and node_id = $3 and status = 'waiting' returning id, started_at),
            fresh as (insert into flow_run_steps (organization_id, run_id, node_id, kind, attempt, status)
                      select $1, $2, $3, $4, $5, 'running' where not exists (select 1 from again) returning id)
       select id, started_at < now() - make_interval(hours => $6) as stale from again union all select id, false from fresh`,
      [run.organization_id, run.id, node.id, node.kind, run.attempt, STALE_HOURS])).rows[0]!);
  }

  private async closeStep(stepId: string, status: "done" | "failed" | "waiting", r: { exit?: string | null; output?: Record<string, unknown>; code?: string; detail?: string | null; channel?: string; messageId?: string | null }): Promise<void> {
    await this.server((c) => c.query(
      `update flow_run_steps set status = $2, exit = $3, output = output || $4::jsonb, error_code = $5, error_detail = $6, channel = coalesce($7, channel),
              provider_message_id = coalesce($8, provider_message_id), finished_at = case when $2 = 'waiting' then null else clock_timestamp() end where id = $1`,
      [stepId, status, r.exit ?? null, JSON.stringify(r.output ?? {}), r.code ?? null, r.detail?.slice(0, 500) ?? null, r.channel ?? null, r.messageId ?? null]));
  }

  /** False: the run is not ours any more (stopped by a person, or taken for cut off). */
  private async move(run: Run, to: string): Promise<boolean> {
    const ok = await this.server(async (c) => (await c.query(
      `update flow_runs set node_id = $2, waiting_for = null, tries = 0, answer = null, asked_message_id = null, notes = $3::jsonb
        where id = $1 and status = 'running' and claimed_at = $4::timestamptz`, [run.id, to, JSON.stringify(run.notes), run.claimed_at])).rowCount === 1);
    Object.assign(run, { node_id: to, waiting_for: null, tries: 0, answer: null });
    return ok;
  }

  private async pause(run: Run, node: FlowNode, w: Extract<Outcome, { wait: string }>): Promise<void> {
    const kept = await this.server((c) => c.query(
      `update flow_runs set status = 'waiting', waiting_for = $2, tries = case when $2 = 'retry' and not $7 then tries + 1 else tries end, asked_message_id = $4, notes = $5::jsonb,
              -- Some answer before we are done sending.
              resume_at = case when $2 = 'answer' and answer is not null then now() else $3 end
        where id = $1 and status = 'running' and claimed_at = $6::timestamptz`,
      [run.id, w.wait, w.until, w.wait === "answer" ? w.messageId ?? null : null, JSON.stringify(run.notes), run.claimed_at, w.polite === true]));
    // Stopped meanwhile: the step does not wait for anything any more.
    if (kept.rowCount) return;
    await this.server((c) => c.query("update flow_run_steps set status = 'done', finished_at = now() where run_id = $1 and node_id = $2 and status = 'waiting'", [run.id, node.id]));
    if (w.wait !== "answer") await this.said(run, false);
  }

  private async end(run: Run, status: "completed" | "failed" | "cancelled", code: string | null = null, detail: string | null = null): Promise<void> {
    await this.said(run, false);
    run.ended = code;
    const answered = await this.server((c) => together(c, async () => {
      const mine = await c.query(
        `update flow_runs set status = $2, waiting_for = null, error_code = $3, error_detail = $4, finished_at = now(), notes = $5::jsonb, handled_at = null, handled_by = null
          where id = $1 and status = 'running' and claimed_at = $6::timestamptz and ($7 or answer is null)`,
        [run.id, status, code, detail?.slice(0, 500) ?? null, JSON.stringify(run.notes), run.claimed_at, run.answer !== null || code !== "no_answer"]);
      // Not ours any more, or their answer came in this very moment.
      if (!mine.rowCount) return true;
      await c.query("update flow_run_steps set status = 'done', finished_at = now() where run_id = $1 and status = 'waiting'", [run.id]);
      await this.handBack(c, run.organization_id, run.order_id, run.id);
      return false;
    }));
    if (answered) await this.answeredAlready(run);
    else if (code === "no_answer" || code === "ship_unclear") await this.unclear(run.organization_id, { runId: run.id, orderId: run.order_id, nodeId: run.node_id }, code);
  }

  /** It asked for the confirmation and ended without one: a person calls, or the order would wait for nobody. */
  private async handBack(c: PoolClient, tenantId: string, orderId: string, runId: string): Promise<void> {
    await c.query(
      `update cod_tasks t set status = 'needs_agent' where t.organization_id = $1 and t.order_id = $2 and t.status = 'pending'
          and exists (select 1 from flow_runs r where r.id = $3 and r.asked_at is not null)
          and not exists (select 1 from flow_runs r where r.order_id = $2 and r.asks_confirmation and r.status in ('pending', 'running', 'waiting'))`, [tenantId, orderId, runId]);
  }

  private async server<T>(work: (c: PoolClient) => Promise<T>): Promise<T> {
    return runAsServer(async () => {
      const client = await this.deps.pool.connect();
      try {
        return await work(client);
      } finally {
        client.release();
      }
    });
  }
}

/** All of it or nothing. */
async function together<T>(c: PoolClient, work: () => Promise<T>): Promise<T> {
  await c.query("begin");
  try {
    const result = await work();
    await c.query("commit");
    return result;
  } catch (error) {
    await c.query("rollback").catch(() => undefined);
    throw error;
  }
}

/** `cu` is the customer: this number ($2, digits) is theirs now, main or extra. */
const THEIR_PHONE = `(regexp_replace(cu.phone, '[^0-9]', '', 'g') = $2
  or exists (select 1 from customer_phones cp where cp.organization_id = cu.organization_id and cp.customer_id = cu.id and regexp_replace(cp.phone, '[^0-9]', '', 'g') = $2))`;
