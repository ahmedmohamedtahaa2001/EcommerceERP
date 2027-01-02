import { asksToStop } from "@saturn/domain";

import type { AuditWriter } from "../../platform/audit/types";
import type { ConfirmationService } from "../../sales/confirmations/service";
import type { MarketingGate } from "../connections/marketing-gate";
import type { MessageLog } from "../connections/message-log";
import type { ConnectionService } from "../connections/service";
import type { ThreadPort } from "../connections/threads";
import type { WhatsAppGateway } from "./gateway";
import type { InboundText } from "./meta/webhook";
import type { MessageOutbox } from "./outbox";
import type { TypedChoices } from "./typed-choices";
import type { ProviderNews, WhatsAppProviderId } from "./types";

export interface InboundDeps {
  audit: AuditWriter;
  connections: Pick<ConnectionService, "reportFailure">;
  messageLog?: MessageLog;
  confirmations?: ConfirmationService;
  marketing?: Pick<MarketingGate, "optOut">;
  /** Asked first: not null when the message belongs to an automation, so nobody else reads it as something else. */
  automationReply?: (tenantId: string, message: InboundText) => Promise<{ orderId: string | null } | null>;
  /** Keeps the customers' conversations. */
  threads?: ThreadPort;
  outbox?: Pick<MessageOutbox, "settle">;
  choices?: Pick<TypedChoices, "read">;
  /** The provider said that the connection itself changed. Not waited for. */
  lookAgain?: (tenantId: string, provider: WhatsAppProviderId) => void;
  log?: { warn(o: object, m: string): void };
}

/** Reads a webhook that was stored first (`integration_inbox`), with the time it came. Thrown: brought again by the worker. */
export const storedWebhook = (deps: { connections: Pick<ConnectionService, "forWebhook">; gateway: Pick<WhatsAppGateway, "adapter">; inbound: Pick<WhatsAppInbound, "process"> }) =>
  async (event: { organizationId: string; payload: unknown; receivedAt: string }): Promise<void> => {
    const { connectionId, body } = event.payload as { connectionId: string; body: unknown };
    const conn = await deps.connections.forWebhook(connectionId);
    const adapter = conn && conn.organizationId === event.organizationId ? deps.gateway.adapter(conn.provider) : null;
    // Removed or switched off meanwhile: it is nobody's any more.
    if (!conn || !adapter) return;
    const { again } = await deps.inbound.process({ tenantId: event.organizationId, connectionId, provider: adapter.id, numbered: !adapter.capabilities.choices }, adapter.read(body, conn, new Date(event.receivedAt)));
    if (again) throw new Error("Not everything could be read yet.");
  };

/**
 * What a provider told us, given to whoever it concerns: the same for every
 * provider, and the same whether it came by webhook or was fetched later.
 * Reading the same news twice changes nothing.
 */
export class WhatsAppInbound {
  constructor(private readonly deps: InboundDeps) {}

  /** `again`: something could not be read now; the same news must be brought once more. */
  async process(at: { tenantId: string; connectionId: string; provider: WhatsAppProviderId; /** This provider has no buttons: its choices went out as numbered lines. */ numbered: boolean }, news: ProviderNews): Promise<{ processed: number; again: boolean }> {
    const { messageLog, marketing, confirmations, threads } = this.deps;
    const { tenantId, connectionId } = at;
    const warn = (error: unknown, what: string) => this.deps.log?.warn({ err: error, connectionId }, what);
    const audit = (action: string, objectType: string, objectId: string | null, after: unknown) =>
      this.deps.audit.record({ tenantId, actorType: "system", actorId: null, action, objectType, objectId, after });
    let processed = 0;
    let again = false;

    if (news.foreign > 0) warn(null, `${news.foreign} webhook part(s) about another number were left out`);
    if (news.accountProblem) await this.deps.connections.reportFailure(tenantId, connectionId, news.accountProblem);
    if (news.lookAgain) this.deps.lookAgain?.(tenantId, at.provider);

    // What became of messages we sent. Kept as the provider's word, in its own table.
    await messageLog?.report(tenantId, news.reports, at.provider);
    await this.deps.outbox?.settle(tenantId, news.reports, at.provider);
    // The customer's words are kept before anybody acts on them. A thread that
    // can't be written stops no answer to an order; the message is brought again.
    const thread = async (what: (x: ThreadPort) => Promise<void>): Promise<void> => {
      if (!threads) return;
      try {
        await what(threads);
      } catch (error) {
        warn(error, "conversation not written");
        again = true;
      }
    };
    if (news.reports.length > 0) await thread((x) => x.reported(tenantId, news.reports.map((r) => r.messageId)));
    // They stopped offers in WhatsApp itself: SATURN must not go on trying.
    for (const stop of news.stops) {
      if (await marketing?.optOut(tenantId, stop.phone, "whatsapp_settings", stop.ref)) await audit("customer.opted_out", "connection", connectionId, { channel: "whatsapp", purpose: "marketing", by: "whatsapp" });
    }
    for (const message of news.messages) await thread((x) => x.received(tenantId, message));
    for (const answer of news.answers) {
      let typed: InboundText = { ...answer, writtenAt: news.messages.find((m) => m.messageId === answer.messageId)?.at ?? new Date() };
      const turn = await messageLog?.take(tenantId, typed.messageId);
      const readBy = (by: Parameters<ThreadPort["readBy"]>[2]) => thread((x) => x.readBy(tenantId, typed.messageId, by));
      if (turn === "read before") {
        await thread(async (x) => x.readBefore(tenantId, typed.messageId, await messageLog?.readerOf(tenantId, typed.messageId) ?? null));
        continue;
      }
      // Still in other hands, which may break down: it must come again.
      if (turn === "being read") { again = true; continue; }
      const broken = async (error: unknown, what: string) => {
        warn(error, what);
        if (await messageLog?.unread(tenantId, typed.messageId)) again = true;
        else {
          await readBy("nobody");
          await audit("connection.message_unread", "connection", connectionId, { messageId: typed.messageId });
        }
      };
      // "Stop writing to me" is no answer to a question about an order: nobody else reads it.
      let stop = false;
      let message = typed;
      try {
        if (threads && !typed.choiceId) message = typed = { ...typed, personWroteAt: await threads.personWroteAt(tenantId, typed.from, typed.writtenAt!) };
        stop = marketing !== undefined && !typed.choiceId && asksToStop(typed.text);
        // A number typed in answer to numbered lines is a tap on that button.
        if (!stop && at.numbered && this.deps.choices) {
          const read = await this.deps.choices.read(tenantId, typed);
          if (read === null) {
            // Every order that waits for an answer gets these words and goes to a person: else it would be asked again.
            await confirmations?.leaveWithAll(tenantId, typed.from, typed.text, typed.messageId);
            await messageLog?.taken(tenantId, typed.messageId, "nobody");
            await readBy("nobody");
            continue;
          }
          message = read;
        }
      } catch (error) {
        await broken(error, "whatsapp reply not read");
        continue;
      }
      if (marketing && stop) {
        try {
          const first = await marketing.optOut(tenantId, message.from, "whatsapp_reply", message.messageId);
          await confirmations?.leaveWithAll(tenantId, message.from, message.text, message.messageId);
          await messageLog?.taken(tenantId, message.messageId, "opt_out");
          await readBy("opt_out");
          processed++;
          if (first) await audit("customer.opted_out", "connection", connectionId, { channel: "whatsapp", purpose: "marketing" });
        } catch (error) {
          await broken(error, "whatsapp opt-out not saved");
        }
        continue;
      }
      let forFlow: { orderId: string | null } | null | undefined;
      try {
        forFlow = await this.deps.automationReply?.(tenantId, message);
      } catch (error) {
        // Never read as an answer to the usual question instead: it may be about something else.
        await broken(error, "whatsapp reply not given to the automation");
        continue;
      }
      if (forFlow) {
        processed++;
        await messageLog?.taken(tenantId, message.messageId, "flow");
        await readBy("flow");
        if (forFlow.orderId) await audit("flow.customer_replied", "order", forFlow.orderId, { channel: "whatsapp", button: message.choiceId !== undefined });
        continue;
      }
      let result: Awaited<ReturnType<ConfirmationService["replyFromPhone"]>> | undefined;
      try {
        result = await confirmations?.replyFromPhone(tenantId, message.from, message.text, message);
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode;
        if (status === undefined || status >= 500) { await broken(error, "whatsapp reply not applied"); continue; }
        // Refused for a reason that will not change.
        warn(error, "whatsapp reply not applied");
      }
      const reader = result?.understood ? "confirmation" as const : "nobody" as const;
      await messageLog?.taken(tenantId, message.messageId, reader);
      await readBy(reader);
      if (result) {
        processed++;
        await audit("confirmation.customer_replied", "cod_task", result.taskId, { channel: "whatsapp", understood: result.understood, outcome: result.outcome });
      }
    }
    for (const message of news.withoutNumber) {
      const turn = await messageLog?.take(tenantId, message.messageId);
      if (turn === "read before") continue;
      if (turn === "being read") { again = true; continue; }
      // On the record without the words: a person can open WhatsApp and read them.
      await audit("connection.message_without_number", "connection", connectionId, { messageId: message.messageId, askedToStop: message.text !== null && asksToStop(message.text) });
      await messageLog?.taken(tenantId, message.messageId);
    }
    return { processed, again };
  }
}
