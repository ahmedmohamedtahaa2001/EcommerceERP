export interface NewOutboxEvent {
  tenantId: string;
  eventType: string;
  payload: unknown;
}

export interface OutboxEventRecord {
  id: string;
  tenantId: string;
  eventType: string;
  payload: unknown;
  createdAt: Date;
  publishedAt: Date | null;
  attempts: number;
}

/** The minimal query surface the outbox writer needs — a `pg` client or
 * pool, kept generic so this package stays free of a `pg` dependency. */
export interface Queryable {
  query<T = unknown>(text: string, values?: unknown[]): Promise<{ rows: T[] }>;
}

/**
 * Appends one outbox row. Callers MUST pass the same client/transaction
 * they use for the domain change the event describes — that's what makes
 * the write transactional: if the domain change rolls back, so does this.
 */
export async function appendOutboxEvent(
  client: Queryable,
  event: NewOutboxEvent,
): Promise<void> {
  await client.query(
    `insert into outbox_events (organization_id, event_type, payload)
     values ($1, $2, $3::jsonb)`,
    [event.tenantId, event.eventType, JSON.stringify(event.payload)],
  );
}

export interface NewDomainEvent {
  tenantId: string;
  /** One of `DOMAIN_EVENTS` in @saturn/contracts. */
  type: string;
  /** The domain that says so. */
  producer: string;
  aggregateType: string;
  aggregateId: string;
  orderId?: string | null;
  /** The row that proves it, if there is one: told twice, it is still one event. */
  sourceId?: string | null;
  /** Ids, states and codes only. */
  payload: Record<string, unknown>;
}

/**
 * Writes an event the database cannot know by itself (most are written by
 * triggers on the domain's own rows). Same rule as above: the same
 * transaction as the change.
 */
export async function emitDomainEvent(client: Queryable, event: NewDomainEvent): Promise<void> {
  await client.query(
    "select emit_domain_event($1, $2, $3, $4, $5, $6, $7::jsonb, $8)",
    [event.tenantId, event.type, event.producer, event.aggregateType, event.aggregateId, event.orderId ?? null, JSON.stringify(event.payload), event.sourceId ?? null],
  );
}
