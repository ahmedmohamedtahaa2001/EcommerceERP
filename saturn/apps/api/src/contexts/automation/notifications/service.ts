import { withOrg } from "../../../infrastructure/supabase/with-org";
import nodemailer, { type Transporter } from "nodemailer";

import type { Pool, PoolClient } from "pg";

import { emailFailure, MessagingError, type OrgMessenger } from "../../integration/connections/messaging";
import { runAsServer } from "../../../infrastructure/supabase/request-context";
import { mayTell, notTold, told } from "../recipes/once-per-event";
import { NOTIFICATION_TEMPLATES, renderTemplate } from "./templates";

export interface NotificationSender {
  channel: "email" | "whatsapp";
  send(input: {
    tenantId: string;
    to: string;
    subject?: string;
    body: string;
  }): Promise<void | "not_connected" | { messageId: string | null }>;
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
    try {
      await this.transport.sendMail({
        from: this.options.from,
        to,
        subject: (input.subject ?? "SATURN").replace(/[\r\n]+/g, " "),
        text: input.body,
      });
    } catch (error) {
      throw new MessagingError(error instanceof Error ? error.message : "The email was not sent.", emailFailure(error));
    }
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

  async send(input: { tenantId: string; to: string; body: string }): Promise<"not_connected" | { messageId: string | null }> {
    const r = await this.messenger.send(input.tenantId, { to: input.to, body: input.body, purpose: "transactional" });
    return r.channel === "simulated" ? "not_connected" : { messageId: r.providerMessageId };
  }
}

/** News that automatic messages and flows tell too: whoever is first tells it. */
const SAME_NEWS: Record<string, string> = { confirmed: "order_confirmed", shipped: "order_shipped", out_for_delivery: "cash_reminder" };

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
        const known = await client.query("select 1 from orders where organization_id = $1 and id::text = $2", [tenantId, input.orderId]);
        if (!known.rowCount) throw new NotificationError("Order not found.", 404);
        const r = await client.query(
          `insert into notifications
           (organization_id, order_id, template_key, channel, recipient, body, status)
         values ($1,$2,$3,$4,$5,$6,'sending')
         on conflict (organization_id, order_id, template_key) do nothing
         returning id`,
          [tenantId, input.orderId, input.templateKey, channel, input.to, body],
        );
        return (r.rows[0] as { id: string } | undefined)?.id ?? null;
      },
    );
    const event = SAME_NEWS[input.templateKey];
    /** Tables only the server writes; the route has checked the right. */
    const server = <T>(work: (c: PoolClient) => Promise<T>) => runAsServer(() => withOrg(this.deps.pool, tenantId, work));
    if (!claimed) {
      const before = await server(async (client) => {
        // Whoever was sending it is gone: nobody knows whether it went out, and it is not sent again.
        const cut = (await client.query<{ id: string }>(
          `update notifications set status = 'uncertain', updated_at = now() where organization_id = $1 and order_id = $2 and template_key = $3
              and status = 'sending' and updated_at < now() - interval '10 minutes' returning id`, [tenantId, input.orderId, input.templateKey])).rows[0];
        if (cut && event) await told(client, tenantId, input.orderId, event, "notice", cut.id);
        return (await client.query<{ status: string }>("select status from notifications where organization_id = $1 and order_id = $2 and template_key = $3", [tenantId, input.orderId, input.templateKey])).rows[0]?.status;
      });
      return { sent: false, reason: before === "uncertain" ? "may have been sent; not known" : before === "sending" ? "being sent" : "already sent" };
    }

    const release = () => server(async (client) => {
      await client.query("delete from notifications where organization_id = $1 and id = $2", [tenantId, claimed]);
      if (event) await notTold(client, tenantId, input.orderId, event, "notice", claimed);
    });
    const settle = (status: "sent" | "uncertain", messageId: string | null) => server(async (client) => {
      await client.query("update notifications set status = $3, provider_message_id = $4, sent_at = now(), updated_at = now() where organization_id = $1 and id = $2", [tenantId, claimed, status, messageId]);
      if (event) await told(client, tenantId, input.orderId, event, "notice", claimed);
    });
    if (event && !(await server((client) => mayTell(client, tenantId, input.orderId, event, "notice", claimed)))) {
      await server((client) => client.query("delete from notifications where organization_id = $1 and id = $2", [tenantId, claimed]));
      return { sent: false, reason: "told by an automatic message" };
    }
    const sender = this.deps.senders.find((s) => s.channel === channel);
    let messageId: string | null = null;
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
      messageId = result ? result.messageId : null;
    } catch (error) {
      // Release the claim so a retry can send it; otherwise a failed send
      // would be reported as "already sent" forever. When the provider gave no
      // clear answer the claim stays: a retry could reach the customer twice.
      if (error instanceof MessagingError && error.failure === "uncertain") await settle("uncertain", null);
      else await release();
      throw error;
    }
    // Outside the try: it is out, and a fault here must not make room for a second one.
    await settle("sent", messageId);
    return { sent: true };
  }

  /** Whoever was sending these is gone: nobody knows whether they went out. Called in turns, for every business. */
  async closeCutOff(): Promise<number> {
    return runAsServer(async () => {
      const { rows } = await this.deps.pool.query<{ id: string; organization_id: string; order_id: string; template_key: string }>(
        "update notifications set status = 'uncertain', updated_at = now() where status = 'sending' and updated_at < now() - interval '10 minutes' returning id, organization_id, order_id, template_key");
      for (const r of rows) {
        const event = SAME_NEWS[r.template_key];
        if (event) await withOrg(this.deps.pool, r.organization_id, (c) => told(c, r.organization_id, r.order_id, event, "notice", r.id));
      }
      return rows.length;
    });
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
