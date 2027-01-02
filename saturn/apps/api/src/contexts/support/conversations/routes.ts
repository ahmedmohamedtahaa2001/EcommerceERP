import type { FastifyInstance, FastifyRequest } from "fastify";
import { TICKET_TYPES } from "@saturn/contracts";
import { InvalidPhoneError, normalizePhone } from "@saturn/shared";

import type { customerFile } from "../../integration/whatsapp/customer-file";
import { phoneAccess } from "../../platform/auth/access";
import { actorAndTenant, requirePermission, requirePrincipal, type RequestAuthenticator } from "../../platform/auth/context";
import { recordAudit } from "../../platform/audit/record";
import type { AuditWriter } from "../../platform/audit/types";
import { paginationOf, toPage } from "../../platform/platform/list-contract";
import type { ConversationService, Person } from "./service";
import { cleanParam, cleanText, ConversationError, notFound, VIEWS, type View } from "./types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Body = Record<string, unknown>;

/** The Inbox: customers' conversations. The audit trail says what was done, never the words. */
export function registerConversationRoutes(app: FastifyInstance, options: {
  conversations: ConversationService;
  file: (tenantId: string, fileId: string) => ReturnType<typeof customerFile>;
  requestAuth: RequestAuthenticator;
  audit: AuditWriter;
}): void {
  const { conversations, requestAuth, audit } = options;
  const read = { preHandler: requirePermission(requestAuth, "customers:read") };
  const write = { preHandler: requirePermission(requestAuth, "customers:write") };
  const bad = (message: string) => new ConversationError(message, 422, "invalid-request");

  /**
   * People only. A program must not write to customers in a person's name; flows are there for that. Nor may a key made
   * to read customers suddenly read what they write, or orders it has no right to.
   */
  const person = (request: FastifyRequest): Person & { tenantId: string } => {
    const principal = requirePrincipal(request);
    const { actor, tenantId } = actorAndTenant(principal);
    if (actor.kind !== "user") throw new ConversationError("Only signed-in people can do this.", 403, "people-only");
    return { tenantId, id: actor.id, phones: phoneAccess(principal) };
  };
  const idOf = (request: FastifyRequest, key = "id") => {
    const id = (request.params as Record<string, string>)[key] ?? "";
    if (!UUID.test(id)) throw notFound();
    return id;
  };
  const bodyOf = (request: FastifyRequest): Body => (typeof request.body === "object" && request.body !== null ? (request.body as Body) : {});
  const place = (v: unknown): number => {
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) throw bad("Say up to which message it was seen.");
    return v;
  };
  const requestId = (b: Body): string => {
    if (typeof b.requestId !== "string" || !/^[\w-]{8,100}$/.test(b.requestId)) throw bad("A request id is needed.");
    return b.requestId;
  };
  const uuidOrNull = (v: unknown, what: string): string | null => {
    if (v === null) return null;
    if (typeof v !== "string" || !UUID.test(v)) throw bad(`${what} is not valid.`);
    return v;
  };

  app.get("/v1/conversations", read, async (request) => {
    const me = person(request);
    const { tenantId } = me;
    const q = (request.query ?? {}) as { view?: string; search?: unknown };
    if (q.view !== undefined && !(VIEWS as readonly string[]).includes(q.view)) throw bad(`view must be one of: ${VIEWS.join(", ")}.`);
    const view = (q.view ?? "all") as View;
    const { limit, cursor } = paginationOf(request);
    if (cursor && (Number.isNaN(Date.parse(cursor.createdAt)) || !UUID.test(cursor.id))) throw new ConversationError("The cursor is not valid.", 400, "invalid-cursor");
    const search = typeof q.search === "string" ? cleanParam(q.search) : "";
    const rows = await conversations.list(tenantId, me, { view, limit: limit + 1, cursor, search });
    const oldest = !search && (view === "waiting" || view === "unassigned");
    const page = toPage(rows, limit, (r) => (oldest ? r.waitingSince! : r.lastMessageAt).toISOString());
    return { conversations: page.items, nextCursor: page.nextCursor };
  });

  app.get("/v1/conversations/counts", read, async (request) => {
    const me = person(request);
    return conversations.counts(me.tenantId, me.id);
  });
  app.get("/v1/conversations/people", read, async (request) => ({ people: await conversations.people(person(request).tenantId) }));
  app.get("/v1/conversations/templates", read, async (request) => ({ templates: await conversations.templates(person(request).tenantId) }));
  app.get("/v1/conversations/:id", read, async (request) => { const me = person(request); return conversations.get(me.tenantId, idOf(request), me.phones); });

  app.get("/v1/conversations/:id/messages", read, async (request) => {
    const { tenantId, id: userId, phones } = person(request);
    const before = Number((request.query as { before?: string } | undefined)?.before);
    return conversations.messages(tenantId, idOf(request), userId, { limit: 50, phones, ...(Number.isSafeInteger(before) && before > 0 ? { before } : {}) });
  });

  app.get("/v1/conversations/:id/messages/:messageId/file", read, async (request, reply) => {
    const { tenantId, phones } = person(request);
    // A picture can show a number, and nobody can hide it there.
    if (phones !== "full") throw new ConversationError("Files can be opened only by those who may see phone numbers.", 403, "phones-hidden");
    const kept = await conversations.fileOf(tenantId, idOf(request), idOf(request, "messageId"));
    const file = await options.file(tenantId, kept.id);
    reply.header("content-type", file.mime);
    // It came from a stranger: shown only inside the page, never run as one.
    reply.header("content-security-policy", "default-src 'none'; sandbox");
    reply.header("content-disposition", `${file.shown ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent((kept.name ?? "file").replace(/[\\/\r\n"]|\p{Surrogate}/gu, "_")).replace(/['()*]/g, "_")}`);
    return reply.send(file.bytes);
  });

  app.post("/v1/conversations/open", write, async (request) => {
    const me = person(request);
    const b = bodyOf(request);
    let by: Parameters<ConversationService["open"]>[1];
    if (typeof b.customerId === "string" && UUID.test(b.customerId)) by = { customerId: b.customerId };
    else if (typeof b.orderId === "string" && UUID.test(b.orderId)) by = { orderId: b.orderId };
    else if (typeof b.phone === "string") {
      if (me.phones !== "full") throw new ConversationError("Only those who may see phone numbers can write to one.", 403, "phones-hidden");
      try {
        by = { phone: normalizePhone(b.phone) };
      } catch (error) {
        if (error instanceof InvalidPhoneError) throw new ConversationError("This is not an Egyptian mobile number.", 422, "no-number");
        throw error;
      }
    } else throw bad("Name a customer, an order or a phone.");
    const opened = await conversations.open(me.tenantId, by);
    await recordAudit(request, audit, { action: "conversation.opened", objectType: "conversation", objectId: opened.id, after: { by: Object.keys(by)[0] } });
    return opened;
  });

  const sendingOf = (b: Body) => ({ requestId: requestId(b), seen: place(b.seen), anyway: b.anyway === true });

  app.post("/v1/conversations/:id/messages", write, async (request) => {
    const me = person(request);
    const id = idOf(request);
    const b = bodyOf(request);
    const sent = await conversations.send(me.tenantId, id, me, {
      ...sendingOf(b), ...(typeof b.text === "string" ? { text: b.text } : {}),
      ...(typeof b.template === "string" ? { template: b.template, params: Array.isArray(b.params) ? b.params.map((p) => (typeof p === "string" ? p : "")) : [] } : {}),
    });
    await recordAudit(request, audit, { action: "conversation.message_sent", objectType: "conversation", objectId: id, after: { messageId: sent.id, state: sent.state, kind: sent.kind, errorCode: sent.errorCode } });
    return sent;
  });

  app.post("/v1/conversations/:id/messages/:messageId/retry", write, async (request) => {
    const me = person(request);
    const id = idOf(request);
    const messageId = idOf(request, "messageId");
    const b = bodyOf(request);
    const sent = await conversations.retry(me.tenantId, id, messageId, me, { ...sendingOf(b), notArrived: b.notArrived === true });
    await recordAudit(request, audit, { action: "conversation.message_retried", objectType: "conversation", objectId: id, after: { messageId: sent.id, retryOf: messageId, state: sent.state, saidNotArrived: b.notArrived === true } });
    return sent;
  });

  app.post("/v1/conversations/:id/notes", write, async (request) => {
    const me = person(request);
    const id = idOf(request);
    const b = bodyOf(request);
    const note = await conversations.note(me.tenantId, id, me, { requestId: requestId(b), text: b.text });
    await recordAudit(request, audit, { action: "conversation.note_added", objectType: "conversation", objectId: id, after: { messageId: note.id } });
    return note;
  });

  /** Only moves the mark "somebody looked"; not in the audit trail (see audit-coverage.test.ts). */
  app.post("/v1/conversations/:id/read", write, async (request, reply) => {
    await conversations.markRead(person(request).tenantId, idOf(request), place(bodyOf(request).upTo));
    reply.status(204);
    return null;
  });

  app.post("/v1/conversations/:id/settle", write, async (request, reply) => {
    const me = person(request);
    const id = idOf(request);
    await conversations.settle(me.tenantId, id, place(bodyOf(request).upTo));
    await recordAudit(request, audit, { action: "conversation.settled", objectType: "conversation", objectId: id });
    reply.status(204);
    return null;
  });

  app.post("/v1/conversations/:id/status", write, async (request) => {
    const me = person(request);
    const id = idOf(request);
    const b = bodyOf(request);
    if (b.status !== "open" && b.status !== "closed") throw bad("status must be open or closed.");
    const r = await conversations.setStatus(me.tenantId, id, b.status, b.status === "closed" ? place(b.upTo) : 0);
    await recordAudit(request, audit, { action: "conversation.status_changed", objectType: "conversation", objectId: id, before: { status: r.before }, after: { status: r.status } });
    return { status: r.status };
  });

  app.post("/v1/conversations/:id/assign", write, async (request) => {
    const me = person(request);
    const id = idOf(request);
    const b = bodyOf(request);
    const r = await conversations.assign(me.tenantId, id, uuidOrNull(b.userId, "The person"), uuidOrNull(b.from ?? null, "The person before"));
    await recordAudit(request, audit, { action: "conversation.assigned", objectType: "conversation", objectId: id, before: { assignedTo: r.from }, after: { assignedTo: r.to } });
    return { assignedTo: r.to };
  });

  app.post("/v1/conversations/:id/customer", write, async (request) => {
    const me = person(request);
    const id = idOf(request);
    const r = await conversations.link(me.tenantId, id, uuidOrNull(bodyOf(request).customerId, "The customer"));
    await recordAudit(request, audit, { action: "conversation.customer_linked", objectType: "conversation", objectId: id, before: { customerId: r.from }, after: { customerId: r.to } });
    return { customerId: r.to };
  });

  app.post("/v1/conversations/:id/ticket", write, async (request, reply) => {
    const me = person(request);
    const id = idOf(request);
    const b = bodyOf(request);
    const subject = cleanText(b.subject, 200);
    if (!subject) throw bad("A ticket needs a subject of up to 200 characters.");
    if (!(TICKET_TYPES as readonly unknown[]).includes(b.type)) throw bad(`type must be one of: ${TICKET_TYPES.join(", ")}.`);
    const body = cleanText(b.body, 4000);
    const t = await conversations.ticket(me.tenantId, id, { requestId: requestId(b), type: b.type as string, subject, ...(body ? { body } : {}) });
    if (!t.already) await recordAudit(request, audit, { action: "ticket.created", objectType: "ticket", objectId: t.id, after: { conversationId: id, type: t.type, priority: t.priority, orderId: t.orderId } });
    reply.status(t.already ? 200 : 201);
    return { id: t.id };
  });
}
