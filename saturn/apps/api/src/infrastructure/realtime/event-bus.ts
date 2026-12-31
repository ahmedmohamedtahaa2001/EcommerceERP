import type { Pool, PoolClient } from "pg";

/** What every connected console hears about. Kept small: NOTIFY caps at 8 KB. */
export type SystemEvent =
  | {
      type: "changed";
      tenantId: string;
      /** Top-level API areas that changed, e.g. ["orders", "inventory"]. */
      resources: string[];
      actorId: string | null;
      at: string;
    }
  | {
      type: "sync";
      tenantId: string;
      runId: string;
      status: "running" | "success" | "partial" | "failed";
      trigger: string;
      at: string;
    };

type Listener = (event: SystemEvent) => void;

const CHANNEL = "saturn_events";
/** "changed" events for one business are merged within this window. */
const COALESCE_MS = 400;

/**
 * Fan-out of system events to every connected console, across every API
 * process: publishing goes through Postgres NOTIFY, and each process keeps
 * one LISTEN connection that hands events to its local subscribers.
 *
 * Bursts are cheap: "changed" events for the same business are coalesced
 * (resources merged) before they are sent, so a bulk edit of 500 rows is one
 * notification, and consoles refetch once.
 */
export class EventBus {
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly pending = new Map<
    string,
    { resources: Set<string>; actorId: string | null; timer: NodeJS.Timeout }
  >();
  private listenClient: PoolClient | null = null;
  private closed = false;
  private readonly watchers = new Set<Listener>();

  /**
   * @param pool holds the long-lived LISTEN connection.
   * @param publishPool sends NOTIFY (short queries); defaults to `pool`.
   */
  constructor(
    private readonly pool: Pool | null,
    private readonly publishPool: Pool | null = pool,
  ) {}

  /** Opens the LISTEN connection (reconnecting if it drops). */
  async start(): Promise<void> {
    if (!this.pool || this.closed) return;
    let client: PoolClient | null = null;
    try {
      client = await this.pool.connect();
      const connected = client;
      client.on("notification", (message) => {
        if (message.channel !== CHANNEL || !message.payload) return;
        try {
          this.deliver(JSON.parse(message.payload) as SystemEvent);
        } catch {
          // A malformed payload is dropped; it never came from this code.
        }
      });
      client.on("error", () => this.reconnect(connected));
      client.on("end", () => this.reconnect(connected));
      await client.query(`listen ${CHANNEL}`);
      this.listenClient = client;
    } catch {
      // Never keep a half-set-up connection: it would leak from the pool.
      if (client && this.listenClient !== client) {
        try {
          client.release(true);
        } catch {
          // already released
        }
      }
      setTimeout(() => void this.start(), 5_000).unref();
    }
  }

  private reconnect(client: PoolClient): void {
    if (this.listenClient !== client || this.closed) return;
    this.listenClient = null;
    try {
      client.release(true);
    } catch {
      // already released
    }
    setTimeout(() => void this.start(), 1_000).unref();
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const p of this.pending.values()) clearTimeout(p.timer);
    this.pending.clear();
    if (this.listenClient) {
      const client = this.listenClient;
      this.listenClient = null;
      try {
        await client.query(`unlisten ${CHANNEL}`);
      } catch {
        // ignore
      }
      client.release();
    }
  }

  /** Subscribes to one business's events; returns the unsubscribe function. */
  subscribe(tenantId: string, listener: Listener): () => void {
    let set = this.listeners.get(tenantId);
    if (!set) {
      set = new Set();
      this.listeners.set(tenantId, set);
    }
    set.add(listener);
    return () => {
      set!.delete(listener);
      if (set!.size === 0) this.listeners.delete(tenantId);
    };
  }

  /** Hears the events of every business; for background work that would otherwise only look now and then. */
  watch(listener: Listener): () => void {
    this.watchers.add(listener);
    return () => void this.watchers.delete(listener);
  }

  /** Number of open console streams in this process (for health/metrics). */
  connectionCount(): number {
    let n = 0;
    for (const set of this.listeners.values()) n += set.size;
    return n;
  }

  /** Records that data changed; merged with other changes for a moment. */
  changed(tenantId: string, resource: string, actorId: string | null): void {
    const existing = this.pending.get(tenantId);
    if (existing) {
      existing.resources.add(resource);
      if (actorId) existing.actorId = actorId;
      return;
    }
    const timer = setTimeout(() => {
      const entry = this.pending.get(tenantId);
      this.pending.delete(tenantId);
      if (!entry) return;
      void this.publish({
        type: "changed",
        tenantId,
        resources: [...entry.resources],
        actorId: entry.actorId,
        at: new Date().toISOString(),
      });
    }, COALESCE_MS);
    timer.unref();
    this.pending.set(tenantId, { resources: new Set([resource]), actorId, timer });
  }

  /** Sends an event to every process; falls back to local delivery. */
  async publish(event: SystemEvent): Promise<void> {
    if (this.publishPool && this.listenClient) {
      try {
        await this.publishPool.query("select pg_notify($1, $2)", [CHANNEL, JSON.stringify(event)]);
        return;
      } catch {
        // fall through to local delivery
      }
    }
    this.deliver(event);
  }

  private deliver(event: SystemEvent): void {
    for (const listener of [...this.watchers, ...(this.listeners.get(event.tenantId) ?? [])]) {
      try {
        listener(event);
      } catch {
        // one broken stream must not stop the others
      }
    }
  }
}
