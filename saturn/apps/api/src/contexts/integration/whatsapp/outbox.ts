import type { Pool, PoolClient } from "pg";

import { runAsServer } from "../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../infrastructure/supabase/with-org";
import { eachOf } from "../../../infrastructure/jobs/each-of";
import { ACCOUNT_WAIT_MINUTES, fromSms, type OrgMessenger, type OutboundMessage, retryAfterMinutes } from "../connections/messaging";
import { choicesOf, compose, international } from "./compose";
import { failureOf, MessagingError } from "./errors";
import { storable } from "../webhook-inbox/storable";
import { AT_ONCE } from "./monitor";
import { META_CAPABILITIES } from "./meta/adapter";

/** What a module may queue. The rest of `OutboundMessage` is the outbox's own business. */
export type QueuedMessage = Pick<OutboundMessage, "to" | "body" | "purpose" | "templateParams" | "templateConfigKey" | "templateName" | "buttons" | "list" | "imageUrl" | "media" | "only" | "replyTo">;

export interface Enqueue {
  /** The module's own name for this message, e.g. "shipped:<order id>": asked twice, sent once (its record is kept for 30 days). */
  key: string;
  /** Which module asks, e.g. "orders". */
  source: string;
  message: QueuedMessage;
  orderId?: string;
  notBefore?: Date;
  /** After this it is old news and not sent any more. A day, unless said otherwise. */
  expiresAt?: Date;
}

export const OUTBOX_STATUSES = ["queued", "sending", "accepted", "failed", "uncertain", "expired", "withdrawn"] as const;
export type OutboxStatus = (typeof OUTBOX_STATUSES)[number];

export interface OutboxRow {
  id: string;
  source: string;
  key: string;
  orderId: string | null;
  status: OutboxStatus;
  provider: string | null;
  channel: string | null;
  attempts: number;
  errorCode: string | null;
  errorDetail: string | null;
  /** The provider's last word about it. */
  delivery: string | null;
  createdAt: Date;
  updatedAt: Date;
  nextAttemptAt: Date | null;
}

const LIFE_HOURS = 24;
/** One pass gives every business a turn. */
const PER_PASS = 20;
/** Nobody new is begun after this, so that a slow gateway leaves the next pass in time. */
const PASS_MS = 45_000;
/** Longer than the slowest answer we wait for: whoever had it is gone. */
const CUT_OFF_MINUTES = 5;
/** Providers keep a message's name for a day; well before that it stops counting as a promise. */
const REPEAT_HOURS = 20;
const MAX_REPEATS = 5;
const KEEP_DAYS = 30;

interface Claimed {
  id: string; message: Omit<QueuedMessage, "to">; recipient: string; attempts: number; uncertain_since: Date | null; error_code: string | null; sender: string | null; expires_at: Date;
}

/**
 * The shared queue for messages to customers. A module says once, in the
 * transaction of the change it tells about, what should be said; the
 * timetable carries it out. What failed for a while is tried again, what
 * waits for the account waits, and what may have arrived is repeated only
 * where the provider promises not to send it twice.
 *
 * Flows, confirmations, carts, automatic messages and the Inbox keep queues
 * of their own, as their state is part of their business. New modules use this.
 */
export class MessageOutbox {
  constructor(private readonly deps: {
    pool: Pool;
    messenger: Pick<OrgMessenger, "send" | "canReach" | "hasSms" | "whatsapp" | "perhapsSent">;
    clock: { now(): Date };
  }) {}

  /** `client`: the caller's open transaction. The message exists if, and only if, the change does. */
  async enqueue(tenantId: string, input: Enqueue, client?: PoolClient): Promise<{ id: string; duplicate: boolean }> {
    const { to, ...message } = input.message;
    const phone = international(to);
    // Refused now, where a person or a log sees it, and not hours later: by the widest rules, the provider's own come at sending.
    compose(message, {}, META_CAPABILITIES);
    if (choicesOf(message).some((c) => c.title.trim() === "" || c.id.length > 256)) throw new MessagingError("A choice needs words.", "refused", "bad-choice");
    const now = this.deps.clock.now();
    const expires = input.expiresAt ?? new Date(Math.max(now.getTime(), input.notBefore?.getTime() ?? 0) + LIFE_HOURS * 3_600_000);
    const put = async (c: PoolClient) => (await c.query<{ id: string; duplicate: boolean }>(
      "select * from message_enqueue($1, $2, $3, $4, $5, $6, $7, $8)",
      [tenantId, input.source, input.key, phone, storable(message), input.orderId ?? null, input.notBefore ?? now, expires])).rows[0]!;
    return client ? put(client) : withOrg(this.deps.pool, tenantId, put);
  }

  /** It is no longer true. False: too late, or there is none. */
  async withdraw(tenantId: string, key: string, client?: PoolClient): Promise<boolean> {
    const stop = async (c: PoolClient) => (await c.query<{ stopped: boolean }>("select message_withdraw($1, $2) as stopped", [tenantId, key])).rows[0]!.stopped;
    return client ? stop(client) : withOrg(this.deps.pool, tenantId, stop);
  }

  /** Everything due, business by business. */
  async runAll(problem: (tenantId: string, error: unknown) => void = () => undefined, stopping: () => boolean = () => false): Promise<{ sent: number; waiting: number; failed: number; unclear: number }> {
    const total = { sent: 0, waiting: 0, failed: 0, unclear: 0 };
    await runAsServer(async () => {
      const now = this.deps.clock.now();
      await this.deps.pool.query(
        `update message_outbox set status = case when provider_message_id is null then 'uncertain' else 'accepted' end, uncertain_since = coalesce(uncertain_since, claimed_at), error_code = case when provider_message_id is null then 'cut_off' end, next_attempt_at = case when provider_message_id is null then $1::timestamptz end, updated_at = $1
          where status = 'sending' and claimed_at < $1::timestamptz - make_interval(mins => $2)`, [now, CUT_OFF_MINUTES]);
      await this.deps.pool.query(
        "update message_outbox set status = 'expired', next_attempt_at = null, updated_at = $1 where status = 'queued' and next_attempt_at is not null and expires_at <= $1", [now]);
      await this.deps.pool.query(
        "delete from message_outbox where next_attempt_at is null and status <> 'sending' and updated_at < $1::timestamptz - make_interval(days => $2)", [now, KEEP_DAYS]);
      const due = (await this.deps.pool.query<{ id: string }>(
        "select organization_id as id from message_outbox where next_attempt_at <= $1 and status in ('queued', 'uncertain') group by 1 order by min(next_attempt_at)", [now])).rows;
      await eachOf(due, AT_ONCE, async (org) => {
        if (stopping()) return;
        try {
          await this.run(org.id, total, stopping);
        } catch (error) {
          problem(org.id, error);
        }
      });
    });
    return total;
  }

  private async run(tenantId: string, total: { sent: number; waiting: number; failed: number; unclear: number }, stopping: () => boolean): Promise<void> {
    const began = Date.now();
    for (let n = 0; n < PER_PASS && !stopping() && Date.now() - began < PASS_MS; n++) {
      const who = await this.deps.messenger.whatsapp(tenantId);
      const reachable = who !== null || (await this.deps.messenger.canReach(tenantId));
      const row = await this.claim(tenantId, reachable ? who?.sender ?? null : null);
      if (!row) return;
      if (!reachable && !row.uncertain_since) { await this.later(row, "queued", ACCOUNT_WAIT_MINUTES, "not_connected", null); total.waiting++; continue; }
      // An SMS has nothing to do with the WhatsApp connection in use.
      const { end, hopeless } = await this.carry(tenantId, row, row.message.only === "sms" ? null : who);
      total[end]++;
      if (hopeless) return;
    }
  }

  private async claim(tenantId: string, sender: string | null): Promise<Claimed | null> {
    const now = this.deps.clock.now();
    // `sender` keeps who tried it when the end of that try is unknown.
    return (await this.deps.pool.query<Claimed>(
      `update message_outbox m set status = 'sending', attempts = m.attempts + 1, claimed_at = $2, updated_at = $2,
              sender = case when m.uncertain_since is null then $3 else m.sender end
        where m.id = (select id from message_outbox where organization_id = $1 and next_attempt_at <= $2 and (status = 'uncertain' or (status = 'queued' and expires_at > $2))
                       order by next_attempt_at, created_at for update skip locked limit 1)
        returning m.id, m.message, m.recipient, m.attempts, m.uncertain_since, m.error_code, m.sender, m.expires_at`, [tenantId, now, sender])).rows[0] ?? null;
  }

  private async carry(tenantId: string, row: Claimed, who: Awaited<ReturnType<OrgMessenger["whatsapp"]>>): Promise<{ end: "sent" | "waiting" | "failed" | "unclear"; /** The next one would most likely wait in vain too. */ hopeless?: boolean }> {
    const now = this.deps.clock.now();
    const message: OutboundMessage = { ...row.message, to: row.recipient };
    // An offer takes a place in the customer's limit each time it is sent: it is not repeated by itself.
    const mayRepeat = (since: Date) => now < row.expires_at && who !== null && who.can.safeRepeat && row.sender === who.sender && message.purpose !== "marketing"
      && row.attempts < MAX_REPEATS && now.getTime() - since.getTime() < REPEAT_HOURS * 3_600_000;
    // The server stopped in the middle: WhatsApp may have said no, and an SMS gone out.
    const perhapsSms = row.error_code === "cut_off" && message.only !== "whatsapp" && (await this.deps.messenger.hasSms(tenantId));
    if (row.uncertain_since && (perhapsSms || !mayRepeat(row.uncertain_since))) {
      await this.end(row, "uncertain", null, null, null);
      await this.deps.messenger.perhapsSent(tenantId, message);
      return { end: "unclear" };
    }
    const repeatable = mayRepeat(row.uncertain_since ?? now);
    let sent: Awaited<ReturnType<OrgMessenger["send"]>>;
    try {
      sent = await this.deps.messenger.send(tenantId, {
        ...message, key: row.id,
        ...(who ? { from: who.sender } : {}),
        ...(repeatable ? { willRepeat: true as const } : {}),
        // Once it may have arrived on WhatsApp, an SMS would be the same message twice.
        ...(row.uncertain_since ? { only: "whatsapp" as const } : {}),
      });
    } catch (error) {
      const failure = failureOf(error);
      const code = (error instanceof MessagingError ? error.providerCode : null) ?? failure;
      const detail = (error as Error).message;
      // No answer, or trouble with the whole connection. An SMS or one paused template (Meta's 132...) says nothing about the others.
      // It is out, or asking again can't tell: nothing is wrong with the connection.
      const known = code === "IDEMPOTENCY_OUTCOME_UNKNOWN" || code === "no-message-id";
      const hopeless = !known && message.only !== "sms" && !fromSms(error) && (failure === "uncertain" || (failure === "account" && !code.startsWith("132")));
      // After a try nobody knows the end of, a later "no" says nothing about that first one.
      if (failure === "uncertain" || row.uncertain_since) {
        const final = !repeatable || fromSms(error) || row.attempts >= MAX_REPEATS || known;
        if (!final) { await this.later(row, "uncertain", retryAfterMinutes(row.attempts) ?? 60, code, detail); return { end: "unclear", hopeless }; }
        await this.end(row, "uncertain", null, code, detail);
        // The messenger says so itself when it was not told that we try again.
        if (!fromSms(error) && (repeatable || failure !== "uncertain")) await this.deps.messenger.perhapsSent(tenantId, message);
        return { end: "unclear", hopeless };
      }
      const wait = failure === "temporary" ? retryAfterMinutes(row.attempts) : failure === "account" ? (code === "sender-changed" ? 1 : ACCOUNT_WAIT_MINUTES) : null;
      if (wait === null) { await this.end(row, "failed", null, failure === "temporary" ? "tries_used" : code, detail); return { end: "failed" }; }
      // Waiting for the account uses up no try: that is not the message's fault.
      await this.later(row, "queued", wait, code, detail, failure === "account");
      return { end: "waiting", hopeless };
    }
    // Outside the try: when this can't be written down, the row stays "sending" and ends as cut off. It is out, and not sent again as if it had failed.
    if (sent.channel === "simulated") { await this.later(row, "queued", ACCOUNT_WAIT_MINUTES, "not_connected", null); return { end: "waiting" }; }
    await this.end(row, "accepted", { channel: sent.channel, id: sent.providerMessageId, provider: sent.channel === "sms" ? "twilio_sms" : who?.provider ?? null }, null, null);
    return { end: "sent" };
  }

  private async later(row: Claimed, status: "queued" | "uncertain", minutes: number, code: string, detail: string | null, free = status === "queued" && code === "not_connected"): Promise<void> {
    const now = this.deps.clock.now();
    await this.deps.pool.query(
      `update message_outbox set status = $2, next_attempt_at = $3::timestamptz + make_interval(mins => $4), error_code = $5, error_detail = $6, updated_at = $3,
              attempts = attempts - case when $7 then 1 else 0 end, uncertain_since = case when $2 = 'uncertain' then coalesce(uncertain_since, $3) end
        where id = $1 and status = 'sending'`, [row.id, status, now, minutes, code.slice(0, 60), detail?.slice(0, 300) ?? null, free]);
  }

  private async end(row: Claimed, status: "accepted" | "failed" | "uncertain", sent: { channel: string; id: string | null; provider: string | null } | null, code: string | null, detail: string | null): Promise<void> {
    const now = this.deps.clock.now();
    await this.deps.pool.query(
      // The provider's report can be quicker than its own answer, and then it has the last word (`settle`).
      `update message_outbox set status = case when $2 = 'uncertain' and provider_message_id is not null then 'accepted' else $2 end, next_attempt_at = null,
              channel = coalesce($3, channel), provider_message_id = coalesce($4, provider_message_id), provider = coalesce($5, provider), error_code = coalesce($6, case when $2 = 'uncertain' then error_code end),
              error_detail = coalesce($7, case when $2 = 'uncertain' then error_detail end), updated_at = $8, uncertain_since = case when $2 = 'uncertain' then coalesce(uncertain_since, $8) else uncertain_since end
        where id = $1 and status = 'sending'`, [row.id, status, sent?.channel ?? null, sent?.id ?? null, sent?.provider ?? null, code?.slice(0, 60) ?? null, detail?.slice(0, 300) ?? null, now]);
  }

  /** The provider spoke about a message by the name we gave it: now we know that it got there. */
  async settle(tenantId: string, reports: readonly { key?: string; messageId: string }[], provider: string): Promise<void> {
    for (const r of reports) {
      if (!r.key || !/^[0-9a-f-]{36}$/i.test(r.key)) continue;
      await runAsServer(() => this.deps.pool.query(
        `update message_outbox set status = case when status = 'uncertain' then 'accepted' else status end, next_attempt_at = null, channel = 'whatsapp',
                provider_message_id = $3, provider = $4, error_code = null, error_detail = null, updated_at = now()
          where organization_id = $1 and id = $2 and status in ('sending', 'uncertain')`, [tenantId, r.key, r.messageId.slice(0, 300), provider]));
    }
  }

  async list(tenantId: string, filter: { status?: OutboxStatus; limit: number }): Promise<OutboxRow[]> {
    return withOrg(this.deps.pool, tenantId, async (c) => (await c.query<OutboxRow>(
      `select m.id, m.source, m.dedupe_key as key, m.order_id as "orderId", m.status, m.provider, m.channel, m.attempts, m.error_code as "errorCode", m.error_detail as "errorDetail",
              d.status as delivery, m.created_at as "createdAt", m.updated_at as "updatedAt", m.next_attempt_at as "nextAttemptAt"
         from message_outbox m left join message_deliveries d on d.organization_id = m.organization_id and d.channel = m.channel and d.provider_message_id = m.provider_message_id
        where m.organization_id = $1 and ($2::text is null or m.status = $2) order by m.updated_at desc, m.id limit $3`, [tenantId, filter.status ?? null, filter.limit])).rows);
  }

  async counts(tenantId: string): Promise<{ waiting: number; failed: number; uncertain: number }> {
    return withOrg(this.deps.pool, tenantId, async (c) => (await c.query<{ waiting: number; failed: number; uncertain: number }>(
      `select count(*) filter (where status in ('queued', 'sending'))::int as waiting, count(*) filter (where status in ('failed', 'expired'))::int as failed, count(*) filter (where status = 'uncertain')::int as uncertain
         from message_outbox where organization_id = $1 and updated_at > now() - interval '7 days'`, [tenantId])).rows[0]!);
  }
}
