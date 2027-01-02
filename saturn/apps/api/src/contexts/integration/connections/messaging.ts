import { choicesOf, compose, international } from "../whatsapp/compose";
import { failureOf, MessagingError, noAnswer, type SendFailure } from "../whatsapp/errors";
import { type ActiveWhatsApp, WhatsAppGateway } from "../whatsapp/gateway";
import type { TypedChoices } from "../whatsapp/typed-choices";
import type { Capabilities, MediaKind, WhatsAppProviderId } from "../whatsapp/types";
import type { MarketingGate } from "./marketing-gate";
import type { MessageLog } from "./message-log";
import { defaultProviderFetch, type ProviderFetch } from "./providers";
import type { ConnectionService, Credentials } from "./service";
import { smtpTransport } from "./service";
import type { ThreadPort } from "./threads";
import { redactSecrets } from "./vault";

// The senders' own words for what went wrong, and what Meta's webhooks say: kept together here for everyone who sends.
export { failureOf, MessagingError, type SendFailure } from "../whatsapp/errors";
export { inboundWhatsAppTexts, inboundWithoutNumber, type InboundText, verifyMetaSignature } from "../whatsapp/meta/webhook";

/**
 * Sends messages through the business's own connected accounts:
 * WhatsApp first (through whichever provider the business uses, see
 * `integration/whatsapp`), Twilio SMS as fallback, and — when nothing is
 * connected — a simulated send that is recorded but reaches no one (the
 * screen says so, instead of pretending).
 */

export type Channel = "whatsapp" | "sms" | "simulated";

/** `providerMessageId` set means the provider took the message, not that it arrived. */
export interface SendResult {
  channel: Channel;
  providerMessageId: string | null;
}

/**
 * Why it is written. "marketing" (an offer, a cart reminder) needs a number
 * that did not ask us to stop, and counts toward the limit per customer.
 */
export type MessagePurpose = "transactional" | "marketing" | "reply" | "team";

export interface OutboundMessage {
  to: string;
  body: string;
  purpose: MessagePurpose;
  /** Used for WhatsApp when the connection has an approved template configured. */
  templateParams?: string[];
  /**
   * Which template setting of the WhatsApp connection to use with
   * `templateParams` (default "confirmation_template"); e.g.
   * "cart_recovery_template" for abandoned-cart reminders.
   */
  templateConfigKey?: string;
  /** An approved template by name, instead of one of the connection's settings. */
  templateName?: string;
  /** WhatsApp quick-reply buttons (max 3, titles up to 20 characters); SMS shows the text only. */
  buttons?: { id: string; title: string }[];
  /** A WhatsApp list (max 10 rows, titles up to 24 characters), for more than three choices. */
  list?: { open: string; rows: { id: string; title: string }[] };
  /** A picture above the text (WhatsApp only; a public https address). */
  imageUrl?: string;
  /** Use this channel or none; absent: WhatsApp, and SMS when WhatsApp does not take it. */
  only?: "whatsapp" | "sms";
  /** Another file, with the text under it (WhatsApp only; a public https address). */
  media?: { kind: MediaKind; url: string; filename?: string };
  /** The provider's number of the customer's message this one answers. */
  replyTo?: string;
  /** Whoever sends it keeps it in the customer's thread already. */
  inThread?: true;
  /** Names this message for good (a UUID). Only whoever keeps it on record should give one. */
  key?: string;
  /** Only from this very sender (`whatsapp().sender`): an unclear send may be repeated nowhere else. */
  from?: string;
  /** The caller will try an unclear send again with the same key, and tells the thread itself how it ended. */
  willRepeat?: true;
}

/**
 * How an email failed. Only a server that said no, or one that was never
 * reached, is a clear failure; an answer lost on the way is not.
 */
export function emailFailure(error: unknown): SendFailure {
  const e = error as { responseCode?: number; code?: string; originalCode?: string; syscall?: string; timeoutType?: string };
  if (typeof e.responseCode === "number") return e.code === "EAUTH" ? "account" : e.responseCode >= 500 ? "refused" : "temporary";
  if (e.code === "EAUTH") return "account";
  if (e.code === "EENVELOPE") return "refused";
  // The mail library names a broken connection alike before and after the message was handed over: only what can't come later is clear.
  const neverReached = ["EDNS", "ETLS", "ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED"].some((c) => c === e.code || c === e.originalCode)
    || e.syscall === "connect" || e.syscall === "getaddrinfo" || ["CONNECT_TIMEOUT", "GREETING_TIMEOUT", "UPGRADE_TIMEOUT"].includes(e.timeoutType ?? "");
  return neverReached ? "temporary" : "uncertain";
}

/** Minutes to wait before the 2nd, 3rd, 4th and 5th try. */
const RETRY_MINUTES = [1, 5, 15, 60] as const;
export const MAX_TRIES = RETRY_MINUTES.length + 1;
/** Null: that was the last try. */
export const retryAfterMinutes = (tries: number): number | null => RETRY_MINUTES[tries - 1] ?? null;

/** A failure of the SMS account, not of WhatsApp. */
export const fromSms = (error: unknown): boolean => error instanceof MessagingError && error.message.startsWith("SMS");
/** Wait this long before trying an account again. */
export const ACCOUNT_WAIT_MINUTES = 60;
/** "+20 101-234-5678" → "201012345678" (to compare numbers). */
export const digitsOnly = (phone: string) => phone.replace(/\D/g, "");

export class OrgMessenger {
  /** Simulated sends, for development and tests. */
  readonly simulated: { tenantId: string; to: string; body: string }[] = [];

  constructor(
    private readonly connections: ConnectionService,
    private readonly fetch: ProviderFetch = defaultProviderFetch,
    private readonly log?: Pick<MessageLog, "accepted">,
    private readonly gate?: Pick<MarketingGate, "take" | "giveBack">,
    private readonly threads?: Pick<ThreadPort, "sent">,
    more: { gateway?: WhatsAppGateway; choices?: Pick<TypedChoices, "ask" | "asked" | "notAsked">; sleep?: (ms: number) => Promise<void> } = {},
  ) {
    this.gateway = more.gateway ?? new WhatsAppGateway({ connections, fetch });
    this.choices = more.choices;
    this.sleep = more.sleep ?? ((ms) => new Promise<void>((done) => setTimeout(done, ms)));
  }

  private readonly sleep: (ms: number) => Promise<void>;
  private readonly nextTurn = new Map<string, number>();
  /** An ordinary WhatsApp number that writes too fast is blocked: whoever sends through it, one after another. Per server. */
  private async turn(connectionId: string, gapMs: number): Promise<void> {
    if (gapMs <= 0) return;
    const now = Date.now();
    const at = Math.max(now, this.nextTurn.get(connectionId) ?? 0);
    this.nextTurn.set(connectionId, at + gapMs);
    if (at > now) await this.sleep(at - now);
  }

  private readonly gateway: WhatsAppGateway;
  private readonly choices: Pick<TypedChoices, "ask" | "asked" | "notAsked"> | undefined;

  /** A provider call whose failure says whether trying again is safe. */
  private async call(
    who: string, url: string, init: RequestInit, creds: Credentials,
    read: (body: Record<string, unknown>) => string | undefined,
  ): Promise<Record<string, unknown>> {
    let res: Response;
    try {
      res = await this.fetch(url, init);
    } catch (error) {
      const none = noAnswer(error);
      throw new MessagingError(redactSecrets(`${who} did not answer: ${none.text}`, creds.secrets), none.failure, none.code);
    }
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (res.ok && body !== null) return body;
    if (res.ok) throw new MessagingError(`${who} gave an answer that can't be read.`, "uncertain");
    const text = body === null ? undefined : read(body);
    const failure: SendFailure =
      res.status === 429 ? "temporary" : res.status === 401 || res.status === 403 ? "account" : res.status < 500 ? "refused"
        // Its own error text means it did not take the message; a bare 502 or 504 says nothing.
        : text !== undefined ? "temporary" : "uncertain";
    throw new MessagingError(redactSecrets(`${who} refused the message: ${text ?? res.status}`, creds.secrets), failure, String(res.status));
  }

  /** The message is out: a log that can't be written must not make it look failed. */
  private async taken(tenantId: string, channel: "whatsapp" | "sms", id: unknown, provider: WhatsAppProviderId | "twilio_sms"): Promise<SendResult> {
    if (typeof id !== "string" || id === "") throw new MessagingError("The provider answered without a message number.", "uncertain");
    await this.log?.accepted(tenantId, channel, id, provider).catch(() => undefined);
    return { channel, providerMessageId: id };
  }

  /**
   * An offer that may not go out ends as "refused" with the code "opted_out"
   * or "marketing_limit": no provider was asked, and no account is at fault.
   */
  async send(tenantId: string, message: OutboundMessage): Promise<SendResult> {
    const told = (channel: "whatsapp" | "sms", messageId: string | null) => this.tellThread(tenantId, message, channel, messageId);
    try {
      const sent = await this.allowed(tenantId, message);
      if (sent.channel !== "simulated") await told(sent.channel, sent.providerMessageId);
      return sent;
    } catch (error) {
      // Perhaps the customer has it: whoever reads the thread must know.
      // An SMS has no name at its provider, so it is never repeated.
      if (failureOf(error) === "uncertain" && (!message.willRepeat || fromSms(error))) await told(fromSms(error) ? "sms" : "whatsapp", null);
      throw error;
    }
  }

  /** An unclear send that will not be tried again: whoever reads the thread must know. */
  perhapsSent(tenantId: string, message: OutboundMessage): Promise<void> {
    return this.tellThread(tenantId, message, "whatsapp", null);
  }

  /** The customer's thread shows what SATURN wrote. It is out either way: a thread that can't be written must not make it look failed. */
  private async tellThread(tenantId: string, m: OutboundMessage, channel: "whatsapp" | "sms", messageId: string | null): Promise<void> {
    if (!this.threads || m.inThread || m.purpose === "team") return;
    const choices = channel === "whatsapp" ? (m.buttons ?? m.list?.rows ?? []).map((b) => `[${b.title}]`).join(" ") : "";
    await this.threads.sent(tenantId, {
      to: m.to, channel, body: choices ? `${m.body}\n${choices}` : m.body, messageId, template: channel === "whatsapp" && m.templateParams !== undefined,
    }).catch(() => undefined);
  }

  private async allowed(tenantId: string, message: OutboundMessage): Promise<SendResult> {
    if (message.purpose !== "marketing") return this.deliver(tenantId, message);
    // Without the gate nobody can say whether they may be written to.
    const place = this.gate ? await this.gate.take(tenantId, message.to, message.templateConfigKey ?? message.templateName ?? "message") : { refused: "opted_out" as const };
    if ("refused" in place) {
      throw new MessagingError(
        place.refused === "opted_out" ? "This customer asked for no more offers." : "This customer had enough offers lately.", "refused", place.refused);
    }
    try {
      const sent = await this.deliver(tenantId, message);
      if (sent.channel === "simulated") await this.gate!.giveBack(place.id);
      return sent;
    } catch (error) {
      if (failureOf(error) !== "uncertain") await this.gate!.giveBack(place.id).catch(() => undefined);
      throw error;
    }
  }

  private async deliver(tenantId: string, message: OutboundMessage): Promise<SendResult> {
    const whatsapp = message.only === "sms" ? null : await this.gateway.active(tenantId);
    if (message.from && whatsapp?.sender !== message.from) throw new MessagingError("The WhatsApp connection was changed meanwhile.", "account", "sender-changed");
    if (whatsapp) {
      try {
        // The last look found a gateway nobody can send through: unclear failures one by one would hand every order to a person. A person's own message is tried.
        if (whatsapp.adapter.capabilities.session && !message.inThread && (await this.connections.cannotSend(tenantId, whatsapp.account.connectionId))) {
          throw new MessagingError("WhatsApp is not connected right now (see Connections).", "account", "gateway-down");
        }
        return await this.sendWhatsApp(tenantId, whatsapp, message);
      } catch (error) {
        await this.blame(tenantId, whatsapp.account, error);
        // Perhaps it did arrive on WhatsApp: an SMS too would be the same message twice.
        if (failureOf(error) === "uncertain" || message.only === "whatsapp") throw error;
        const sms = await this.connections.credentialsFor(tenantId, "twilio_sms");
        if (!sms) throw error;
      }
    }
    const sms = message.only === "whatsapp" ? null : await this.connections.credentialsFor(tenantId, "twilio_sms");
    if (sms) {
      try {
        return await this.sendSms(tenantId, sms, message);
      } catch (error) {
        await this.blame(tenantId, sms, error);
        throw error;
      }
    }
    this.simulated.push({ tenantId, to: message.to, body: message.body });
    return { channel: "simulated", providerMessageId: null };
  }

  /** One customer's wrong number says nothing about the connection; only a problem of the account does. */
  private async blame(tenantId: string, account: Credentials, error: unknown): Promise<void> {
    if (failureOf(error) === "account" && !(error instanceof MessagingError && error.providerCode === "gateway-down")) await this.connections.reportFailure(tenantId, account.connectionId, redactSecrets((error as Error).message, account.secrets));
  }

  /** Whether a real WhatsApp or SMS account is connected (otherwise sends are simulated). */
  async canReach(tenantId: string): Promise<boolean> {
    return (await this.hasWhatsApp(tenantId)) || (await this.connections.credentialsFor(tenantId, "twilio_sms")) !== null;
  }

  async hasWhatsApp(tenantId: string): Promise<boolean> {
    return (await this.gateway.active(tenantId)) !== null;
  }

  async hasSms(tenantId: string): Promise<boolean> {
    return (await this.connections.credentialsFor(tenantId, "twilio_sms")) !== null;
  }

  /** Who carries WhatsApp messages now and what it can do; null: nobody. Modules ask what it can do, never who it is. */
  async whatsapp(tenantId: string): Promise<{ provider: WhatsAppProviderId; sender: string; can: Capabilities } | null> {
    const now = await this.gateway.active(tenantId);
    return now && { provider: now.adapter.id, sender: now.sender, can: now.adapter.capabilities };
  }

  /** Whether this use ("cart_recovery_template") has what it needs: an approved template's name, or a provider that knows no templates. */
  async hasTemplate(tenantId: string, key: string): Promise<boolean> {
    const now = await this.gateway.active(tenantId);
    return now !== null && (!now.adapter.capabilities.templates || !!now.account.config[key]?.trim());
  }

  async canAlertTeam(tenantId: string): Promise<boolean> {
    return (await this.connections.credentialsFor(tenantId, "telegram")) !== null;
  }

  /** A message to the business's Telegram chat; false when Telegram isn't connected. */
  async sendTelegram(tenantId: string, text: string): Promise<boolean> {
    const tg = await this.connections.credentialsFor(tenantId, "telegram");
    if (!tg) return false;
    try {
      await this.call(
        "Telegram",
        `https://api.telegram.org/bot${encodeURIComponent(tg.secrets.bot_token ?? "")}/sendMessage`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ chat_id: tg.config.chat_id, text: text.slice(0, 4000), disable_web_page_preview: true }),
        },
        tg,
        (b) => b.description as string | undefined,
      );
      return true;
    } catch (error) {
      await this.connections.reportFailure(tenantId, tg.connectionId, (error as Error).message);
      throw error;
    }
  }

  /** Email through the business's own SMTP account; false when none is connected. */
  async sendEmail(
    tenantId: string,
    input: { to: string; subject: string; body: string },
  ): Promise<boolean> {
    const smtp = await this.connections.credentialsFor(tenantId, "smtp");
    if (!smtp) return false;
    const transport = smtpTransport(smtp);
    try {
      await transport.sendMail({
        from: smtp.config.from_name
          ? { name: smtp.config.from_name, address: smtp.config.from_email ?? "" }
          : smtp.config.from_email,
        to: input.to,
        subject: input.subject,
        text: input.body,
      });
      return true;
    } catch (error) {
      const message = redactSecrets((error as Error).message, smtp.secrets);
      await this.connections.reportFailure(tenantId, smtp.connectionId, message);
      throw new MessagingError(`Email couldn't be sent: ${message}`, emailFailure(error));
    } finally {
      transport.close();
    }
  }

  private async sendWhatsApp(tenantId: string, { adapter, account }: ActiveWhatsApp, message: OutboundMessage): Promise<SendResult> {
    const content = compose(message, account.config, adapter.capabilities);
    const to = international(message.to);
    const choices = choicesOf(message);
    await this.turn(account.connectionId, adapter.capabilities.gapMs);
    // Written as numbered lines: what the numbers stand for is kept, so the answer comes back as a tap.
    const asked = content.kind === "text" && choices.length > 0 ? await this.choices?.ask(tenantId, to, choices) : undefined;
    try {
      const { messageId } = await adapter.send(account, {
        to, content, ...(message.replyTo ? { replyTo: message.replyTo } : {}), ...(message.key ? { key: message.key } : {}),
      });
      if (asked) await this.choices?.asked(asked, messageId).catch(() => undefined);
      return await this.taken(tenantId, "whatsapp", messageId, adapter.id);
    } catch (error) {
      if (asked && failureOf(error) !== "uncertain") await this.choices?.notAsked(asked).catch(() => undefined);
      throw error;
    }
  }

  private async sendSms(tenantId: string, creds: Credentials, message: OutboundMessage): Promise<SendResult> {
    const sid = creds.config.account_sid ?? "";
    const auth = Buffer.from(`${sid}:${creds.secrets.auth_token}`).toString("base64");
    const body = await this.call("SMS", `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
      method: "POST",
      headers: { authorization: `Basic ${auth}`, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ To: message.to, From: creds.config.from_number ?? "", Body: message.body }).toString(),
    }, creds, (b) => b.message as string | undefined);
    return this.taken(tenantId, "sms", body.sid, "twilio_sms");
  }
}
