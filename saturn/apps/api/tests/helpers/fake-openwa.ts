import { createHmac, randomUUID } from "node:crypto";

import type { ProviderFetch } from "../../src/contexts/integration/connections/providers";

/**
 * An OpenWA gateway in memory, written after its source (v0.43.1) and never
 * compared with a running one. It is a `ProviderFetch`, not a server: no
 * port, no network. What matters is true to the source: 201 with a message
 * number, the Idempotency-Key kept per session and API key, the two kinds of
 * 409 and 429, and how webhooks are signed.
 */
export interface SentMessage { messageId: string; chatId: string; route: string; body: Record<string, unknown>; key: string | null }

export type Failure =
  /** The message goes out, and then no answer comes. */
  | "timeout-after-sending"
  /** Nothing arrives at the gateway. */
  | "not-connected"
  /** WhatsApp Web failed inside: it may be out. Here it is. */
  | "error-after-sending"
  /** Out, but the gateway could not read its number. */
  | "no-id"
  /** Any other answer; nothing is sent. */
  | { status: number; body?: Record<string, unknown> | string };

type Json = Record<string, unknown>;
interface Kept { state: "done" | "unknown"; request: string; answer: Json }

const NAMES: Record<number, string> = { 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 409: "Conflict", 422: "Unprocessable Entity", 429: "Too Many Requests", 500: "Internal Server Error", 503: "Service Unavailable" };

export function fakeOpenWa(options: { baseUrl: string; apiKey: string; sessionId: string; webhookSecret: string; version?: string }) {
  const { baseUrl, apiKey, sessionId, webhookSecret } = options;
  const session: Json = {
    id: sessionId, name: "shop", status: "ready", phone: "201000000001", pushName: "Shop", engineLoaded: true, restriction: null, lastError: null,
  };
  const sent: SentMessage[] = [];
  const requests: { method: string; path: string; headers: Headers; init: RequestInit; timeoutMs: number | undefined }[] = [];
  const failures: Failure[] = [];
  const keys = new Map<string, Kept>();
  const state = { version: options.version ?? "0.43.1" as string | null, webhooks: [] as Json[], messages: [] as Json[], phones: {} as Record<string, string>, qr: null as string | null };
  /** Files by "chat/message". `stored` ones are served at once, the others only after a POST asked WhatsApp again. */
  const files = new Map<string, { bytes: Uint8Array; mime: string; stored: boolean }>();

  const answer = (status: number, body: unknown) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const refuse = (status: number, message: string, more: Json = {}) => answer(status, { statusCode: status, message, error: NAMES[status] ?? "Error", ...more });

  function send(route: string, body: Json, key: string | null): Response {
    const slot = key && `${sessionId}|${apiKey}|${key}`;
    const request = JSON.stringify([route, body]);
    const kept = slot ? keys.get(slot) : undefined;
    if (kept) {
      if (kept.request !== request) return refuse(422, "This Idempotency-Key was already used for a different request. Use a new key.", { code: "IDEMPOTENCY_KEY_REUSED" });
      if (kept.state === "unknown") {
        return refuse(409, "An earlier request with this Idempotency-Key failed and the message may have been sent. Check the chat; to send again, use a new key.", { code: "IDEMPOTENCY_OUTCOME_UNKNOWN" });
      }
      return answer(201, kept.answer);
    }
    const failure = failures.shift();
    if (failure === "not-connected") throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    if (typeof failure === "object") return answer(failure.status, failure.body ?? "");
    if (!session.engineLoaded) return refuse(400, `Session '${sessionId}' is not active. Start the session first.`);
    if (session.status !== "ready") return refuse(409, "Session is not connected. The WhatsApp client is not ready.");
    const chatId = String(body.chatId);
    const messageId = `true_${chatId}_3EB0${randomUUID().replaceAll("-", "").slice(0, 16).toUpperCase()}`;
    sent.push({ messageId, chatId, route, body, key });
    const done = { messageId: failure === "no-id" ? "" : messageId, timestamp: Math.floor(Date.now() / 1000) };
    if (slot) keys.set(slot, { state: failure === "error-after-sending" ? "unknown" : "done", request, answer: done });
    if (failure === "timeout-after-sending") throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    if (failure === "error-after-sending") return refuse(500, "WhatsApp Web rejected the operation: Error", { code: "ENGINE_PAGE_ERROR" });
    return answer(201, done);
  }

  function list(query: URLSearchParams): Response {
    const since = Number(query.get("since") ?? 0) / 1000;
    const all = state.messages
      .filter((m) => m.direction === query.get("direction") && Number(m.timestamp) >= since)
      .sort((a, b) => Number(b.timestamp) - Number(a.timestamp));
    const after = query.get("after");
    const from = after ? all.findIndex((m) => m.id === after) + 1 : 0;
    if (after && from === 0) return refuse(400, "Unknown cursor for this message selection");
    return answer(200, { messages: all.slice(from, from + Number(query.get("limit") ?? 50)), total: all.length, unknownTimestampTotal: 0 });
  }

  const fetch: ProviderFetch = async (address, init = {}, timeoutMs) => {
    const url = new URL(address);
    if (!address.startsWith(`${baseUrl}/api/`)) throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } });
    const path = address.slice(`${baseUrl}/api`.length).split("?")[0]!;
    const method = init.method ?? "GET";
    const headers = new Headers(init.headers);
    requests.push({ method, path, headers, init, timeoutMs });
    const allowed = headers.get("x-api-key") === apiKey;
    if (path === "/health") return answer(200, { status: "ok", timestamp: new Date().toISOString(), ...(allowed && state.version ? { version: state.version } : {}) });
    if (!allowed) return refuse(401, "Invalid API key");
    const [, root, id, ...rest] = path.split("/").map(decodeURIComponent);
    if (root !== "sessions") return refuse(404, `Cannot ${method} /api${path}`);
    if (id !== sessionId) return refuse(404, `Session with id '${id}' not found`);
    const [what, one, two, three] = rest;
    if (!what) return answer(200, session);
    if (what === "start") {
      if (session.engineLoaded) return refuse(400, "Session is already started");
      Object.assign(session, { engineLoaded: true, status: "initializing" });
      return answer(200, session);
    }
    if (what === "stop") {
      Object.assign(session, { engineLoaded: false, status: "disconnected" });
      return answer(200, session);
    }
    if (what === "qr") return state.qr ? answer(200, { qrCode: state.qr, status: "qr_ready" }) : refuse(400, "QR code is not ready yet. Please wait...");
    if (what === "webhooks") return answer(200, state.webhooks);
    if (what === "contacts") return answer(200, { contactId: one, phone: state.phones[String(one)] ?? null });
    if (what === "messages" && !one) return list(url.searchParams);
    if (what === "messages" && three === "media") {
      const file = files.get(`${one}/${two}`);
      if (method === "POST") {
        if (!file) return refuse(404, "WhatsApp no longer has this file", { code: "MEDIA_GONE" });
        file.stored = true;
        return answer(200, { mimetype: file.mime, fetched: true });
      }
      return file?.stored ? new Response(Buffer.from(file.bytes), { headers: { "content-type": file.mime } }) : refuse(404, "No media stored for this message");
    }
    if (what === "messages" && method === "POST" && one?.startsWith("send-")) {
      return send(one, JSON.parse(String(init.body)) as Json, headers.get("idempotency-key"));
    }
    return refuse(404, `Cannot ${method} /api${path}`);
  };

  return {
    fetch, sent, requests, session, state, files,
    /** Each one is used up by the next send that is not a repetition. */
    failNext: (...next: Failure[]) => void failures.push(...next),
    setStatus: (status: string, more: Json = {}) =>
      void Object.assign(session, { status, engineLoaded: !["created", "failed"].includes(status), ...more }),
    /** A webhook as the gateway posts it. `payload` is the raw body: signed, so it must arrive unchanged. */
    signed(event: string, data: Json, more: { sessionId?: string; secret?: string; idempotencyKey?: string } = {}): { payload: string; headers: Record<string, string> } {
      const idempotencyKey = more.idempotencyKey ?? `${event}_${more.sessionId ?? sessionId}_${String(data.id ?? randomUUID())}_${String(data.status ?? "")}_hook`;
      const deliveryId = `dlv_${randomUUID()}`;
      const payload = JSON.stringify({ event, timestamp: new Date().toISOString(), sessionId: more.sessionId ?? sessionId, idempotencyKey, deliveryId, data });
      return {
        payload,
        headers: {
          "content-type": "application/json", "user-agent": "OpenWA-Webhook/1.0.0", "x-openwa-event": event,
          "x-openwa-idempotency-key": idempotencyKey, "x-openwa-delivery-id": deliveryId, "x-openwa-retry-count": "0",
          "x-openwa-signature": `sha256=${createHmac("sha256", more.secret ?? webhookSecret).update(payload).digest("hex")}`,
        },
      };
    },
  };
}

/** `data` of a `message.received` from a customer. */
export function customerMessage(phone: string, body: string, more: Json = {}): Json {
  const chat = `${phone.replace(/\D/g, "")}@c.us`;
  return {
    id: `false_${chat}_${randomUUID().replaceAll("-", "").slice(0, 20).toUpperCase()}`, from: chat, to: "201000000001@c.us", chatId: chat, body, type: "text",
    timestamp: Math.floor(Date.now() / 1000), fromMe: false, isGroup: false, kind: "individual", contact: { id: chat, pushName: "Mona" }, ...more,
  };
}

/** A row of `GET /messages`. */
export function storedMessage(id: string, more: Json = {}): Json {
  return {
    id: randomUUID(), waMessageId: id, chatId: "201012345678@c.us", chatName: "Mona", author: null, from: "201012345678@c.us", to: "201000000001@c.us", body: "hello",
    type: "text", direction: "incoming", timestamp: Math.floor(Date.now() / 1000), metadata: null, status: "sent", createdAt: new Date().toISOString(), ...more,
  };
}
