import { AWAITING_ANSWER, GOVERNORATES, normalizeReply } from "@saturn/domain";
import type { Pool } from "pg";

import type { FlowPorts, WatchPorts } from "../contexts/automation/flows/ports";
import type { FlowWords } from "../contexts/automation/flows/runner";
import { BostaNotConnectedError, type BostaService } from "../contexts/integration/integrations/bosta/service";
import { callTimeOn, daysToOffer, REASONS_TO_ASK, requestIdOf } from "../contexts/sales/confirmations/by-message";
import type { CallQueueService } from "../contexts/sales/confirmations/queue-service";
import type { ConfirmationService } from "../contexts/sales/confirmations/service";
import { cancellationFacts } from "../contexts/sales/orders/cancellation-facts";
import { CancellationError, type CancellationService } from "../contexts/sales/orders/cancellation-service";
import { OrderError } from "../contexts/sales/orders/errors";
import type { OrderLifecycleService } from "../contexts/sales/orders/lifecycle-service";
import type { OrderTagService } from "../contexts/sales/orders/tag-service";
import type { PgExceptionStore } from "../contexts/sales/orders/pg-exception-store";
import type { OrderEventStore } from "../contexts/sales/orders/types";
import { CodError, parseConfirmationReply } from "../contexts/sales/risk/service";
import { callsToPeople } from "../contexts/sales/confirmations/to-people";
import type { ReturnsService } from "../contexts/fulfillment/returns/service";
import type { ThreadKeeper } from "../contexts/support/conversations/thread-keeper";
import type { InboxService } from "../contexts/support/inbox/service";
import { writeAudit } from "../contexts/platform/audit/pg";
import { withOrg } from "../infrastructure/supabase/with-org";

/** The part that works inside an automation's own transaction. */
export const watchPorts = (exceptions: Pick<PgExceptionStore, "settleOf">): WatchPorts => ({
  toPeople: callsToPeople,
  unclearSettled: (c, tenantId, orderId, runId, resolution) => exceptions.settleOf(c, tenantId, orderId, "FLOW_UNCLEAR", { runId }, resolution),
});

/** What automation flows may ask of other contexts, each through the service a person's click uses. */
export function flowPorts(deps: {
  pool: Pool;
  confirmations: ConfirmationService;
  queue: CallQueueService;
  cancellations: CancellationService;
  lifecycle: OrderLifecycleService;
  exceptions: Pick<PgExceptionStore, "createOnce" | "assign" | "settleOf">;
  tickets: Pick<InboxService, "createTicket">;
  chats: Pick<ThreadKeeper, "handOver">;
  returns: Pick<ReturnsService, "proposeRefund">;
  tags: OrderTagService;
  notes: Pick<OrderEventStore, "addAutomatedNote">;
  bosta: Pick<BostaService, "createDeliveries">;
  clock: { now(): Date };
}): FlowPorts {
  const { pool, confirmations, queue, cancellations, lifecycle, exceptions, tickets, chats, returns, tags, notes, bosta, clock } = deps;
  /** The service said no to this order as it is; anything else is a fault and is reported as one. */
  const saidNo = (error: unknown) => error instanceof OrderError || error instanceof CancellationError || error instanceof CodError;
  const look = (tenantId: string, orderId: string) => withOrg(pool, tenantId, async (c) => {
    const row = (await c.query<{ status: string; task: string | null; assigned_to: string | null }>(
      `select o.status, t.id as task, t.assigned_to from orders o
         left join lateral (select id, assigned_to from cod_tasks where order_id = o.id and status in ('pending', 'needs_agent') order by created_at desc limit 1) t on true
        where o.organization_id = $1 and o.id = $2`, [tenantId, orderId])).rows[0];
    return row ? { ...row, facts: await cancellationFacts(c, tenantId, orderId) } : null;
  });

  return {
    ...watchPorts(exceptions),

    openCall: (tenantId, orderId) => confirmations.requestCall(tenantId, orderId),

    async openTicket(tenantId, orderId, { type, subject, body, key }) {
      const order = (await withOrg(pool, tenantId, (c) => c.query<{ customer_id: string | null; shipment: string | null }>(
        `select customer_id, (select s.id from shipments s where s.organization_id = $1 and s.order_id = o.id order by s.created_at desc limit 1) as shipment
           from orders o where organization_id = $1 and id = $2`, [tenantId, orderId]))).rows[0];
      if (!order) return { ok: false, reason: "order_gone" };
      const t = await tickets.createTicket(tenantId, {
        orderId, type, subject, requestKey: key, internal: true, ...(body ? { body } : {}), ...(order.shipment ? { shipmentId: order.shipment } : {}),
        ...(order.customer_id ? { customerId: order.customer_id } : { unknownCustomer: true }),
      }, (c, made) => writeAudit(c, { tenantId, actorType: "system", actorId: null, action: "ticket.created", objectType: "ticket", objectId: made.id, after: { orderId, type: made.type, priority: made.priority, by: "automation" } }));
      return { ok: true, id: t.id, already: t.already === true };
    },

    handOver: (tenantId, orderId, ask) => chats.handOver(tenantId, orderId, ask, (c, id) => writeAudit(c, {
      tenantId, actorType: "system", actorId: null, action: "conversation.handed_over", objectType: "conversation", objectId: id, after: { orderId, by: "automation" },
    })),

    requestRefund: (tenantId, orderId, { returnId, key }) => returns.proposeRefund(tenantId, { orderId, returnId, key }),

    async customerSaid(tenantId, orderId, said, messageId, reason) {
      const now = await look(tenantId, orderId);
      if (!now) return "refused";
      if (now.status === said) {
        // An earlier reading may have moved the order and then broken off.
        await confirmations.finish(tenantId, orderId, said, requestIdOf(messageId));
        if (said === "cancelled" && reason) await confirmations.saveReason(tenantId, orderId, reason);
        return "done";
      }
      // A cancellation is waiting: a "yes" now is for the person who decides on it.
      if (said === "confirmed" && now.facts.wish !== null) return "refused";
      // Being packed or on its way: a person decides.
      if (said === "cancelled" && !([...AWAITING_ANSWER, "confirmed"] as string[]).includes(now.status)) return "refused";
      const approved = await cancellations.approved(tenantId);
      // Without the new rules nothing else looks at the parcel, the money and Shopify first.
      if (said === "cancelled" && !approved && (await cancellations.standsAgainst(tenantId, orderId)).length > 0) return "refused";
      const requestId = requestIdOf(messageId);
      try {
        if (now.task && (AWAITING_ANSWER as readonly string[]).includes(now.status)) {
          const r = await confirmations.answer(tenantId, now.task, {
            result: said, source: "customer_reply", actor: null, requestId, onlyIfFree: true, ...(reason ? { cancelReason: reason } : {}),
          });
          return r.orderStatus === said ? "done" : r.cancellation ? "kept" : "refused";
        }
        if (said === "confirmed") {
          await lifecycle.transition(tenantId, orderId, "confirmed", null, "Customer confirmed by message", { source: "customer", expectedFrom: now.status });
          return "done";
        }
        if (approved) {
          const r = await cancellations.ask(tenantId, orderId, { actor: null, can: () => false }, {
            reason: reason ?? "customer_reply", source: "message", sourceRef: requestId, note: "Customer cancelled by message", expectedFrom: now.status,
          });
          return r.orderStatus === "cancelled" ? "done" : "kept";
        }
        await lifecycle.transition(tenantId, orderId, "cancelled", null, "Customer cancelled by message", {
          source: "customer", expectedFrom: now.status, onlyIfFree: true, cancelReason: reason ?? "customer_reply",
        });
        return "done";
      } catch (error) {
        if (saidNo(error)) return "refused";
        throw error;
      }
    },

    customerWrote: (tenantId, orderId, words, messageId) => confirmations.leaveWords(tenantId, orderId, words, messageId),

    async callOn(tenantId, orderId, day, messageId) {
      const now = await look(tenantId, orderId);
      const at = /^\d{4}-\d{2}-\d{2}$/.test(day) ? callTimeOn(day) : null;
      if (!now?.task || !at || at <= clock.now()) return false;
      try {
        await confirmations.answer(tenantId, now.task, {
          result: "call_back", source: "customer_reply", actor: null, callbackAt: at, response: "Customer chose the day by message", requestId: requestIdOf(messageId),
        });
        return true;
      } catch (error) {
        if (saidNo(error)) return false;
        throw error;
      }
    },

    async move(tenantId, orderId, to, note) {
      const now = await look(tenantId, orderId);
      // Someone wants this order cancelled: no program sends it on.
      if (!now || (to === "confirmed" && now.facts.wish !== null)) return false;
      try {
        await lifecycle.transition(tenantId, orderId, to, null, note, { source: "automation", expectedFrom: now.status });
        return true;
      } catch (error) {
        if (saidNo(error)) return false;
        throw error;
      }
    },

    async assignCaller(tenantId, orderId, userId) {
      const now = await look(tenantId, orderId);
      if (!now?.task) return null;
      const callers = await queue.callers(tenantId);
      const to = userId ? callers.find((x) => x.userId === userId) : [...callers].sort((a, b) => a.open - b.open)[0];
      if (!to) return null;
      if (now.assigned_to !== to.userId) {
        try {
          await queue.assign(tenantId, now.task, { to: to.userId, from: now.assigned_to, by: null, manager: true }, (c, done) => writeAudit(c, {
            tenantId, actorType: "system", actorId: null, action: "confirmation.assigned", objectType: "cod_task", objectId: done.taskId, before: { assignedTo: done.from }, after: { assignedTo: done.to, orders: done.orders, by: "automation" },
          }));
        } catch (error) {
          if (saidNo(error)) return null;
          throw error;
        }
      }
      return { userId: to.userId, name: to.name };
    },

    async tag(tenantId, orderId, add, remove) {
      // A tag that was put away or deleted since the flow was drawn is left out; the rest of the flow goes on.
      const all = await tags.list(tenantId);
      const [on, off] = [add.filter((t) => all.some((x) => x.id === t && !x.archived)), remove.filter((t) => all.some((x) => x.id === t))];
      if (on.length + off.length > 0) await tags.apply(tenantId, { orderIds: [orderId], add: on, remove: off }, null, "flow");
    },

    note: (tenantId, orderId, text, step) => notes.addAutomatedNote(tenantId, orderId, text, step),

    async problem(tenantId, orderId, code, details, hours, ownerId, eachMessage) {
      const clean = Object.fromEntries(Object.entries(details).filter(([, v]) => v !== undefined));
      const same = { runId: details.runId, nodeId: details.nodeId, ...(eachMessage ? { messageId: details.messageId } : {}) };
      const made = await exceptions.createOnce(tenantId, orderId, code, new Date(clock.now().getTime() + hours * 3_600_000), clean, same);
      if (!made) return;
      // Someone who left the team can't look at it: then it is for whoever opens the page.
      const here = ownerId ? await withOrg(pool, tenantId, (c) => c.query("select 1 from memberships where organization_id = $1 and user_id = $2 and active", [tenantId, ownerId])) : null;
      if (ownerId && here?.rowCount) await exceptions.assign(tenantId, made.id, ownerId);
    },

    async ship(tenantId, orderId) {
      const now = await look(tenantId, orderId);
      if (!now || now.facts.wish !== null) return { ok: false, error: "A cancellation of this order is waiting." };
      let r;
      try {
        [r] = await bosta.createDeliveries(tenantId, [orderId], null, (code) => GOVERNORATES.find((g) => g.code === code)?.nameEn ?? null);
      } catch (error) {
        // Nothing was asked of Bosta.
        if (error instanceof BostaNotConnectedError) return { ok: false, error: error.message };
        // A fault of ours. When no request to Bosta is on record there can be no parcel.
        const after = await look(tenantId, orderId).catch(() => null);
        if (after && !after.facts.parcel && !after.facts.parcel_unknown) return { ok: false, error: (error as Error).message.slice(0, 300) };
        throw error;
      }
      if (!r || r.ok) return r ?? { ok: false, unclear: true, error: "Bosta gave no answer." };
      // A refusal can also mean "asked before, and it may be there", or that only our own bookkeeping failed.
      const after = await look(tenantId, orderId);
      return { ...r, unclear: r.unclear || r.busy || !after || after.facts.parcel || after.facts.parcel_unknown };
    },
  };
}

/** The questions with fixed answers, worded as in the confirmation messages. */
export const flowWords: FlowWords = {
  days: (now) => daysToOffer(now).map((d) => ({ id: d.day, title: d.title })),
  reasons: REASONS_TO_ASK.map((r) => ({ id: r.reason, title: r.title })),
  plain: normalizeReply,
  yesOrNo: (text) => {
    const said = parseConfirmationReply(text);
    return said === "confirmed" || said === "cancelled" ? said : null;
  },
};
