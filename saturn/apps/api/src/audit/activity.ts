import type { Pool } from "pg";

import type { AuditActorType } from "./types";

export interface ActivityEntry {
  tenantId: string;
  actorType: AuditActorType;
  actorId: string | null;
  /** e.g. "POST /v1/orders/:id/validate" */
  method: string;
  route: string;
  objectId: string | null;
  statusCode: number;
  durationMs: number;
  ip: string | null;
}

const FLUSH_EVERY_MS = 1_000;
const MAX_BATCH = 100;
/** If the database is unreachable, keep at most this many waiting entries. */
const MAX_BUFFER = 5_000;

/** The area a route belongs to: "/v1/orders/:id/validate" → "orders". */
export function resourceOf(route: string): string {
  const parts = route.split("/").filter(Boolean);
  const start = parts[0] === "v1" ? 1 : 0;
  return parts[start] ?? "unknown";
}

/**
 * Records every successful change made through the API — who, what, which
 * object, result and timing — as `request.<method>` rows in `audit_log`, so
 * nothing escapes the activity trail even where a route has no domain-level
 * audit entry. Writes are buffered and flushed as one multi-row insert, so
 * tracking adds no database round trip to the request itself.
 */
export class ActivityRecorder {
  private buffer: ActivityEntry[] = [];
  private timer: NodeJS.Timeout | null = null;
  private flushing: Promise<void> | null = null;

  constructor(private readonly pool: Pool | null) {}

  record(entry: ActivityEntry): void {
    if (!this.pool) return;
    if (this.buffer.length >= MAX_BUFFER) this.buffer.shift();
    this.buffer.push(entry);
    if (this.buffer.length >= MAX_BATCH) {
      void this.flush();
    } else if (!this.timer) {
      this.timer = setTimeout(() => void this.flush(), FLUSH_EVERY_MS);
      this.timer.unref();
    }
  }

  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.flushing) await this.flushing;
    if (!this.pool || this.buffer.length === 0) return;
    const batch = this.buffer.splice(0, MAX_BATCH);
    const values: unknown[] = [];
    const rows = batch.map((e, i) => {
      const b = i * 7;
      values.push(
        e.tenantId,
        e.actorType,
        e.actorId,
        `request.${e.method.toLowerCase()}`,
        `${e.method} ${e.route}`,
        e.objectId,
        JSON.stringify({ status: e.statusCode, durationMs: e.durationMs, ip: e.ip }),
      );
      return `($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5}, $${b + 6}, $${b + 7}::jsonb)`;
    });
    this.flushing = this.pool
      .query(
        `insert into audit_log (organization_id, actor_type, actor_id, action, object_type, object_id, after)
         values ${rows.join(", ")}`,
        values,
      )
      .then(() => undefined)
      .catch(() => {
        // Put the batch back (oldest first) and try again on the next flush.
        this.buffer = [...batch, ...this.buffer].slice(-MAX_BUFFER);
      })
      .finally(() => {
        this.flushing = null;
      });
    await this.flushing;
    if (this.buffer.length > 0 && !this.timer) {
      this.timer = setTimeout(() => void this.flush(), FLUSH_EVERY_MS);
      this.timer.unref();
    }
  }
}

/** The object a request acted on: its `:id` (or first) path parameter. */
export function activityIdOf(params: unknown): string | null {
  if (typeof params !== "object" || params === null) return null;
  const p = params as Record<string, unknown>;
  const value = p.id ?? Object.values(p)[0];
  return typeof value === "string" && value.length > 0 ? value.slice(0, 200) : null;
}
