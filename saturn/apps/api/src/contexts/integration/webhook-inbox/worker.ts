import { randomUUID } from "node:crypto";

import { runApart, runWithTrace } from "../../../infrastructure/supabase/request-context";
import type { InboxService } from "./service";
import { type InboxEvent, type InboxHandler, type InboxProvider, InboxRetryLater } from "./types";

interface Log {
  info(obj: object, msg: string): void;
  warn(obj: object, msg: string): void;
}

export interface InboxWorkerOptions {
  /** How often the queue is checked when nothing woke the worker. */
  pollMs?: number;
  /** Deliveries claimed per round. */
  batch?: number;
  log?: Log;
  /** Only these providers' deliveries; another worker takes the rest. */
  only?: readonly InboxProvider[];
}

/** `provider:topic` → handler. A delivery with no handler is marked processed. */
export type InboxHandlers = Partial<Record<`${InboxProvider}:${string}`, InboxHandler>>;

/**
 * Processes stored webhook deliveries in the background (in the API process,
 * like the other timers). `kick()` after a webhook is stored makes it run at
 * once; the poll is the safety net (restarts, other servers, retries).
 * Several servers can run it at once: claims use `for update skip locked`.
 */
export class InboxWorker {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private again = false;
  private stopped = false;
  private rounds = 0;

  constructor(
    private readonly inbox: InboxService,
    private readonly handlers: InboxHandlers,
    private readonly options: InboxWorkerOptions = {},
  ) {}

  setLogger(log: Log): void {
    this.options.log = log;
  }

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => this.kick(), this.options.pollMs ?? 5_000);
    this.timer.unref();
    void this.inbox.reclaimStale().catch(() => 0);
    this.kick();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Runs a round now (or right after the one in progress). */
  kick(): void {
    if (this.stopped) return;
    if (this.running) {
      this.again = true;
      return;
    }
    void this.drain();
  }

  /** Processes everything due now. Exposed for tests. */
  async drain(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let processed = 0;
    try {
      do {
        this.again = false;
        for (;;) {
          const events = await this.inbox.claim(this.options.batch ?? 20, this.options.only);
          if (events.length === 0) break;
          for (const event of events) {
            await this.process(event);
            processed += 1;
          }
        }
      } while (this.again && !this.stopped);
      // Housekeeping now and then (about every 10 minutes at the default poll).
      this.rounds += 1;
      if (this.rounds % 120 === 0) {
        await this.inbox.reclaimStale();
        await this.inbox.prune();
      }
    } catch (error) {
      this.options.log?.warn({ err: error }, "webhook inbox round failed");
    } finally {
      this.running = false;
    }
    return processed;
  }

  private async process(event: InboxEvent): Promise<void> {
    const handler = this.handlers[`${event.provider}:${event.topic}`];
    try {
      // Each delivery begins its own story, whoever woke the worker.
      if (handler) await runApart(() => runWithTrace({ correlationId: randomUUID() }, () => handler(event)));
      await this.inbox.complete(event);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const status = await this.inbox.fail(event, message, error instanceof InboxRetryLater ? error.delayMs : undefined);
      const context = {
        inboxId: event.id,
        tenantId: event.organizationId,
        provider: event.provider,
        topic: event.topic,
        attempts: event.attempts,
        status,
        error: message,
      };
      if (status === "dead") this.options.log?.warn(context, "webhook delivery gave up after its last try");
      else if (!(error instanceof InboxRetryLater)) this.options.log?.info(context, "webhook delivery failed; will retry");
    }
  }
}
