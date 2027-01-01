import { withOrg } from "../../../infrastructure/supabase/with-org";
import { keysetClause } from "../../platform/platform/service";
import { aboutMessages, normalizeReply } from "@saturn/domain";
import { randomUUID } from "node:crypto";

import type { Pool, PoolClient } from "pg";

export type RiskTier = "low" | "medium" | "high";
export type CodOutcome = "confirmed" | "changed" | "cancelled" | "no_answer";
export type ReturnStatus =
  | "requested"
  | "approved"
  | "label_issued"
  | "in_transit_back"
  | "received"
  | "inspected"
  | "dispositioned"
  | "closed";
export type Disposition =
  "restock" | "refurbish" | "outlet" | "liquidate" | "discard";

export class CodError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 422, readonly code?: string) {
    super(message);
    this.name = "CodError";
    this.statusCode = statusCode;
  }
}

const CONFIRM_WORDS = new Set(
  ["1", "yes", "y", "yeah", "yep", "ok", "okay", "sure", "confirm", "confirmed",
   "ايوه", "ايوا", "اه", "نعم", "تمام", "موافق", "اكيد", "اكد", "مؤكد", "ماشي", "تأكيد", "✅"].map(normalizeReply),
);
const CANCEL_WORDS = new Set(
  ["2", "no", "n", "nope", "cancel", "canceling", "cancelled", "لا", "لأ", "لاء", "مش", "مفيش",
   "الغاء", "الغي", "الغيه", "مش عايز", "مش عاوز"].map(normalizeReply),
);
const CHANGE_WORDS = ["غير", "تغيير", "عدل", "تعديل", "change", "edit"].map(normalizeReply);

/** What may stand beside a "no" without changing it. */
const BESIDE_NO = new Set(
  ("شكرا خلاص معلش اسف اسفه من فضلك لو سمحت يا فندم حضرتك انا ده دي الطلب الاوردر اوردر طلب طلبي اوردري الطلبيه "
   + "it that this the my order please pls thanks thank you sorry").split(" ").map(normalizeReply),
);
const WANT = new Set(["عايز", "عاوز", "عايزه", "عاوزه", "عايزين", "عاوزين", "عايزاه", "عاوزاه"].map(normalizeReply));
/** What may stand beside a "yes" without changing it. */
const BESIDE_YES = new Set(
  ("شكرا تسلم تسلموا يا فندم باشا حضرتك حضرتكم من فضلك لو سمحت سمحتم ان شاء الله باذن انا الطلب الاوردر اوردر طلب طلبي اوردري الطلبيه جدا طبعا ابعته ابعتوه ابعتها ابعتوها ابعتوا "
   + "please pls thanks thank you sir my the order it send of course").split(" ").map(normalizeReply),
);
const CANCEL_VERBS = new Set(["cancel", "canceling", "cancelled", "الغاء", "الغي", "الغيه"].map(normalizeReply));
/** "Not interested", "changed my mind": begins like a change, and is none. */
const NO_CHANGE = /^(غير (مهتم|موافق|راضي|راغب|محتاج)|غيرت راي|changed? (my )?mind)/;
/** Speaks of cancelling, in whatever words. */
export const mentionsCancel = (text: string): boolean => /الغ[اوي]|كنسل|cancel/.test(normalizeReply(text));

/** Every word is a "no" or changes nothing about it. "مفيش مشكله" and "no problem" are not. */
function onlyNo(words: string[]): boolean {
  // "مش عايز الغي" is the opposite, and "no, cancel" can be either.
  if (words.some((w) => CANCEL_VERBS.has(w)) && words.some((w) => CANCEL_WORDS.has(w) && !CANCEL_VERBS.has(w))) return false;
  return words.every((w, i) => {
    if (WANT.has(w)) return words[i - 1] === "مش";
    // "No, this is my order."
    if (w === "ده" || w === "دي") return false;
    // "مش" says no only with what follows it.
    if (w === "مش") return words.length === 1 || WANT.has(words[i + 1] ?? "");
    return CANCEL_WORDS.has(w) || BESIDE_NO.has(w);
  });
}

/**
 * Parses a customer's reply to a confirmation request: "1"/"2", Arabic and
 * English yes/no. The answer must be the whole message, courtesies aside:
 * cancelling on "مفيش مشكله" loses a good order, and confirming on "تمام بس
 * الغيها" ships one nobody wants. A question ("نعم؟") is no answer.
 * Asking to change something ("غير العنوان") is `changed`. Anything else
 * is `null`, so a person reads it.
 */
export function parseConfirmationReply(text: string): CodOutcome | null {
  const normalized = normalizeReply(text);
  if (normalized === "") return null;
  if (NO_CHANGE.test(normalized)) return null;
  if (CHANGE_WORDS.some((w) => normalized.startsWith(w))) return "changed";
  if (/[?؟]/.test(text)) return null;
  if (CANCEL_WORDS.has(normalized)) return "cancelled";
  if (CONFIRM_WORDS.has(normalized)) return "confirmed";
  const words = normalized.split(" ");
  // "إلغاء الاشتراك" and "no more messages" begin like a "no", but are not about the order.
  if (startsWithNo(text)) return onlyNo(words) && !aboutMessages(normalized) ? "cancelled" : null;
  if (CONFIRM_WORDS.has(words[0]!) && words.every((w, i) => CONFIRM_WORDS.has(w) || BESIDE_YES.has(w) || (w === "مفيش" && words[i + 1] === "مشكله") || (w === "مشكله" && words[i - 1] === "مفيش"))) return "confirmed";
  return null;
}

/** Begins like a "no", whatever comes after it. */
export const startsWithNo = (text: string): boolean => {
  const words = normalizeReply(text).split(" ");
  return CANCEL_WORDS.has(words[0]!) || CANCEL_WORDS.has(words.slice(0, 2).join(" "));
};

export interface RiskScore {
  tier: RiskTier;
  reasons: string[];
  /** The raw point total, so thresholds can live in tenant settings. */
  points: number;
}

/**
 * Rule-based risk scoring (roadmap P2-S7-T02). Deterministic: the same
 * inputs always produce the same tier and the same reasons.
 */
export function scoreRisk(input: {
  priorRefusals: number;
  priorRtos: number;
  governorateRtoRate: number;
  orderValueMinor: number;
  averageOrderValueMinor: number;
  addressQuality: "complete" | "partial" | "missing";
  confirmationOutcome: CodOutcome | null;
}): RiskScore {
  const reasons: string[] = [];
  let points = 0;

  if (input.priorRefusals > 0) {
    points += input.priorRefusals * 25;
    reasons.push(`${input.priorRefusals} prior refusal(s) on this phone`);
  }
  if (input.priorRtos > 0) {
    points += input.priorRtos * 25;
    reasons.push(`${input.priorRtos} prior return-to-sender on this phone`);
  }
  if (input.governorateRtoRate > 0.2) {
    points += 20;
    reasons.push(
      `Governorate return rate ${Math.round(input.governorateRtoRate * 100)}%`,
    );
  }
  if (
    input.averageOrderValueMinor > 0 &&
    input.orderValueMinor > input.averageOrderValueMinor * 2
  ) {
    points += 15;
    reasons.push("Order value is more than double the customer average");
  }
  if (input.addressQuality !== "complete") {
    points += input.addressQuality === "missing" ? 40 : 25;
    reasons.push(
      input.addressQuality === "missing"
        ? "Address is incomplete"
        : "Address is only partially complete",
    );
  }
  if (input.confirmationOutcome === "cancelled") {
    points += 40;
    reasons.push("Customer cancelled during confirmation");
  } else if (input.confirmationOutcome === "no_answer") {
    points += 10;
    reasons.push("Customer did not answer the confirmation request");
  }

  const tier: RiskTier =
    points >= 60 ? "high" : points >= 25 ? "medium" : "low";
  return { tier, reasons, points };
}

export interface CodServiceDeps {
  pool: Pool;
  clock: { now(): Date };
  /** Tenant-level thresholds; below `medium` is low, below `high` is medium. */
  thresholds?: { medium: number; high: number };
}

export class CodService {
  constructor(private readonly deps: CodServiceDeps) {}

  /** Creates a confirmation task for a COD order. */
  async createTask(
    tenantId: string,
    input: {
      orderId: string;
      channel?: "whatsapp" | "sms" | "call";
      dueAt?: Date;
    },
  ): Promise<{ id: string; status: string; attempts: number; dueAt: Date }> {
    return withOrg(this.deps.pool, tenantId, (client) => this.createTaskIn(client, tenantId, input));
  }

  /** The same, inside the caller's transaction. */
  async createTaskIn(
    client: PoolClient,
    tenantId: string,
    input: { orderId: string; channel?: "whatsapp" | "sms" | "call"; dueAt?: Date },
  ): Promise<{ id: string; status: string; attempts: number; dueAt: Date }> {
    const id = randomUUID();
    const dueAt =
      input.dueAt ??
      new Date(this.deps.clock.now().getTime() + 24 * 3600 * 1000);
    // One open question per order, also when two requests validate it at once.
    await client.query(`select pg_advisory_xact_lock(hashtextextended('cod-task:' || $1, 0))`, [input.orderId]);
    const open = await client.query<{ id: string; status: string; attempts: number; due_at: Date }>(
      `select id, status, attempts, due_at from cod_tasks
        where organization_id = $1 and order_id = $2 and status in ('pending', 'needs_agent') limit 1`,
      [tenantId, input.orderId],
    );
    const existing = open.rows[0];
    if (existing) return { id: existing.id, status: existing.status, attempts: existing.attempts, dueAt: existing.due_at };
    await client.query(
      `insert into cod_tasks (id, organization_id, order_id, status, channel, due_at)
       values ($1,$2,$3,'pending',$4,$5)`,
      [id, tenantId, input.orderId, input.channel ?? "whatsapp", dueAt],
    );
    return { id, status: "pending", attempts: 0, dueAt };
  }

  /** Records one attempt. After `maxNoAnswers` unanswered attempts the task
   * is handed to an agent queue. */
  async recordAttempt(
    tenantId: string,
    taskId: string,
    input: {
      channel: "whatsapp" | "sms" | "call";
      outcome: CodOutcome;
      response?: string;
    },
    maxNoAnswers = 3,
  ): Promise<{
    taskId: string;
    attempts: number;
    status: string;
    outcome: CodOutcome | null;
  }> {
    const result = await withOrg(
      this.deps.pool,
      tenantId,
      async (client) => {
        const task = await client.query<{
          id: string;
          attempts: number;
          status: string;
        }>(
          `select id, attempts, status from cod_tasks where organization_id=$1 and id=$2 for update`,
          [tenantId, taskId],
        );
        const row = task.rows[0];
        if (!row) throw new CodError("Confirmation task not found.", 404);
        if (row.status === "resolved") {
          throw new CodError("This task is already resolved.");
        }

        const attempts = row.attempts + 1;
        const resolved = input.outcome !== "no_answer";
        const status = resolved
          ? "resolved"
          : attempts >= maxNoAnswers || row.status === "needs_agent"
            ? "needs_agent"
            : "pending";
        const outcome = resolved ? input.outcome : null;

        await client.query(
          `insert into cod_attempts (organization_id, task_id, channel, outcome, response)
         values ($1,$2,$3,$4,$5)`,
          [
            tenantId,
            taskId,
            input.channel,
            input.outcome,
            input.response ?? null,
          ],
        );
        await client.query(
          `update cod_tasks set attempts=$3, status=$4, outcome=$5,
                resolved_at = case when $4='resolved' then now() else null end
          where organization_id=$1 and id=$2`,
          [tenantId, taskId, attempts, status, outcome],
        );
        return { taskId, attempts, status, outcome };
      },
    );
    return result;
  }

  async listTasks(
    tenantId: string,
    filter: {
      status?: string;
      orderId?: string;
      limit?: number;
      cursor?: { createdAt: string; id: string } | null;
    } = {},
  ): Promise<
    {
      id: string;
      orderId: string;
      status: string;
      channel: string;
      attempts: number;
      outcome: string | null;
      dueAt: Date;
    }[]
  > {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const conditions = ["organization_id = $1"];
      const params: unknown[] = [tenantId];
      if (filter.status) {
        params.push(filter.status);
        conditions.push(`status = $${params.length}`);
      }
      if (filter.orderId) {
        params.push(filter.orderId);
        conditions.push(`order_id = $${params.length}`);
      }
      const limitClause = keysetClause(
        { limit: filter.limit, cursor: filter.cursor ?? null },
        conditions,
        params,
      );
      const r = await client.query<Record<string, unknown>>(
        `select * from cod_tasks where ${conditions.join(" and ")}
          order by created_at desc, id desc${limitClause}`,
        params,
      );
      return r.rows.map((row) => ({
        id: String(row.id),
        orderId: String(row.order_id),
        status: String(row.status),
        channel: String(row.channel),
        attempts: Number(row.attempts),
        outcome: (row.outcome as string | null) ?? null,
        dueAt: new Date(row.due_at as string),
        createdAt: new Date(row.created_at as string),
      }));
    });
  }

  /** Scores an order and stores the result. */
  async scoreOrder(tenantId: string, orderId: string): Promise<RiskScore> {
    const input = await this.collectRiskInputs(tenantId, orderId);
    const score = scoreRisk(input);
    await withOrg(this.deps.pool, tenantId, async (client) => {
      await client.query(
        `insert into risk_scores (organization_id, order_id, tier, reasons, points)
         values ($1,$2,$3,$4,$5)`,
        [
          tenantId,
          orderId,
          score.tier,
          JSON.stringify(score.reasons),
          score.points,
        ],
      );
    });
    return score;
  }

  async getLatestScore(
    tenantId: string,
    orderId: string,
  ): Promise<RiskScore | null> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const r = await client.query<{
        tier: string;
        reasons: string[];
        points: number;
      }>(
        `select tier, reasons, points from risk_scores
          where organization_id=$1 and order_id=$2
          order by created_at desc limit 1`,
        [tenantId, orderId],
      );
      const row = r.rows[0];
      if (!row) return null;
      return {
        tier: row.tier as RiskTier,
        reasons: row.reasons ?? [],
        points: row.points ?? 0,
      };
    });
  }

  private async collectRiskInputs(
    tenantId: string,
    orderId: string,
  ): Promise<Parameters<typeof scoreRisk>[0]> {
    return withOrg(this.deps.pool, tenantId, async (client) => {
      const order = await client.query<{
        customer_id: string;
        amount_minor: number;
        governorate_code: string | null;
        line1: string | null;
        city: string | null;
      }>(
        `select o.customer_id,
                coalesce((select sum(p.amount_minor + p.prepaid_minor) from payments p
                           where p.organization_id=o.organization_id and p.order_id=o.id),0)::int as amount_minor,
                a.governorate_code, a.line1, a.city
           from orders o left join addresses a on a.id = o.address_id
          where o.organization_id=$1 and o.id=$2`,
        [tenantId, orderId],
      );
      const o = order.rows[0];
      if (!o) throw new CodError("Order not found.", 404);

      const history = await client.query<{
        prior_refusals: string;
        prior_rtos: string;
        avg_amount: string;
      }>(
        `select
           count(*) filter (where p.status='failed')::text as prior_refusals,
           count(*) filter (where o.status='returned_to_sender')::text as prior_rtos,
           coalesce(avg(p.amount_minor + p.prepaid_minor),0)::text as avg_amount
         from orders o join payments p on p.order_id = o.id and p.organization_id = o.organization_id
         where o.organization_id=$1 and o.customer_id=$2 and o.id <> $3`,
        [tenantId, o.customer_id, orderId],
      );
      const h = history.rows[0];

      const gov = await client.query<{ rto_rate: string }>(
        `select count(*) filter (where o.status='returned_to_sender')::float /
                 greatest(count(*),1) as rto_rate
           from orders o join addresses a on a.id=o.address_id
          where o.organization_id=$1 and a.governorate_code=$2`,
        [tenantId, o.governorate_code ?? ""],
      );

      // The latest confirmation for this order: a cancel or no answer raises risk.
      const confirmation = await client.query<{ outcome: CodOutcome | null }>(
        `select case when status = 'needs_agent' and coalesce(last_result, 'no_answer') in ('no_answer', 'busy', 'switched_off')
                     then 'no_answer' when outcome <> 'closed_elsewhere' then outcome end as outcome
           from cod_tasks where organization_id = $1 and order_id = $2
          order by created_at desc limit 1`,
        [tenantId, orderId],
      );

      const addressQuality: "complete" | "partial" | "missing" = !o.line1
        ? "missing"
        : o.governorate_code && o.city
          ? "complete"
          : "partial";

      return {
        priorRefusals: Number(h?.prior_refusals ?? 0),
        priorRtos: Number(h?.prior_rtos ?? 0),
        governorateRtoRate: Number(gov.rows[0]?.rto_rate ?? 0),
        orderValueMinor: o.amount_minor,
        averageOrderValueMinor: Number(h?.avg_amount ?? 0),
        addressQuality,
        confirmationOutcome: confirmation.rows[0]?.outcome ?? null,
      };
    });
  }
}
