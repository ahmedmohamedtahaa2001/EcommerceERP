/** Rules of a conversation with a customer. No database, no HTTP. */

export class ConversationError extends Error {
  constructor(message: string, readonly statusCode: number, readonly code: string) {
    super(message);
    this.name = "ConversationError";
  }
}
export const notFound = () => new ConversationError("Conversation not found.", 404, "not-found");

export const VIEWS = ["all", "waiting", "unread", "mine", "unassigned", "closed"] as const;
export type View = (typeof VIEWS)[number];
export const MAX_TEXT = 4096;
/** WhatsApp takes free words only this long after the customer's last message. */
export const WINDOW_HOURS = 24;
/** A little earlier than WhatsApp, so a message on its way does not arrive too late. */
const MARGIN_MS = 60_000;

/** Until when free words may be sent; null: only an approved template. */
export function windowUntil(lastInboundAt: Date | null, now: Date): Date | null {
  if (!lastInboundAt) return null;
  const until = new Date(lastInboundAt.getTime() + WINDOW_HOURS * 3_600_000 - MARGIN_MS);
  return until > now ? until : null;
}

export interface SendableTemplate { name: string; category: string | null; body: string; values: number }

/** WhatsApp refuses line breaks and long gaps inside a value. */
export const cleanParam = (v: string): string => v.replaceAll("\u0000", "").replace(/\p{Surrogate}/gu, "").replace(/\s+/g, " ").trim();

/** The template's words with its values in place; null when they do not fit. */
export function templateWords(t: Pick<SendableTemplate, "body" | "values">, params: readonly string[]): string | null {
  if (params.length !== t.values || params.some((p) => p === "" || p.length > 1000)) return null;
  return t.body.replace(/\{\{\s*(\d+)\s*\}\}/g, (_, n: string) => params[Number(n) - 1] ?? "");
}

export type OwnState = "sending" | "accepted" | "failed" | "uncertain";
export type MessageState = OwnState | "sent" | "delivered" | "read";
/** What became of a message: our part, then the provider's word, which comes later and counts more. */
export const stateOf = (own: OwnState, provider: string | null): MessageState =>
  own === "accepted" && provider ? (provider as MessageState) : own;

const DIGITS = "0-9٠-٩۰-۹";
/** The beginning of a text. A number that would be cut in two is left out: half a number can't be recognised, so it could not be hidden. */
export function shorten(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max).replace(new RegExp(`[+(]*[${DIGITS}][${DIGITS}\\s.()/_+\u200e\u200f-]*$`), "");
}
/** A shared contact is all numbers, of any country: nothing that looks like one stays. */
export const hideNumbers = (text: string): string => text.replace(new RegExp(`(?:[${DIGITS}][\\s.()/_-]{0,3}){8,}`, "g"), "••• ");
/** A name without its digits, for searches by who may not see numbers. */
export const withoutDigits = (text: string): string => text.replace(new RegExp(`[${DIGITS}]`, "g"), "").trim();

/** Postgres takes no zero character. */
export const cleanText = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const s = v.replaceAll("\u0000", "").replace(/\p{Surrogate}/gu, "").trim();
  return s === "" || s.length > max ? null : s;
};

export interface ConversationRow {
  id: string;
  contactName: string | null;
  contactPhone: string | null;
  customerId: string | null;
  customerName: string | null;
  status: "open" | "closed";
  assignedTo: string | null;
  assignedName: string | null;
  waitingSince: Date | null;
  unread: number;
  lastMessageAt: Date;
  last: { direction: "in" | "out" | "note"; kind: string; text: string | null; sender: string; status: string | null } | null;
}

export interface MessageView {
  id: string;
  seq: number;
  direction: "in" | "out" | "note";
  kind: string;
  channel: string | null;
  text: string | null;
  hasFile: boolean;
  fileName: string | null;
  fileMime: string | null;
  sender: "customer" | "person" | "automation";
  authorName: string | null;
  mine: boolean;
  state: MessageState | null;
  errorCode: string | null;
  errorDetail: string | null;
  /** It was tried again with another message. */
  retried: boolean;
  handled: string | null;
  answersTo: { text: string | null; kind: string; direction: string } | null;
  at: Date;
}
