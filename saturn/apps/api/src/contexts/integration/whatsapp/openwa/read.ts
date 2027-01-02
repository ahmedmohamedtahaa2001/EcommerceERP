import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import type { InboundMessage, MessageKind } from "../../connections/threads";
import { noNews, type ProviderNews } from "../types";

export type Json = Record<string, unknown>;
export const object = (v: unknown): Json => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {});
/** Postgres takes no zero character and no half emoji. */
const words = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const clean = v.replaceAll("\u0000", "").slice(0, max).replace(/\p{Surrogate}/gu, "").trim();
  return clean === "" ? null : clean;
};
const messageId = (v: unknown): string | null => (typeof v === "string" && v !== "" && v.length <= 300 && !/\p{Cc}/u.test(v) ? v : null);

/** OpenWA signs the body as it is sent: `sha256=<hex HMAC>`. Without a secret it does not sign, and then nothing is believed. */
export function verifyOpenWaSignature(rawBody: string | undefined, header: unknown, secret: string | undefined): boolean {
  if (!rawBody || typeof header !== "string" || !secret || !header.startsWith("sha256=")) return false;
  const expected = Buffer.from(createHmac("sha256", secret).update(rawBody, "utf8").digest("hex"));
  const given = Buffer.from(header.slice(7));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** The key inside the signed body: the same on every try, unlike the delivery id; the headers are not signed. */
export function openWaDeliveryKey(rawBody: string, body: unknown): string {
  const key = object(body).idempotencyKey;
  return `openwa:${typeof key === "string" && key !== "" && key.length <= 400 && !/\p{Cc}/u.test(key) ? key : createHash("sha256").update(rawBody).digest("hex")}`;
}

/** Files come inside the webhook, and a login code is as good as a password: neither is stored. */
export function trimOpenWa(body: unknown): unknown {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (typeof v !== "object" || v === null) return v;
    const file = typeof (v as Json).mimetype === "string" && "data" in v;
    return Object.fromEntries(Object.entries(v).flatMap(([k, x]) => (file && k === "data" ? [["omitted", true]] : k === "omitted" && file ? [] : [[k, walk(x)]])));
  };
  const out = walk(body);
  const event = object(out);
  if (event.event !== "session.qr") return out;
  const { qr: _code, ...data } = object(event.data);
  return { ...event, data };
}

const PERSON = /^(\d{5,20})(?::\d+)?@(c\.us|s\.whatsapp\.net|lid)$/;
export const isPerson = (jid: unknown): boolean => typeof jid === "string" && PERSON.test(jid);
/** `<digits>@lid` is a privacy number of WhatsApp's, not a phone. */
export const isPrivateId = (jid: unknown): jid is string => typeof jid === "string" && isPerson(jid) && jid.endsWith("@lid");
const phoneFrom = (digits: unknown): string | null => (typeof digits === "string" && /^[1-9]\d{5,14}$/.test(digits) ? `+${digits}` : null);

const FILE_ID = /^openwa:(\d{5,20}@(?:c\.us|s\.whatsapp\.net|lid))\/([A-Za-z0-9][A-Za-z0-9_.@:-]*)$/;
/** Names a file so that it can be fetched later: OpenWA finds it by chat and message. Null: not one we could ask for. */
function fileId(chat: unknown, message: string): string | null {
  const id = `openwa:${String(chat)}/${message}`;
  return id.length <= 200 && FILE_ID.test(id) ? id : null;
}
export function partsOfFileId(id: string): { chat: string; message: string } | null {
  const m = id.length <= 200 ? FILE_ID.exec(id) : null;
  return m ? { chat: m[1]!, message: m[2]! } : null;
}

const KINDS: Record<string, MessageKind> = {
  image: "image", video: "video", audio: "audio", voice: "audio", document: "document", sticker: "sticker", location: "location", contact: "contacts",
};
const FILES = new Set<MessageKind>(["image", "video", "audio", "document", "sticker"]);

/** Names and numbers of the shared contact cards; the cards themselves say much more than a thread needs. */
const cards = (v: unknown): string | null =>
  words((words(v, 20_000) ?? "").split(/\r?\n/).flatMap((line) => /^(?:item\d+\.)?(?:FN|TEL)(?:;[^:]*)?:(.+)$/i.exec(line)?.[1]?.trim() ?? []).join("\n"), 2000);

const place = (v: unknown): string | null => {
  const p = object(v);
  if (typeof p.latitude !== "number" || typeof p.longitude !== "number") return null;
  return [words(p.description, 200), words(p.address, 400), `${p.latitude},${p.longitude}`].filter(Boolean).join("\n");
};

/** One message as OpenWA tells it, when a customer wrote it to this number: no groups, no status posts, nothing of our own. */
function inbound(m: Json, now: Date): InboundMessage | null {
  const id = messageId(m.id);
  // A picture in better quality comes as a second message; the first one is kept.
  if (!id || m.fromMe === true || m.kind !== "individual" || m.isStatusBroadcast === true || m.type === "revoked" || typeof m.hdCopyOf === "string") return null;
  const from = typeof m.from === "string" ? PERSON.exec(m.from) : null;
  if (!from) return null;
  const hidden = from[2] === "lid" || m.isLidSender === true;
  const phone = phoneFrom(hidden ? m.senderPhone : from[1]);
  const type = typeof m.type === "string" ? m.type : "";
  const tapped = words(object(m.button).text, 4000);
  const typed = type === "text" ? words(m.body, 8000) : null;
  const kind = tapped !== null ? "button" : typed !== null ? "text" : Object.hasOwn(KINDS, type) ? KINDS[type]! : "other";
  const media = object(m.media);
  const file = FILES.has(kind) ? fileId(m.chatId, id) : null;
  const contact = object(m.contact);
  const seconds = Number(m.timestamp);
  const at = seconds > 0 && seconds < 1e11 ? new Date(seconds * 1000) : now;
  return {
    messageId: id, phone, userId: hidden ? `${from[1]}@lid` : null, name: words(contact.pushName, 200) ?? words(contact.name, 200), kind,
    text: tapped ?? typed ?? (kind === "location" ? place(m.location) : kind === "contacts" ? cards(m.body) : words(m.body, 4000)),
    file: file ? { id: file, mime: words(media.mimetype, 100), name: words(media.filename, 200) } : null,
    answersTo: messageId(object(m.quotedMessage).id),
    // Never later than now: a wrong clock must not hide that the customer waits.
    at: at > now ? now : at,
    reading: phone !== null && (tapped !== null || typed !== null),
  };
}

/** Adds one message to the news. The webhook and the look at what was missed both come through here. */
export function addMessage(news: ProviderNews, message: Json, now: Date): void {
  const m = inbound(message, now);
  if (!m) return;
  news.messages.push(m);
  if (!m.phone) news.withoutNumber.push({ messageId: m.messageId, userId: m.userId, text: m.text });
  else if (m.reading && m.text !== null) {
    news.answers.push({ from: m.phone.slice(1), text: m.text, messageId: m.messageId, ...(m.answersTo ? { answersTo: m.answersTo } : {}) });
  }
}

/** What became of a message of ours. OpenWA never says why one failed. */
export function addReport(news: ProviderNews, id: unknown, status: unknown, chat: unknown): void {
  const message = messageId(id);
  // Groups get reports too, for what people write there on the phone.
  if (!message || (typeof chat === "string" && !isPerson(chat))) return;
  if (status === "sent" || status === "delivered" || status === "read") news.reports.push({ messageId: message, status, errorCode: null, errorDetail: null });
  else if (status === "failed") news.reports.push({ messageId: message, status, errorCode: "openwa-failed", errorDetail: null });
}

/** The phone was unlinked. Every other interruption is repaired by the gateway itself. */
const UNLINKED = /^(logout|logged out|unpaired|unpaired_idle|saved session could not be restored)/i;

function accountProblem(event: unknown, data: Json): string | null {
  if (event === "session.disconnected" && typeof data.reason === "string" && UNLINKED.test(data.reason)) {
    return "The phone was unlinked from OpenWA. Nothing is sent or received until somebody scans the code again.";
  }
  if (event !== "session.restriction" || data.active !== true) return null;
  return data.kind === "passkey_required"
    ? "WhatsApp asks for a passkey before this phone can be linked to OpenWA."
    : `WhatsApp restricted this number (${words(data.kind, 60) ?? "no reason given"}).`;
}

/** A webhook of OpenWA in SATURN's own shape. Pure. */
export function readOpenWaWebhook(body: unknown, sessionId: string | undefined, now: Date): ProviderNews {
  const news = noNews();
  const { event, sessionId: session, data: raw } = object(body);
  if (typeof event !== "string" || typeof session !== "string") return news;
  if (session !== sessionId) return { ...news, foreign: 1 };
  const data = object(raw);
  if (event === "message.received") addMessage(news, data, now);
  else if (event === "message.ack" || event === "message.failed") addReport(news, data.id ?? data.messageId, data.status, data.chatId);
  else if (event.startsWith("session.")) {
    news.lookAgain = true;
    news.accountProblem = accountProblem(event, data);
  }
  return news;
}

/** A stored message of `GET /messages` in the shape of the webhook. Its `waMessageId` is the webhook's `data.id`. */
export function messageOfRow(row: Json, senderPhone: string | null): Json {
  const more = object(row.metadata);
  return {
    id: row.waMessageId, from: row.from, chatId: row.chatId, body: row.body, type: row.type, timestamp: row.timestamp,
    fromMe: row.direction !== "incoming", kind: isPerson(row.chatId) ? "individual" : "other",
    senderPhone, contact: { pushName: row.chatName }, media: more.media, quotedMessage: more.quotedMessage, hdCopyOf: more.hdCopyOf,
  };
}
