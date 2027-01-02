import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";

import { MARKETING_KEY, resolveMarketing, type MarketingLimits } from "../contexts/integration/connections/marketing-gate";
import { recordAudit } from "../contexts/platform/audit/record";
import type { AuditWriter } from "../contexts/platform/audit/types";
import { actorAndTenant, requirePermission, requirePrincipal, type RequestAuthenticator } from "../contexts/platform/auth/context";
import { runAsServer } from "../infrastructure/supabase/request-context";

/**
 * Rules over every automatic message: how many offers one customer may get,
 * and how long the words and numbers in old messages are kept. Nothing is
 * cleaned until the owner chooses a period.
 */
const KEEP_KEY = "automation.keep_days";
const KEEP = [30, 3650] as const;
const PER_PASS = 5000;

export interface MessageRules extends MarketingLimits { keepDays: number | null }

class MessageRulesError extends Error {
  readonly statusCode = 422;
  readonly code = "message-rules";
}
const keepDaysOf = (v: unknown): number | null => (Number.isInteger(v) && (v as number) >= KEEP[0] && (v as number) <= KEEP[1] ? (v as number) : null);

export class MessageRulesService {
  constructor(private readonly deps: { pool: Pool; settings: { get<T>(t: string, k: string, f: T): Promise<T>; set<T>(t: string, k: string, v: T): Promise<T> } }) {}

  async get(tenantId: string): Promise<MessageRules> {
    const { settings } = this.deps;
    return { ...resolveMarketing(await settings.get<unknown>(tenantId, MARKETING_KEY, {})), keepDays: keepDaysOf((await settings.get<{ days?: unknown }>(tenantId, KEEP_KEY, {})).days) };
  }

  async save(tenantId: string, input: unknown): Promise<{ before: MessageRules; rules: MessageRules }> {
    const before = await this.get(tenantId);
    const raw = { ...before, ...(typeof input === "object" && input !== null ? input : {}) } as Record<string, unknown>;
    const limits = resolveMarketing(raw);
    if (limits.perDay !== raw.perDay || limits.perWeek !== raw.perWeek || limits.perDay > limits.perWeek) throw new MessageRulesError("Offers per customer: 1 to 5 a day and 1 to 14 a week, the week not below the day.");
    if (raw.keepDays !== null && keepDaysOf(raw.keepDays) === null) throw new MessageRulesError(`Keep old messages for ${KEEP[0]} to ${KEEP[1]} days, or do not clean them.`);
    const rules: MessageRules = { ...limits, keepDays: raw.keepDays as number | null };
    await this.deps.settings.set(tenantId, MARKETING_KEY, limits);
    await this.deps.settings.set(tenantId, KEEP_KEY, { days: rules.keepDays });
    return { before, rules };
  }

  /** Takes names, numbers, links and words out of what ended long ago; what happened and when stays. */
  async clean(onError: (tenantId: string, error: unknown) => void): Promise<number> {
    const { pool } = this.deps;
    return runAsServer(async () => {
      // Counted for a week at most; kept a month.
      await pool.query("delete from marketing_sends where sent_at < now() - interval '30 days'");
      await pool.query("delete from team_outbox where created_at < now() - interval '30 days'");
      const orgs = (await pool.query<{ id: string; days: unknown }>("select organization_id as id, value -> 'days' as days from tenant_settings where key = $1", [KEEP_KEY])).rows;
      let cleaned = 0;
      for (const org of orgs) {
        const days = keepDaysOf(org.days);
        if (days === null) continue;
        try {
          for (const sql of [
            `update flow_run_steps set output = output - 'text' - 'values' - 'answer' - 'problem', error_detail = null where id in (
               select s.id from flow_run_steps s join flow_runs r on r.id = s.run_id
                where s.organization_id = $1 and r.finished_at < now() - make_interval(days => $2) and (s.output ?| array['text', 'values', 'answer', 'problem'] or s.error_detail is not null) limit ${PER_PASS})`,
            `update flow_runs set answer = null, error_detail = null where id in (
               select id from flow_runs where organization_id = $1 and finished_at < now() - make_interval(days => $2) and (answer is not null or error_detail is not null) limit ${PER_PASS})`,
            `update order_events set note = null where id in (
               select id from order_events where organization_id = $1 and event_type = 'note' and metadata @> '{"flow": true}' and note is not null and created_at < now() - make_interval(days => $2) limit ${PER_PASS})`,
            `update recipe_runs set body = null, recipient = null, detail = null where id in (
               select id from recipe_runs where organization_id = $1 and status not in ('queued', 'sending') and updated_at < now() - make_interval(days => $2)
                  and (body is not null or recipient is not null or detail is not null) limit ${PER_PASS})`,
            `update cart_recoveries set customer_name = null, phone = null, recovery_url = null, items = '[]'::jsonb, last_error = null where id in (
               select id from cart_recoveries where organization_id = $1 and status not in ('pending', 'uncertain') and abandoned_at < now() - make_interval(days => $2)
                  and updated_at < now() - make_interval(days => $2) and (customer_name is not null or phone is not null or recovery_url is not null) limit ${PER_PASS})`,
            `update cart_recovery_sends set detail = null where id in (
               select id from cart_recovery_sends where organization_id = $1 and created_at < now() - make_interval(days => $2) and detail is not null limit ${PER_PASS})`,
            `update message_outbox set message = '{}'::jsonb, recipient = null, error_detail = null where id in (
               select id from message_outbox where organization_id = $1 and next_attempt_at is null and status <> 'sending' and updated_at < now() - make_interval(days => $2) and recipient is not null limit ${PER_PASS})`,
            `update integration_inbox set payload = '{}'::jsonb where id in (
               select id from integration_inbox where organization_id = $1 and provider = 'whatsapp' and status = 'dead' and received_at < now() - make_interval(days => $2) and payload <> '{}'::jsonb limit ${PER_PASS})`,
            // The Inbox: the words and files go, that there was a message stays. Not while the customer waits.
            `update conversation_messages set body = null, file = null, template = null, error_detail = null where id in (
               select m.id from conversation_messages m join conversations v on v.id = m.conversation_id
                where m.organization_id = $1 and m.created_at < now() - make_interval(days => $2) and (m.body is not null or m.file is not null) and v.waiting_since is null limit ${PER_PASS})`,
            `update ticket_messages set body = '' where id in (
               select t.id from ticket_messages t join conversation_messages m on m.id = t.conversation_message_id
                where t.organization_id = $1 and t.created_at < now() - make_interval(days => $2) and m.body is null and t.body <> '' limit ${PER_PASS})`,
          ]) cleaned += (await pool.query(sql, [org.id, days])).rowCount ?? 0;
        } catch (error) {
          onError(org.id, error);
        }
      }
      return cleaned;
    });
  }
}

export function registerMessageRulesRoutes(app: FastifyInstance, options: { rules: MessageRulesService; requestAuth: RequestAuthenticator; audit: AuditWriter }): void {
  const { rules, requestAuth, audit } = options;
  const manage = { preHandler: requirePermission(requestAuth, "settings:write") };
  app.get("/v1/automation/message-rules", manage, async (request) => rules.get(actorAndTenant(requirePrincipal(request)).tenantId));
  app.put("/v1/automation/message-rules", manage, async (request) => {
    const saved = await rules.save(actorAndTenant(requirePrincipal(request)).tenantId, request.body);
    await recordAudit(request, audit, { action: "automation.message_rules_changed", objectType: "settings", objectId: null, before: saved.before, after: saved.rules });
    return saved.rules;
  });
}
