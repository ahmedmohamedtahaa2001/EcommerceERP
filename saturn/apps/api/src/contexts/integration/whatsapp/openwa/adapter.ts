import { createHash } from "node:crypto";

import type { Resolve } from "../../../../infrastructure/net/public-url";
import { FileError, fileFailed, fileGone, readFile, tooLarge } from "../../connections/files";
import { defaultProviderFetch, type ProviderFetch } from "../../connections/providers";
import { redactSecrets } from "../../connections/vault";
import { MessagingError, noAnswer } from "../errors";
import { type Capabilities, type ConnectionHealth, type Content, type CustomerFile, type LiveState, noNews, type ProviderAccount, type WhatsAppAdapter } from "../types";
import { assertGateway, GatewayAddressError, internalOrigins } from "./address";
import { openWaFailure, openWaWords } from "./errors";
import { addMessage, addReport, isPrivateId, type Json, messageOfRow, object, openWaDeliveryKey, partsOfFileId, readOpenWaWebhook, trimOpenWa, verifyOpenWaSignature } from "./read";

/** Read in OpenWA's source, v0.43.1 (docs/integrations/openwa.md). */
export const OPENWA_CAPABILITIES: Capabilities = {
  // It has "templates", but they are only stored texts; buttons and lists have no endpoint.
  templates: false, choices: false, freeWindowHours: null,
  safeRepeat: true, session: true, media: ["image", "video", "audio", "document"], maxText: 4096, maxCaption: 1024, gapMs: 2000,
};

/** Older ones answered "sent" for messages WhatsApp had refused. */
const OLDEST = [0, 42, 0] as const;
const TEXT_MS = 60_000;
const MEDIA_MS = 120_000;
const PAGE = 50;
/** One answer, and all pages of one look: the gateway is somebody else's server, and ours has other work. */
const MAX_JSON = 4 * 1024 * 1024;
const MAX_LOOK = 10 * 1024 * 1024;
/** It takes 10 requests a second for one route. */
const PAGE_GAP_MS = 150;
/** With the other direction this stays below the gateway's own limit of 100 a minute. */
const PAGES = 40;
/** Each costs a request, and most of these people were asked about before. */
const MAX_LOOKUPS = 10;

const text = (v: unknown): string => (typeof v === "string" ? v : "");
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function tooOld(version: string): boolean | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  const i = OLDEST.findIndex((min, at) => parts[at] !== min);
  return i >= 0 && parts[i]! < OLDEST[i]!;
}

/** The route and the words of one message. An unknown field would be refused. */
function requestOf(content: Content): { route: string; body: Json } {
  if (content.kind === "text") return { route: "send-text", body: { text: content.text } };
  if (content.kind !== "media") throw new MessagingError("OpenWA can't send templates, buttons or lists.", "refused", "not-supported");
  return {
    route: `send-${content.media}`,
    body: {
      url: content.url,
      // A voice or sound file takes no words.
      ...(content.caption && content.media !== "audio" ? { caption: content.caption } : {}),
      ...(content.filename && content.media === "document" ? { filename: content.filename } : {}),
    },
  };
}

/** What a session says about itself. `disconnected` is both "trying again" and "switched off". */
function stateOf(session: Json): { state: LiveState; problems: string[] } {
  const kind = text(object(session.restriction).kind);
  if (kind === "passkey_required") return { state: "needs_login", problems: ["passkey_required"] };
  if (kind) return { state: "blocked", problems: ["restricted"] };
  switch (session.status) {
    case "ready": return { state: "ready", problems: [] };
    case "qr_ready": return { state: "needs_login", problems: [] };
    case "action_required": return { state: "needs_login", problems: ["action_required"] };
    case "disconnected": return { state: session.engineLoaded === true ? "connecting" : "stopped", problems: [] };
    case "failed": return { state: "stopped", problems: ["session_failed"] };
    case "created": return { state: "stopped", problems: [] };
    default: return { state: "connecting", problems: [] };
  }
}

export function openWaAdapter(deps: { fetch?: ProviderFetch; resolve?: Resolve; internal?: string[]; sleep?: (ms: number) => Promise<void> } = {}): WhatsAppAdapter {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const fetcher = deps.fetch ?? defaultProviderFetch;

  /** One request to the gateway, its address checked each time. The key never follows a redirect elsewhere. */
  const request = async (a: ProviderAccount, path: string, init: RequestInit = {}, timeoutMs?: number): Promise<Response> => {
    const base = await assertGateway(a.config.base_url ?? "", { internal: deps.internal ?? internalOrigins(), ...(deps.resolve ? { resolve: deps.resolve } : {}) });
    return fetcher(`${base}/api${path}`, { ...init, headers: { ...(init.headers as Record<string, string>), "x-api-key": a.secrets.api_key ?? "" }, redirect: "error" }, timeoutMs);
  };
  const failed = (a: ProviderAccount, words: string, failure: MessagingError["failure"], code: string | null) =>
    new MessagingError(redactSecrets(words, a.secrets).slice(0, 400), failure, code);
  const sessionPath = (a: ProviderAccount): string => {
    const id = a.config.session_id ?? "";
    if (!UUID.test(id)) throw new MessagingError("OpenWA's session ID is not right. It looks like 0a941dac-a965-45e7-b318-74ae8be134f0.", "account", "bad-session-id");
    return `/sessions/${id}`;
  };
  const json = async (res: Response): Promise<unknown> => {
    try {
      // Read with a limit: the gateway is somebody else's server.
      return JSON.parse((await readFile(res, MAX_JSON)).bytes.toString("utf8"));
    } catch {
      return null;
    }
  };

  /** A request whose failure says whether trying again is safe. */
  const call = async (a: ProviderAccount, path: string, init?: RequestInit, timeoutMs?: number): Promise<unknown> => {
    let res: Response;
    try {
      res = await request(a, path, init, timeoutMs);
    } catch (error) {
      if (error instanceof GatewayAddressError) throw failed(a, `OpenWA's address can't be used: ${error.message}`, error.unresolved ? "temporary" : "account", "address-refused");
      // The gateway itself never redirects: something else answered, and nothing was sent.
      if (/redirect/i.test(String((error as { cause?: unknown }).cause))) throw failed(a, "OpenWA's address leads somewhere else. Enter the final address.", "account", "redirected");
      const none = noAnswer(error);
      throw failed(a, `OpenWA did not answer: ${none.text}`, none.failure, none.code);
    }
    const body = await json(res);
    if (!res.ok) {
      const { failure, code } = openWaFailure(res.status, object(body));
      throw failed(a, `OpenWA ${failure === "uncertain" ? "gave no clear answer" : "refused"}: ${openWaWords(object(body)) || `HTTP ${res.status}`}`, failure, code);
    }
    if (body === null) throw failed(a, "OpenWA gave an answer that can't be read.", "uncertain", "unreadable");
    return body;
  };

  /** One direction of the stored messages since then, oldest first. */
  const stored = async (a: ProviderAccount, direction: "incoming" | "outgoing", since: Date): Promise<{ rows: Json[]; cut: boolean }> => {
    const rows: Json[] = [];
    let cut = true;
    let size = 0;
    for (let page = 0; page < PAGES; page++) {
      const after = text(rows.at(-1)?.id);
      const query = new URLSearchParams({ direction, since: String(Math.max(0, since.getTime())), inlineMedia: "false", limit: String(PAGE), ...(after ? { after } : {}) });
      if (page > 0) await sleep(PAGE_GAP_MS);
      const read = () => call(a, `${sessionPath(a)}/messages?${query}`, {}, 30_000);
      // Too fast: what was read already is not thrown away for that.
      const answer = await read().catch(async (error: unknown) => {
        if (!(error instanceof MessagingError && error.providerCode === "429")) throw error;
        await sleep(1_500);
        return read();
      });
      const list = object(answer).messages;
      if (!Array.isArray(list)) throw failed(a, "OpenWA gave a message list that can't be read.", "temporary", "unreadable");
      if (list.length > PAGE) throw failed(a, "OpenWA gave more messages than were asked for.", "temporary", "unreadable");
      size += JSON.stringify(list).length;
      if (size > MAX_LOOK) break;
      rows.push(...list.map(object));
      if (list.length < PAGE || !text(rows.at(-1)?.id)) { cut = false; break; }
    }
    return { rows: rows.reverse(), cut };
  };

  /** A stored message does not keep the phone behind a privacy number, as the webhook does; the gateway may know it. */
  const phonesOf = async (a: ProviderAccount, rows: Json[]): Promise<Map<string, string>> => {
    const phones = new Map<string, string>();
    for (const id of [...new Set(rows.map((r) => r.from).filter(isPrivateId))].slice(0, MAX_LOOKUPS)) {
      const phone = text(object(await call(a, `${sessionPath(a)}/contacts/${encodeURIComponent(id)}/phone`).catch(() => null)).phone);
      if (phone) phones.set(id, phone);
    }
    return phones;
  };

  /** Whether anything the customers write would reach this connection. Null: this key may not look. */
  const hearsUs = async (a: ProviderAccount): Promise<boolean | null> => {
    const res = await request(a, `${sessionPath(a)}/webhooks`);
    const list = res.ok ? await json(res) : null;
    if (!Array.isArray(list)) return null;
    return list.map(object).some((w) => {
      const events = Array.isArray(w.events) ? w.events : [];
      return w.active === true && text(w.url).includes(`/v1/webhooks/connections/${a.connectionId}`) &&
        (events.includes("*") || (events.includes("message.received") && events.includes("message.ack")));
    });
  };

  return {
    id: "whatsapp_openwa",
    name: "OpenWA",
    capabilities: OPENWA_CAPABILITIES,

    async send(account, m) {
      const { route, body } = requestOf(m.content);
      const digits = m.to.replace(/\D/g, "");
      if (!/^[1-9]\d{5,14}$/.test(digits)) throw new MessagingError("This is not a phone number WhatsApp can reach.", "refused", "bad-number");
      // Only visible ASCII is taken; any other key is named by its hash, the same one each time.
      const key = m.key && (/^[\x21-\x7e]{1,255}$/.test(m.key) ? m.key : createHash("sha256").update(m.key).digest("hex"));
      const answer = object(await call(account, `${sessionPath(account)}/messages/${route}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(key ? { "idempotency-key": key } : {}) },
        body: JSON.stringify({ chatId: `${digits}@c.us`, ...body, ...(m.replyTo ? { quotedMessageId: m.replyTo } : {}) }),
      }, m.content.kind === "text" ? TEXT_MS : MEDIA_MS));
      const messageId = text(answer.messageId);
      // OpenWA answers this way when the message went out but its number could not be read.
      if (!messageId) throw new MessagingError("OpenWA answered without a message number.", "uncertain", "no-message-id");
      return { messageId };
    },

    async health(account): Promise<ConnectionHealth> {
      const facts: Record<string, string> = {};
      let identity: string | null = null;
      const result = (state: LiveState, problems: string[], detail = ""): ConnectionHealth =>
        ({ state, problems, identity, facts, detail: detail ? redactSecrets(detail, account.secrets).slice(0, 300) : null });
      try {
        const alive = await request(account, "/health");
        const about = object(await json(alive));
        if (!alive.ok || about.status !== "ok") return result("unreachable", ["no_answer"], alive.ok ? "This address does not answer like OpenWA." : `HTTP ${alive.status}`);
        const version = text(about.version);
        if (version) facts.version = version.slice(0, 40);
        if (!UUID.test(account.config.session_id ?? "")) return result("misconfigured", ["session_unknown"]);

        const res = await request(account, sessionPath(account));
        const session = object(await json(res));
        const words = openWaWords(session) || `HTTP ${res.status}`;
        if (res.status === 401 || res.status === 403) return result("misconfigured", ["key_refused"], words);
        if (res.status === 404) return result("misconfigured", ["session_unknown"], words);
        if (res.status === 429) return result("connecting", ["rate_limited"], words);
        if (!res.ok || !text(session.status)) return result("unreachable", ["no_answer"], words);

        const phone = text(session.phone).replace(/\D/g, "");
        identity = [text(session.pushName), phone && `+${phone}`].filter(Boolean).join(" · ") || null;
        facts.status = text(session.status).slice(0, 40);
        const restriction = text(object(session.restriction).kind);
        if (restriction) facts.restriction = restriction.slice(0, 40);
        const old = tooOld(version);
        if (old !== false) return result("misconfigured", [old ? "version_too_old" : "version_unknown"]);

        const { state, problems } = stateOf(session);
        if (state === "ready" && (await hearsUs(account).catch(() => null)) === false) return result("limited", ["no_webhook"]);
        return result(state, problems, text(session.lastError));
      } catch (error) {
        const refused = error instanceof GatewayAddressError && !error.unresolved;
        return result(refused ? "misconfigured" : "unreachable", [refused ? "address_refused" : "no_answer"], (error as Error).message);
      }
    },

    verifyWebhook: (rawBody, headers, account) => verifyOpenWaSignature(rawBody, headers["x-openwa-signature"], account.secrets.webhook_secret),
    deliveryKey: openWaDeliveryKey,
    trim: trimOpenWa,
    read: (body, account, now) => readOpenWaWebhook(body, account.config.session_id, now),

    async file(account, id): Promise<CustomerFile> {
      const parts = partsOfFileId(id);
      if (!parts) throw fileGone();
      try {
        const path = `${sessionPath(account)}/messages/${encodeURIComponent(parts.chat)}/${encodeURIComponent(parts.message)}/media`;
        let res = await request(account, path, {}, TEXT_MS);
        if (res.status === 404) {
          // Large files are not kept by the gateway: it can fetch this one from WhatsApp again.
          const again = await request(account, path, { method: "POST" }, MEDIA_MS);
          if (again.status === 413) throw tooLarge();
          // Not ready is a 400 too, and that one passes.
          if ([400, 404, 422].includes(again.status) && !/is not active/i.test(openWaWords(object(await json(again))))) throw fileGone();
          if (!again.ok) throw fileFailed();
          res = await request(account, path, {}, TEXT_MS);
          if (res.status === 404) throw fileGone();
        }
        if (!res.ok) throw fileFailed();
        return await readFile(res);
      } catch (error) {
        throw error instanceof FileError ? error : fileFailed();
      }
    },

    async catchUp(account, since, now) {
      const news = noNews();
      const { rows: incoming, cut } = await stored(account, "incoming", since);
      if (cut) news.cutShort = true;
      const phones = await phonesOf(account, incoming);
      for (const row of incoming) addMessage(news, messageOfRow(row, phones.get(text(row.from)) ?? null), now);
      for (const row of (await stored(account, "outgoing", since)).rows) {
        // Given up by the gateway after an hour without an answer: that proves nothing.
        if (object(row.metadata).reapedAt === undefined) addReport(news, row.waMessageId, row.status, row.chatId);
      }
      return news;
    },

    session: {
      async start(account) {
        try {
          await call(account, `${sessionPath(account)}/start`, { method: "POST" }, TEXT_MS);
        } catch (error) {
          if (!(error instanceof MessagingError && error.providerCode === "400" && /already started/i.test(error.message))) throw error;
        }
      },
      async stop(account) {
        await call(account, `${sessionPath(account)}/stop`, { method: "POST" }, TEXT_MS);
      },
      async qr(account) {
        try {
          const code = text(object(await call(account, `${sessionPath(account)}/qr`)).qrCode);
          // It goes into a picture on the screen: nothing but a picture may pass.
          return /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(code) ? code : null;
        } catch (error) {
          if (error instanceof MessagingError && error.providerCode === "400") return null;
          throw error;
        }
      },
    },
  };
}
