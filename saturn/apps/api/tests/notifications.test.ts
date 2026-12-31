import { OperixPool } from "../src/infrastructure/supabase/pool";
import { randomUUID } from "node:crypto";

import { Client} from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MessagingError } from "../src/contexts/integration/connections/messaging";
import {
  NotificationService,
  WhatsAppStubSender,
} from "../src/contexts/automation/notifications/service";
import {
  renderTemplate,
  NOTIFICATION_TEMPLATES,
} from "../src/contexts/automation/notifications/templates";
import { ConnectorHealthService } from "../src/contexts/integration/integrations/connectors/health";

describe("Notification templates", () => {
  it("has Arabic and English text for every status", () => {
    expect(NOTIFICATION_TEMPLATES.length).toBeGreaterThanOrEqual(5);
    for (const template of NOTIFICATION_TEMPLATES) {
      expect(template.ar.length).toBeGreaterThan(0);
      expect(template.en.length).toBeGreaterThan(0);
    }
  });

  it("renders the variables into the template", () => {
    expect(renderTemplate("Hi {name}", { name: "Ahmed" })).toBe("Hi Ahmed");
  });
});

const databaseUrl =
  process.env.DATABASE_URL ??
  "postgres://saturn:saturn@localhost:5432/saturn";
const runDbTests = process.env.RUN_DB_TESTS === "1";
const tenantId = "00000000-0000-4000-8000-000000004401";
const pool = new OperixPool({ connectionString: databaseUrl });
const client = new Client({ connectionString: databaseUrl });

describe.skipIf(!runDbTests)(
  "Notifications and connector health against Postgres",
  () => {
    beforeAll(async () => {
      await client.connect();
      await client.query("delete from notifications where organization_id=$1", [
        tenantId,
      ]);
      await client.query("delete from connectors where organization_id=$1", [
        tenantId,
      ]);
      await client.query("delete from organizations where id=$1", [tenantId]);
      await client.query(
        "insert into organizations (id, slug, name) values ($1,'notify-a','Notifications Tenant')",
        [tenantId],
      );
    });

    let n = 0;
    const anOrder = async () => {
      const customer = (await client.query("insert into customers (organization_id, phone, full_name) values ($1, $2, 'Mona') returning id", [tenantId, `+2010${String(12_000_000 + ++n)}`])).rows[0].id;
      return (await client.query(
        "insert into orders (organization_id, order_number, customer_id, status, subtotal_minor, total_minor) values ($1, $2, $3, 'confirmed', 100, 100) returning id", [tenantId, `N-${n}`, customer])).rows[0].id as string;
    };

    afterAll(async () => {
      await client.query("delete from organizations where id = $1", [tenantId]);
      await pool.end();
      await client.end();
    });

    it("sends each template at most once per order", async () => {
      const sender = new WhatsAppStubSender();
      const service = new NotificationService({
        pool,
        clock: { now: () => new Date() },
        senders: [sender],
      });

      const orderId = await anOrder();
      const first = await service.notify(tenantId, {
        orderId,
        templateKey: "confirmed",
        to: "+201012345678",
        vars: { orderNumber: "OP-10001" },
        channel: "whatsapp",
      });
      expect(first.sent).toBe(true);

      const second = await service.notify(tenantId, {
        orderId,
        templateKey: "confirmed",
        to: "+201012345678",
        vars: { orderNumber: "OP-10001" },
        channel: "whatsapp",
      });
      expect(second.sent).toBe(false);
      expect(second.reason).toBe("already sent");
      expect(sender.sent).toHaveLength(1);
      expect(sender.sent[0]!.body).toContain("OP-10001");
    });

    it("lets a failed send be retried instead of marking it sent", async () => {
      let fail = true;
      const flaky = {
        channel: "whatsapp" as const,
        sent: [] as string[],
        async send(input: { to: string; body: string }) {
          if (fail) throw new Error("provider down");
          this.sent.push(input.body);
        },
      };
      const service = new NotificationService({
        pool,
        clock: { now: () => new Date() },
        senders: [flaky],
      });
      const input = {
        orderId: await anOrder(),
        templateKey: "received",
        to: "+201012345678",
        vars: { name: "Ahmed", orderNumber: "#1001", total: "EGP 500" },
        channel: "whatsapp" as const,
      };
      await expect(service.notify(tenantId, input)).rejects.toThrow(/provider down/);
      fail = false;
      const retry = await service.notify(tenantId, input);
      expect(retry.sent).toBe(true);
      expect(flaky.sent[0]).toContain("#1001");
    });

    it("no clear answer: noted as uncertain, and never sent a second time by itself", async () => {
      let calls = 0;
      const lost = { channel: "whatsapp" as const, send: async () => { calls++; throw new MessagingError("no answer", "uncertain"); } };
      const service = new NotificationService({ pool, clock: { now: () => new Date() }, senders: [lost] });
      const input = { orderId: await anOrder(), templateKey: "shipped", to: "+201012345678", vars: { orderNumber: "#7" }, channel: "whatsapp" as const };
      await expect(service.notify(tenantId, input)).rejects.toThrow("no answer");
      expect(await service.notify(tenantId, input)).toEqual({ sent: false, reason: "may have been sent; not known" });
      expect(calls).toBe(1);
      // A server that died in the middle leaves the same: not known, not repeated.
      await client.query("update notifications set status = 'sending', updated_at = now() - interval '11 minutes' where order_id = $1", [input.orderId]);
      expect(await service.notify(tenantId, input)).toEqual({ sent: false, reason: "may have been sent; not known" });
      expect(calls).toBe(1);
      expect((await client.query("select status from notifications where order_id = $1", [input.orderId])).rows).toEqual([{ status: "uncertain" }]);
      // Also when nobody ever asks for it again.
      await client.query("update notifications set status = 'sending', updated_at = now() - interval '11 minutes' where order_id = $1", [input.orderId]);
      expect(await service.closeCutOff()).toBeGreaterThanOrEqual(1);
      expect((await client.query("select status from notifications where order_id = $1", [input.orderId])).rows).toEqual([{ status: "uncertain" }]);
      // An automatic message about the same news stays quiet as well: the customer may have it.
      expect((await client.query("select sender, told_at is not null as told from event_messages where order_id = $1", [input.orderId])).rows).toEqual([{ sender: "notice", told: true }]);
    });

    it("writes the message in the requested language", async () => {
      const sender = new WhatsAppStubSender();
      const service = new NotificationService({
        pool,
        clock: { now: () => new Date() },
        senders: [sender],
      });
      await service.notify(tenantId, {
        orderId: await anOrder(),
        templateKey: "confirmed",
        to: "+201012345678",
        vars: { orderNumber: "#2002" },
        channel: "whatsapp",
        locale: "en-US",
      });
      await service.notify(tenantId, {
        orderId: await anOrder(),
        templateKey: "confirmed",
        to: "+201012345678",
        vars: { orderNumber: "#2003" },
        channel: "whatsapp",
      });
      expect(sender.sent[0]!.body).toBe("Your order #2002 is confirmed");
      expect(sender.sent[1]!.body).toContain("تم تأكيد طلبك #2003");
    });

    it("rejects an unknown template", async () => {
      const service = new NotificationService({
        pool,
        clock: { now: () => new Date() },
        senders: [new WhatsAppStubSender()],
      });
      await expect(
        service.notify(tenantId, {
          orderId: randomUUID(),
          templateKey: "nope",
          to: "+201000000000",
          vars: {},
        }),
      ).rejects.toThrow(/Unknown notification template/);
    });

    it("pauses a connector whose token has expired", async () => {
      const service = new ConnectorHealthService({
        pool,
        clock: { now: () => new Date() },
      });
      await service.register(tenantId, {
        name: "shopify",
        type: "shopify",
        tokenExpiresAt: new Date(Date.now() - 1000),
      });
      const health = await service.recordFailure(
        tenantId,
        "shopify",
        "token expired",
      );
      expect(health.enabled).toBe(false);
      expect(await service.canWrite(tenantId, "shopify")).toBe(false);
    });

    it("clears the error and resumes after a success", async () => {
      const service = new ConnectorHealthService({
        pool,
        clock: { now: () => new Date() },
      });
      await service.register(tenantId, { name: "bosta", type: "bosta" });
      await service.recordFailure(tenantId, "bosta", "timeout");
      let health = await service.list(tenantId);
      const bosta = health.find((c) => c.name === "bosta")!;
      expect(bosta.lastError).toBe("timeout");
      expect(bosta.errorRate).toBe(100);

      await service.recordSuccess(tenantId, "bosta");
      health = await service.list(tenantId);
      const after = health.find((c) => c.name === "bosta")!;
      expect(after.lastError).toBeNull();
      expect(after.lastSuccessAt).not.toBeNull();
      expect(await service.canWrite(tenantId, "bosta")).toBe(true);
    });
  },
);
