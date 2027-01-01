import { eventProblem } from "@saturn/contracts";
import type { Pool, PoolClient } from "pg";

import { runAsServer } from "../supabase/request-context";

/**
 * The reading side of the event log (`outbox_events`). Events are written by
 * the database with the change itself; here each one is checked against its
 * contract, once, and opened to whoever reads the log. One that is not sound
 * starts nothing and goes to the dead letters, where a person sees it.
 *
 * There is no queue and no cursor: an event waits in its table until it was
 * read, so a stop, a crash or a late commit loses nothing, and two servers at
 * once take different rows.
 */

const AT_ONCE = 500;
/** A big import must not hold up everything else; the rest is for the next pass. */
const PAGES = 20;
export const EVENT_DEAD_LETTER = "domain-event";

interface Waiting { id: string; organization_id: string; event_type: string; event_version: number; payload: unknown }

export class EventLog {
  constructor(private readonly pool: Pool) {}

  /** Checks what is new, for one business or for all. */
  async accept(tenantId: string | null = null): Promise<{ accepted: number; refused: number }> {
    const total = { accepted: 0, refused: 0 };
    for (let page = 0; page < PAGES; page++) {
      const done = await this.page(tenantId);
      total.accepted += done.accepted;
      total.refused += done.refused;
      if (done.accepted + done.refused < AT_ONCE) break;
    }
    return total;
  }

  private page(tenantId: string | null): Promise<{ accepted: number; refused: number }> {
    return this.together(async (c) => {
      const { rows } = await c.query<Waiting>(
        `select id, organization_id, event_type, event_version, payload from outbox_events
          where published_at is null and refused is null and ($1::uuid is null or organization_id = $1)
          order by created_at limit $2 for update skip locked`, [tenantId, AT_ONCE]);
      const bad = rows.flatMap((e) => { const problem = eventProblem({ type: e.event_type, version: e.event_version, payload: e.payload }); return problem ? [{ ...e, problem }] : []; });
      const wrong = new Set(bad.map((e) => e.id));
      const good = rows.filter((e) => !wrong.has(e.id)).map((e) => e.id);
      if (good.length > 0) await c.query("update outbox_events set published_at = now() where id = any($1::uuid[])", [good]);
      // Without the payload: what it holds may be exactly what should not be there.
      if (bad.length > 0) await c.query(
        `with b as (update outbox_events e set refused = x.problem, attempts = e.attempts + 1 from unnest($1::uuid[], $2::text[]) x(id, problem) where e.id = x.id returning e.*)
         insert into dlq_entries (organization_id, source, payload, error, attempts, status)
         select organization_id, $3, jsonb_build_object('eventId', id, 'type', event_type, 'version', event_version), refused, 1, 'dead' from b`,
        [bad.map((e) => e.id), bad.map((e) => e.problem), EVENT_DEAD_LETTER]);
      return { accepted: good.length, refused: bad.length };
    });
  }

  /**
   * A refused event once more, after the program learned to read it. True: it
   * is open now. It keeps the time it happened, so an old one starts nothing.
   */
  again(tenantId: string, eventId: string): Promise<boolean> {
    return this.together(async (c) => {
      const e = (await c.query<Waiting>(
        "select id, organization_id, event_type, event_version, payload from outbox_events where organization_id = $1 and id::text = $2 and refused is not null for update", [tenantId, eventId])).rows[0];
      if (!e) return false;
      const problem = eventProblem({ type: e.event_type, version: e.event_version, payload: e.payload });
      await c.query("update outbox_events set refused = $2, attempts = attempts + 1, published_at = case when $2::text is null then now() end where id = $1", [e.id, problem]);
      return problem === null;
    });
  }

  private together<T>(work: (c: PoolClient) => Promise<T>): Promise<T> {
    return runAsServer(async () => {
      const c = await this.pool.connect();
      try {
        await c.query("begin");
        const result = await work(c);
        await c.query("commit");
        return result;
      } catch (error) {
        await c.query("rollback").catch(() => undefined);
        throw error;
      } finally {
        c.release();
      }
    });
  }
}
