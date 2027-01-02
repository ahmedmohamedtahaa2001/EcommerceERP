import type { Pool } from "pg";

import { runAsServer } from "../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../infrastructure/supabase/with-org";
import { storable } from "./storable";
import {
  INBOX_RETENTION_DAYS,
  inboxRetryDelayMs,
  STALE_CLAIM_MS,
  statusAfterInboxFailure,
} from "./rules";
import { INBOX_PROVIDERS, type InboxEvent, type InboxEventInput, type InboxProvider, type InboxStatus } from "./types";

const PER_BUSINESS = 5;

interface InboxRow {
  id: string;
  organization_id: string;
  provider: InboxProvider;
  topic: string;
  delivery_id: string;
  event_id: string | null;
  external_resource_id: string | null;
  payload: unknown;
  status: InboxStatus;
  attempts: number;
  received_at: Date;
  processed_at: Date | null;
  next_attempt_at: Date;
  last_error: string | null;
}

const COLUMNS = `id, organization_id, provider, topic, delivery_id, event_id, external_resource_id, payload,
  status, attempts, received_at, processed_at, next_attempt_at, last_error`;

function toEvent(row: InboxRow, withPayload = true): InboxEvent {
  return {
    id: row.id,
    organizationId: row.organization_id,
    provider: row.provider,
    topic: row.topic,
    deliveryId: row.delivery_id,
    eventId: row.event_id,
    externalResourceId: row.external_resource_id,
    payload: withPayload ? row.payload : null,
    status: row.status,
    attempts: row.attempts,
    receivedAt: row.received_at.toISOString(),
    processedAt: row.processed_at?.toISOString() ?? null,
    nextAttemptAt: row.next_attempt_at.toISOString(),
    lastError: row.last_error,
  };
}

export interface InboxCounts {
  waiting: number;
  failed: number;
  dead: number;
  /** Oldest delivery not processed yet (lag), or null. */
  oldestWaitingAt: string | null;
  lastReceivedAt: Record<InboxProvider, string | null>;
}

/** Storage for the webhook inbox. Writes from webhooks and the worker run as the server. */
export class InboxService {
  constructor(
    private readonly pool: Pool,
    private readonly random: () => number = Math.random,
  ) {}

  /**
   * Stores one delivery. A delivery already stored (same provider and
   * delivery id) is not stored again: `duplicate` is true.
   */
  async enqueue(tenantId: string, input: InboxEventInput): Promise<{ id: string | null; duplicate: boolean }> {
    return runAsServer(() =>
      withOrg(this.pool, tenantId, async (client) => {
        const r = await client.query<{ id: string }>(
          `insert into integration_inbox
             (organization_id, provider, topic, delivery_id, event_id, external_resource_id, payload)
           values ($1, $2, $3, $4, $5, $6, $7)
           on conflict (organization_id, provider, delivery_id) do nothing
           returning id`,
          [
            tenantId,
            input.provider,
            input.topic,
            input.deliveryId,
            input.eventId ?? null,
            input.externalResourceId ?? null,
            storable(input.payload ?? null),
          ],
        );
        const id = r.rows[0]?.id ?? null;
        return { id, duplicate: id === null };
      }),
    );
  }

  /**
   * Claims up to `limit` due deliveries of any business, oldest first.
   * `for update skip locked` lets several API servers share the work
   * without two of them taking the same delivery. At most `PER_BUSINESS` of
   * one business: a flood at one must not hold up the others.
   */
  async claim(limit: number, providers: readonly InboxProvider[] = INBOX_PROVIDERS): Promise<InboxEvent[]> {
    return runAsServer(async () => {
      const r = await this.pool.query<InboxRow>(
        `with taken as (update integration_inbox i
            set status = 'processing', claimed_at = now(), attempts = i.attempts + 1
          where i.id in (
            select d.id from (select distinct organization_id from integration_inbox
                               where status in ('received', 'failed') and next_attempt_at <= now() and provider = any($2)) o
             cross join lateral (
               select id, next_attempt_at from integration_inbox
                where organization_id = o.organization_id and status in ('received', 'failed') and next_attempt_at <= now() and provider = any($2)
                order by next_attempt_at, received_at
                for update skip locked
                limit ${PER_BUSINESS}) d
             order by d.next_attempt_at
             limit $1)
          returning i.*)
         -- What a customer wrote first is read first; an update gives its rows back in any order.
         select ${COLUMNS} from taken order by next_attempt_at, received_at, id`,
        [limit, providers],
      );
      return r.rows.map((row) => toEvent(row));
    });
  }

  async complete(event: InboxEvent): Promise<void> {
    await runAsServer(() =>
      this.pool.query(
        // A customer's words live in their conversation, under its own cleaning rules: no second copy stays here.
        `update integration_inbox set status = 'processed', processed_at = now(), last_error = null,
                payload = case when provider = 'whatsapp' then '{}'::jsonb else payload end
          where organization_id = $1 and id = $2`,
        [event.organizationId, event.id],
      ),
    );
  }

  /**
   * Records a failed try. `retryAfterMs` (a handler asking to wait, e.g. a
   * busy lock) does not use up an attempt.
   */
  async fail(event: InboxEvent, error: string, retryAfterMs?: number): Promise<InboxStatus> {
    const attempts = retryAfterMs === undefined ? event.attempts : Math.max(0, event.attempts - 1);
    const status = retryAfterMs === undefined ? statusAfterInboxFailure(attempts) : "failed";
    const delay = retryAfterMs ?? inboxRetryDelayMs(attempts, this.random);
    await runAsServer(() =>
      this.pool.query(
        `update integration_inbox
            set status = $3, attempts = $4, last_error = $5,
                next_attempt_at = now() + ($6::double precision * interval '1 millisecond')
          where organization_id = $1 and id = $2`,
        [event.organizationId, event.id, status, attempts, error.slice(0, 1000), delay],
      ),
    );
    return status;
  }

  /** Deliveries left `processing` by a crashed worker go back in the queue. */
  async reclaimStale(): Promise<number> {
    return runAsServer(async () => {
      const r = await this.pool.query(
        `update integration_inbox
            set status = 'failed', last_error = coalesce(last_error, 'Interrupted (the server restarted).'),
                next_attempt_at = now()
          where status = 'processing' and claimed_at < now() - ($1::double precision * interval '1 millisecond')`,
        [STALE_CLAIM_MS],
      );
      return r.rowCount ?? 0;
    });
  }

  /** Drops processed deliveries older than the retention period. */
  async prune(): Promise<number> {
    return runAsServer(async () => {
      const r = await this.pool.query(
        `delete from integration_inbox
          where (status = 'processed' and processed_at < now() - ($1::int * interval '1 day'))
             -- Given up: customers' words are not kept for ever.
             or (provider = 'whatsapp' and status = 'dead' and received_at < now() - ($1::int * interval '1 day'))`,
        [INBOX_RETENTION_DAYS],
      );
      return r.rowCount ?? 0;
    });
  }

  /** Newest first, without payloads (they carry customer data). */
  async list(
    tenantId: string,
    filter: { status?: InboxStatus | "open"; provider?: InboxProvider; limit?: number; before?: string | null } = {},
  ): Promise<InboxEvent[]> {
    const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
    const status = filter.status ?? "open";
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<InboxRow>(
        `select ${COLUMNS} from integration_inbox
          where organization_id = $1
            and (case when $2 = 'open' then status in ('received', 'processing', 'failed', 'dead') else status = $2 end)
            and ($3::text is null or provider = $3)
            and ($4::timestamptz is null or received_at < $4::timestamptz)
          order by received_at desc
          limit $5`,
        [tenantId, status, filter.provider ?? null, filter.before ?? null, limit],
      );
      return r.rows.map((row) => toEvent(row, false));
    });
  }

  async counts(tenantId: string): Promise<InboxCounts> {
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<{
        waiting: number; failed: number; dead: number; oldest: Date | null; shopify: Date | null; bosta: Date | null; whatsapp: Date | null;
      }>(
        `select
           (select count(*)::int from integration_inbox where organization_id = $1 and status in ('received', 'processing')) as waiting,
           (select count(*)::int from integration_inbox where organization_id = $1 and status = 'failed') as failed,
           (select count(*)::int from integration_inbox where organization_id = $1 and status = 'dead') as dead,
           (select min(received_at) from integration_inbox where organization_id = $1 and status in ('received', 'processing', 'failed')) as oldest,
           (select max(received_at) from integration_inbox where organization_id = $1 and provider = 'shopify') as shopify,
           (select max(received_at) from integration_inbox where organization_id = $1 and provider = 'bosta') as bosta,
           (select max(received_at) from integration_inbox where organization_id = $1 and provider = 'whatsapp') as whatsapp`,
        [tenantId],
      );
      const row = r.rows[0]!;
      return {
        waiting: row.waiting,
        failed: row.failed,
        dead: row.dead,
        oldestWaitingAt: row.oldest?.toISOString() ?? null,
        lastReceivedAt: { shopify: row.shopify?.toISOString() ?? null, bosta: row.bosta?.toISOString() ?? null, whatsapp: row.whatsapp?.toISOString() ?? null },
      };
    });
  }

  /** A person sends a failed or dead delivery through again. False when there is none. */
  async retry(tenantId: string, id: string): Promise<boolean> {
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query(
        `update integration_inbox set status = 'failed', attempts = 0, next_attempt_at = now()
          where organization_id = $1 and id = $2 and status in ('failed', 'dead')`,
        [tenantId, id],
      );
      return (r.rowCount ?? 0) > 0;
    });
  }
}
