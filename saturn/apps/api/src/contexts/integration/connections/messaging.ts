import { createHmac, timingSafeEqual } from "node:crypto";

import { defaultProviderFetch, type ProviderFetch } from "./providers";
import type { ConnectionService, Credentials } from "./service";
import { smtpTransport } from "./service";
import { redactSecrets } from "./vault";

/**
 * Sends messages through the business's own connected accounts:
 * WhatsApp Cloud API first, Twilio SMS as fallback, and — when nothing is
 * connected — a simulated send that is recorded but reaches no one (the
 * screen says so, instead of pretending).
 */

export type Channel = "whatsapp" | "sms" | "simulated";

export interface SendResult {
  channel: Channel;
  providerMessageId: string | null;
}

export interface OutboundMessage {
  to: string;
  body: string;
  /** Used for WhatsApp when the connection has an approved template configured. */
  templateParams?: string[];
  /**
   * Which template setting of the WhatsApp connection to use with
   * `templateParams` (default "confirmation_template"); e.g.
   * "cart_recovery_template" for abandoned-cart reminders.
   */
  templateConfigKey?: string;
  /** WhatsApp quick-reply buttons (max 3, titles up to 20 characters); SMS shows the text only. */
  buttons?: { id: string; title: string }[];
}

export class MessagingError extends Error {
  readonly statusCode = 502;
  readonly code = "provider-failed";
}

const GRAPH = "https://graph.facebook.com/v21.0";

/** "+20 101-234-5678" → "201012345678" (Meta and Twilio formats). */
export const digitsOnly = (phone: string) => phone.replace(/\D/g, "");

export class OrgMessenger {
  /** Simulated sends, for development and tests. */
  readonly simulated: { tenantId: string; to: string; body: string }[] = [];

  constructor(
    private readonly connections: ConnectionService,
    private readonly fetch: ProviderFetch = defaultProviderFetch,
  ) {}

  async send(tenantId: string, message: OutboundMessage): Promise<SendResult> {
    const whatsapp = await this.connections.credentialsFor(tenantId, "whatsapp_cloud");
    if (whatsapp) {
      try {
        return await this.sendWhatsApp(whatsapp, message);
      } catch (error) {
        await this.connections.reportFailure(tenantId, whatsapp.connectionId, redactSecrets((error as Error).message, whatsapp.secrets));
        const sms = await this.connections.credentialsFor(tenantId, "twilio_sms");
        if (!sms) throw error;
      }
    }
    const sms = await this.connections.credentialsFor(tenantId, "twilio_sms");
    if (sms) {
      try {
        return await this.sendSms(sms, message);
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

  /** A message to the business's Telegram chat; false when Telegram isn't connected. */
  async sendTelegram(tenantId: string, text: string): Promise<boolean> {
    const tg = await this.connections.credentialsFor(tenantId, "telegram");
    if (!tg) return false;
    const res = await this.fetch(
      `https://api.telegram.org/bot${encodeURIComponent(tg.secrets.bot_token ?? "")}/sendMessage`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: tg.config.chat_id, text: text.slice(0, 4000), disable_web_page_preview: true }),
      },
    );
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { description?: string };
      const message = redactSecrets(`Telegram refused the message: ${body.description ?? res.status}`, tg.secrets);
      await this.connections.reportFailure(tenantId, tg.connectionId, message);
      throw new MessagingError(message);
    }
    return true;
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
      throw new MessagingError(`Email couldn't be sent: ${message}`);
    } finally {
      transport.close();
    }
  }

  private async sendWhatsApp(creds: Credentials, message: OutboundMessage): Promise<SendResult> {
    const template = creds.config[message.templateConfigKey ?? "confirmation_template"];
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
          : {
              messaging_product: "whatsapp",
              to: digitsOnly(message.to),
              type: "text",
              text: { body: message.body, preview_url: false },
            };
    const res = await this.fetch(`${GRAPH}/${encodeURIComponent(creds.config.phone_number_id ?? "")}/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${creds.secrets.access_token}`, "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = (await res.json().catch(() => ({}))) as {
      messages?: { id: string }[];
      error?: { message?: string };
    };
    if (!res.ok) throw new MessagingError(`WhatsApp refused the message: ${body.error?.message ?? res.status}`);
    return { channel: "whatsapp", providerMessageId: body.messages?.[0]?.id ?? null };
  }

  private async sendSms(creds: Credentials, message: OutboundMessage): Promise<SendResult> {
    const sid = creds.config.account_sid ?? "";
    const auth = Buffer.from(`${sid}:${creds.secrets.auth_token}`).toString("base64");
    const res = await this.fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
      method: "POST",
      headers: { authorization: `Basic ${auth}`, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ To: message.to, From: creds.config.from_number ?? "", Body: message.body }).toString(),
    });
    const body = (await res.json().catch(() => ({}))) as { sid?: string; message?: string };
    if (!res.ok) throw new MessagingError(`SMS refused: ${body.message ?? res.status}`);
    return { channel: "sms", providerMessageId: body.sid ?? null };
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
}

/** Customer messages in a WhatsApp Cloud API webhook (text, button, list replies). */
export function inboundWhatsAppTexts(body: unknown): InboundText[] {
  const out: InboundText[] = [];
  const entries = (body as { entry?: unknown[] })?.entry ?? [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    for (const change of (entry as { changes?: unknown[] }).changes ?? []) {
      const messages = (change as { value?: { messages?: unknown[] } }).value?.messages ?? [];
      for (const m of messages as Record<string, unknown>[]) {
        const buttonId = (m.interactive as { button_reply?: { id?: string } } | undefined)?.button_reply?.id;
        const text =
          (buttonId === "cod_confirm" ? "1" : buttonId === "cod_cancel" ? "2" : undefined) ??
          (m.text as { body?: string } | undefined)?.body ??
          (m.button as { text?: string } | undefined)?.text ??
          (m.interactive as { button_reply?: { title?: string } } | undefined)?.button_reply?.title ??
          (m.interactive as { list_reply?: { title?: string } } | undefined)?.list_reply?.title;
        if (typeof m.from === "string" && typeof text === "string" && typeof m.id === "string") {
          out.push({ from: m.from, text, messageId: m.id });
        }
      }
    }
  }
  return out;
}
