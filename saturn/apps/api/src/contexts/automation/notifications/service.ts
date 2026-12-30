import { withOrg } from "../../../infrastructure/supabase/with-org";
import nodemailer, { type Transporter } from "nodemailer";

import type { Pool } from "pg";

import { MessagingError, type OrgMessenger } from "../../integration/connections/messaging";
import { NOTIFICATION_TEMPLATES, renderTemplate } from "./templates";

export interface NotificationSender {
  channel: "email" | "whatsapp";
  send(input: {
    tenantId: string;
    to: string;
    subject?: string;
    body: string;
  }): Promise<void | "not_connected">;
}

export class NotificationError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 422) {
    super(message);
    this.name = "NotificationError";
    this.statusCode = statusCode;
  }
}

/** A single plain address: no spaces, no line breaks, one "@". */
const EMAIL_ADDRESS = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

/**
 * Email through any SMTP server (Mailpit in development) via nodemailer:
 * headers are encoded safely, TLS is used when the server offers it (or
 * from the start on port 465), and SMTP_USER/SMTP_PASSWORD log in.
 */
export class SmtpSender implements NotificationSender {
  readonly channel = "email" as const;
  private readonly transport: Transporter;

  constructor(
    private readonly options: {
      host: string;
      port: number;
      from: string;
      user?: string | undefined;
      password?: string | undefined;
    },
  ) {
    this.transport = nodemailer.createTransport({
      host: options.host,
      port: options.port,
      secure: options.port === 465,
      ...(options.user ? { auth: { user: options.user, pass: options.password ?? "" } } : {}),
    });
  }

  async send(input: {
    tenantId: string;
    to: string;
    subject?: string;
    body: string;
  }): Promise<void> {
    const to = input.to.trim();
    if (!EMAIL_ADDRESS.test(to)) {
      throw new NotificationError("The recipient is not a valid email address.");
    }
    await this.transport.sendMail({
      from: this.options.from,
      to,
      subject: (input.subject ?? "SATURN").replace(/[\r\n]+/g, " "),
      text: input.body,
    });
  }
}

/** WhatsApp adapter stub: records the message instead of sending it. */
export class WhatsAppStubSender implements NotificationSender {
  readonly channel = "whatsapp" as const;
  readonly sent: { to: string; body: string }[] = [];

  async send(input: { to: string; body: string }): Promise<void> {
    this.sent.push({ to: input.to, body: input.body });
  }
}

/**
 * Real WhatsApp delivery through the business's own connection (WhatsApp
 * Cloud, then Twilio SMS as fallback; says so when none is connected).
 */
export class MessengerWhatsAppSender implements NotificationSender {
  readonly channel = "whatsapp" as const;

  constructor(private readonly messenger: OrgMessenger) {}

  async send(input: { tenantId: string; to: string; body: string }): Promise<void | "not_connected"> {
    const r = await this.messenger.send(input.tenantId, { to: input.to, body: input.body });
    return r.channel === "simulated" ? "not_connected" : undefined;
  }
}

/**
 * Proactive notifications (roadmap P1-S5-T07): each status change produces
 * at most one notification per template, in Arabic or English.
 */
export class NotificationService {
  constructor(
    private readonly deps: {
      pool: Pool;
      clock: { now(): Date };
      senders: NotificationSender[];
      locale?: "ar" | "en";
    },
  ) {}

  /**
   * Sends a template for an order. A second call for the same
   * (order, template) pair is a no-op.
   */
  async notify(
    tenantId: string,
    input: {
      orderId: string;
      templateKey: string;
      to: string;
      vars: Record<string, string>;
      channel?: "email" | "whatsapp";
      /** Message language; e.g. Shopify's customer_locale ("ar", "en-US"). */
      locale?: string;
    },
  ): Promise<{ sent: boolean; reason?: string }> {
    const template = NOTIFICATION_TEMPLATES.find(
      (t) => t.key === input.templateKey,
    );
    if (!template) {
      throw new NotificationError(
        `Unknown notification template "${input.templateKey}".`,
      );
    }
    const requested = input.locale?.toLowerCase().slice(0, 2);
    const locale =
      requested === "ar" || requested === "en"
        ? requested
        : (this.deps.locale ?? "ar");
    const body = renderTemplate(
      locale === "ar" ? template.ar : template.en,
      input.vars,
    );
    const channel = input.channel ?? "email";

    // One notification per (order, template): the unique index makes a
    // second send a no-op instead of a duplicate.
    const claimed = await withOrg(
      this.deps.pool,
      tenantId,
      async (client) => {
        const r = await client.query(
          `insert into notifications
           (organization_id, order_id, template_key, channel, recipient, body)
         values ($1,$2,$3,$4,$5,$6)
         on conflict (organization_id, order_id, template_key) do nothing
         returning id`,
          [tenantId, input.orderId, input.templateKey, channel, input.to, body],
        );
        return (r.rowCount ?? 0) > 0;
      },
    );
    if (!claimed) {
      return { sent: false, reason: "already sent" };
    }

    const release = () =>
      withOrg(this.deps.pool, tenantId, (client) =>
        client.query(
          `delete from notifications
            where organization_id = $1 and order_id = $2 and template_key = $3`,
          [tenantId, input.orderId, input.templateKey],
        ),
      );
    const sender = this.deps.senders.find((s) => s.channel === channel);
    try {
      if (!sender) {
        throw new NotificationError(
          `No sender configured for channel "${channel}".`,
        );
      }
      const result = await sender.send({
        tenantId,
        to: input.to,
        body,
        subject: template.en,
      });
      if (result === "not_connected") {
        await release();
        return { sent: false, reason: "no channel connected" };
      }
    } catch (error) {
      // Release the claim so a retry can send it; otherwise a failed send
      // would be reported as "already sent" forever. When the provider gave no
      // clear answer the claim stays: a retry could reach the customer twice.
      if (!(error instanceof MessagingError && error.failure === "uncertain")) await release();
      throw error;
    }
    return { sent: true };
  }

  /** The templates available to this tenant. */
  async listTemplates(): Promise<{ key: string; ar: string; en: string }[]> {
    return NOTIFICATION_TEMPLATES.map((t) => ({
      key: t.key,
      ar: t.ar,
      en: t.en,
    }));
  }
}
