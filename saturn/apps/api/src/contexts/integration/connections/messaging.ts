import { createHmac, timingSafeEqual } from "node:crypto";

import { defaultProviderFetch, type ProviderFetch } from "./providers";
import type { MarketingGate } from "./marketing-gate";
import { graphUrl } from "./meta-api";
import type { MessageLog } from "./message-log";
import type { ConnectionService, Credentials } from "./service";
import { smtpTransport } from "./service";
import type { ThreadPort } from "./threads";
import { redactSecrets } from "./vault";

/**
 * Sends messages through the business's own connected accounts:
 * WhatsApp Cloud API first, Twilio SMS as fallback, and — when nothing is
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
  /** Whoever sends it keeps it in the customer's thread already. */
  inThread?: true;
}

/**
 * What a failed send means for trying again:
 *  - `temporary`: the provider clearly did not take it, and may take it later;
 *  - `refused`: it said no to this message, and will say no again;
 *  - `account`: it takes nothing from this account or template until someone
 *    fixes it (expired access, paused template). Nothing was sent, and it is
 *    not this customer's fault, so messages wait instead of being given up;
 *  - `uncertain`: no clear answer. It may have been sent, so it must not be
 *    sent again by itself.
 */
export type SendFailure = "temporary" | "refused" | "account" | "uncertain";

export class MessagingError extends Error {
  readonly statusCode = 502;
  readonly code = "provider-failed";
  constructor(message: string, readonly failure: SendFailure = "refused", readonly providerCode: string | null = null) {
    super(message);
  }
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

export const failureOf = (error: unknown): SendFailure => (error instanceof MessagingError ? error.failure : "uncertain");

/** Meta's codes for limits and outages that pass. 131048 (too many people blocked us) is not one: sending more makes it worse. */
const META_TEMPORARY = new Set([4, 80007, 130429, 131000, 131016, 131056, 131057]);
/** Access, account and template problems: the same for every customer. */
const META_ACCOUNT = new Set([0, 3, 10, 190, 368, 131005, 131031, 131042, 131045, 131048, 132001, 132007, 132015, 132016, 133010]);
/** Wait this long before trying an account again. */
export const ACCOUNT_WAIT_MINUTES = 60;
/** The connection was never made, so nothing was sent. */
const NOT_CONNECTED = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"]);

/** "+20 101-234-5678" → "201012345678" (Meta and Twilio formats). */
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
  ) {}

  /** A provider call whose failure says whether trying again is safe. */
  private async call(
    who: string, url: string, init: RequestInit, creds: Credentials,
    read: (body: Record<string, unknown>) => { code?: number | undefined; text?: string | undefined },
  ): Promise<Record<string, unknown>> {
    let res: Response;
    try {
      res = await this.fetch(url, init);
    } catch (error) {
      const e = error as Error & { code?: string; cause?: { code?: string } };
      const code = e.cause?.code ?? e.code ?? null;
      const never = code !== null && NOT_CONNECTED.has(code);
      throw new MessagingError(redactSecrets(`${who} did not answer: ${e.message}`, creds.secrets), never ? "temporary" : "uncertain", code);
    }
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (res.ok && body !== null) return body;
    if (res.ok) throw new MessagingError(`${who} gave an answer that can't be read.`, "uncertain");
    const error = body === null ? {} : read(body);
    const failure: SendFailure =
      res.status === 429 || (error.code !== undefined && META_TEMPORARY.has(error.code)) ? "temporary"
        : res.status === 401 || res.status === 403 || (error.code !== undefined && META_ACCOUNT.has(error.code)) ? "account"
        : res.status < 500 ? "refused"
          // Its own error text means it did not take the message; a bare 502 or 504 says nothing.
          : error.text !== undefined ? "temporary" : "uncertain";
    throw new MessagingError(redactSecrets(`${who} refused the message: ${error.text ?? res.status}`, creds.secrets), failure, error.code === undefined ? String(res.status) : String(error.code));
  }

  /** The message is out: a log that can't be written must not make it look failed. */
  private async taken(tenantId: string, channel: "whatsapp" | "sms", id: unknown): Promise<SendResult> {
    if (typeof id !== "string" || id === "") throw new MessagingError("The provider answered without a message number.", "uncertain");
    await this.log?.accepted(tenantId, channel, id).catch(() => undefined);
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
      if (failureOf(error) === "uncertain") await told(error instanceof MessagingError && error.message.startsWith("SMS") ? "sms" : "whatsapp", null);
      throw error;
    }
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
    const whatsapp = message.only === "sms" ? null : await this.connections.credentialsFor(tenantId, "whatsapp_cloud");
    if (whatsapp) {
      try {
        return await this.sendWhatsApp(tenantId, whatsapp, message);
      } catch (error) {
        await this.connections.reportFailure(tenantId, whatsapp.connectionId, redactSecrets((error as Error).message, whatsapp.secrets));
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
        await this.connections.reportFailure(tenantId, sms.connectionId, redactSecrets((error as Error).message, sms.secrets));
        throw error;
      }
    }
    this.simulated.push({ tenantId, to: message.to, body: message.body });
    return { channel: "simulated", providerMessageId: null };
  }

  /** Whether a real WhatsApp or SMS account is connected (otherwise sends are simulated). */
  async canReach(tenantId: string): Promise<boolean> {
    return (
      (await this.connections.credentialsFor(tenantId, "whatsapp_cloud")) !== null ||
      (await this.connections.credentialsFor(tenantId, "twilio_sms")) !== null
    );
  }

  async hasWhatsApp(tenantId: string): Promise<boolean> {
    return (await this.connections.credentialsFor(tenantId, "whatsapp_cloud")) !== null;
  }

  /** Whether an approved template's name is entered for this use ("cart_recovery_template"). */
  async hasTemplate(tenantId: string, key: string): Promise<boolean> {
    return !!(await this.connections.credentialsFor(tenantId, "whatsapp_cloud"))?.config[key]?.trim();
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
        (b) => ({ text: b.description as string | undefined }),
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

  private async sendWhatsApp(tenantId: string, creds: Credentials, message: OutboundMessage): Promise<SendResult> {
    const template = message.templateName ?? creds.config[message.templateConfigKey ?? "confirmation_template"];
    const payload =
      template && message.templateParams
        ? {
            messaging_product: "whatsapp",
            to: digitsOnly(message.to),
            type: "template",
            template: {
              name: template,
              language: { code: creds.config.template_language || "ar" },
              components: [
                {
                  type: "body",
                  parameters: message.templateParams.map((text) => ({ type: "text", text })),
                },
              ],
            },
          }
        : message.list
          ? {
              messaging_product: "whatsapp",
              to: digitsOnly(message.to),
              type: "interactive",
              interactive: {
                type: "list",
                body: { text: message.body.slice(0, 1024) },
                action: {
                  button: message.list.open.slice(0, 20),
                  sections: [{ rows: message.list.rows.slice(0, 10).map((r) => ({ id: r.id, title: r.title.slice(0, 24) })) }],
                },
              },
            }
        : message.buttons
          ? {
              messaging_product: "whatsapp",
              to: digitsOnly(message.to),
              type: "interactive",
              interactive: {
                type: "button",
                body: { text: message.body.slice(0, 1024) },
                action: {
                  buttons: message.buttons.slice(0, 3).map((b) => ({
                    type: "reply",
                    reply: { id: b.id, title: b.title.slice(0, 20) },
                  })),
                },
              },
            }
          : message.imageUrl
            ? {
                messaging_product: "whatsapp",
                to: digitsOnly(message.to),
                type: "image",
                image: { link: message.imageUrl, caption: message.body.slice(0, 1024) },
              }
          : {
              messaging_product: "whatsapp",
              to: digitsOnly(message.to),
              type: "text",
              text: { body: message.body, preview_url: false },
            };
    const body = await this.call("WhatsApp", graphUrl(creds.config.phone_number_id ?? "", "messages"), {
      method: "POST",
      headers: { authorization: `Bearer ${creds.secrets.access_token}`, "content-type": "application/json" },
      body: JSON.stringify(payload),
    }, creds, (b) => {
      const error = b.error as { message?: string; code?: number } | undefined;
      return { code: error?.code, text: error?.message };
    });
    return this.taken(tenantId, "whatsapp", (body.messages as { id?: unknown }[] | undefined)?.[0]?.id);
  }

  private async sendSms(tenantId: string, creds: Credentials, message: OutboundMessage): Promise<SendResult> {
    const sid = creds.config.account_sid ?? "";
    const auth = Buffer.from(`${sid}:${creds.secrets.auth_token}`).toString("base64");
    const body = await this.call("SMS", `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
      method: "POST",
      headers: { authorization: `Basic ${auth}`, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ To: message.to, From: creds.config.from_number ?? "", Body: message.body }).toString(),
    }, creds, (b) => ({ text: b.message as string | undefined }));
    return this.taken(tenantId, "sms", body.sid);
  }
}

/** Meta signs webhook bodies with the app secret: `sha256=<hex HMAC>`. */
export function verifyMetaSignature(rawBody: string | undefined, header: unknown, appSecret: string | undefined): boolean {
  if (!rawBody || typeof header !== "string" || !appSecret || !header.startsWith("sha256=")) return false;
  const expected = Buffer.from(createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex"));
  const given = Buffer.from(header.slice(7));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export interface InboundText {
  from: string;
  text: string;
  messageId: string;
  /** The id we gave the button or list row that was tapped. */
  choiceId?: string;
  /** Our message it answers, by the provider's number. */
  answersTo?: string;
}

const objects = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null) : []);
/** Whatever is not the documented shape is passed over: an error here would make Meta send it again and again. */
const inboundMessages = (body: unknown) => objects((body as { entry?: unknown } | null | undefined)?.entry)
  .flatMap((e) => objects(e.changes))
  .flatMap((c) => objects((c.value as { messages?: unknown } | null | undefined)?.messages));

/**
 * Messages whose writer WhatsApp names by a user id only. Since April 2026 a
 * person may have a username, and then the phone number is left out unless we
 * wrote to them, or they to us, in the last 30 days. They can't be tied to a
 * customer or an order, so nobody acts on them, but they must not vanish.
 */
export function inboundWithoutNumber(body: unknown): { messageId: string; userId: string | null; text: string | null }[] {
  return inboundMessages(body)
    // "system" is WhatsApp telling us about the person (a new number), not the person writing.
    .filter((m) => typeof m.id === "string" && m.id !== "" && !(typeof m.from === "string" && m.from !== "") && m.type !== "system")
    .map((m) => {
      const text = (m.text as { body?: unknown } | undefined)?.body;
      return { messageId: m.id as string, userId: typeof m.from_user_id === "string" ? m.from_user_id.slice(0, 200) : null, text: typeof text === "string" ? text : null };
    });
}

/** Customer messages in a WhatsApp Cloud API webhook (text, button, list replies). */
export function inboundWhatsAppTexts(body: unknown): InboundText[] {
  const out: InboundText[] = [];
  for (const m of inboundMessages(body)) {
    const interactive = m.interactive as { button_reply?: { id?: string }; list_reply?: { id?: string } } | undefined;
    const buttonId = interactive?.button_reply?.id ?? interactive?.list_reply?.id;
    const answersTo = (m.context as { id?: unknown } | undefined)?.id;
    const text =
      (/^cod_confirm\b/.test(buttonId ?? "") ? "1" : /^cod_cancel\b/.test(buttonId ?? "") ? "2" : undefined) ??
      (m.text as { body?: string } | undefined)?.body ??
      (m.button as { text?: string } | undefined)?.text ??
      (m.interactive as { button_reply?: { title?: string } } | undefined)?.button_reply?.title ??
      (m.interactive as { list_reply?: { title?: string } } | undefined)?.list_reply?.title;
    if (typeof m.from === "string" && m.from !== "" && typeof text === "string" && typeof m.id === "string" && !/\p{Cc}/u.test(m.id)) {
      out.push({
        from: m.from, text, messageId: m.id,
        ...(buttonId ? { choiceId: buttonId } : {}),
        ...(typeof answersTo === "string" ? { answersTo } : {}),
      });
    }
  }
  return out;
}
