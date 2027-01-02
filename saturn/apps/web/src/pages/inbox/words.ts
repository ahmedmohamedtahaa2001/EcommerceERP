import type { ConversationDetail, ConversationMessage, ConversationRow } from "../../lib/api/conversations";
import { HUES, type Hue } from "../../components/ui";
import { formatNumber } from "../../lib/format";

type T = (key: string, params?: Record<string, string | number>) => string;

const KINDS = ["image", "video", "audio", "document", "sticker", "location", "contacts", "button", "reaction", "handover"];

/** Codes with words of our own. Anything else shows its code, so it can be looked up. */
const FAILURES = ["not-connected", "temporary", "refused", "account", "uncertain", "131026", "131047", "131049", "132001"];

/** Who it is: our customer's name, then the name on WhatsApp, then the number. */
export const nameOf = (c: Pick<ConversationRow, "customerName" | "contactName" | "contactPhone">, t: T): string =>
  c.customerName ?? c.contactName ?? c.contactPhone ?? t("inbox.noName");

/** The same person always has the same colour. */
export const hueOf = (id: string): Hue => HUES[[...id].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) >>> 0, 7) % HUES.length]!;

/** What a message without words is. */
export const kindText = (kind: string, t: T): string => t(`inbox.kind.${KINDS.includes(kind) ? kind : "other"}`);

/** How long someone has waited: "4 hours". */
export function waitedText(since: string, now: number, t: T): string {
  const minutes = Math.max(1, Math.floor((now - new Date(since).getTime()) / 60_000));
  const [unit, n] = minutes < 60 ? ["minutes", minutes] : minutes < 2880 ? ["hours", Math.floor(minutes / 60)] : ["days", Math.floor(minutes / 1440)];
  return t("inbox.waited", { time: t(`fl.time.${unit}`, { n: formatNumber(n as number) }) });
}

/** One line for the list: who said it last, and what. */
export function previewOf(row: ConversationRow, t: T): string {
  if (!row.last) return t("inbox.empty.thread");
  const words = row.last.text?.replace(/\s+/g, " ").trim() || (row.last.kind === "text" || row.last.kind === "template" ? t("inbox.emptied") : kindText(row.last.kind, t));
  if (row.last.direction === "in") return words;
  if (row.last.direction === "note") return `${t("inbox.note")}: ${words}`;
  return `${t(row.last.sender === "automation" ? "inbox.auto" : "inbox.us")}: ${words}`;
}

export function failureText(m: Pick<ConversationMessage, "state" | "errorCode">, t: T): string {
  if (m.state === "uncertain") return t("inbox.fail.uncertain");
  const code = m.errorCode ?? "";
  return FAILURES.includes(code) ? t(`inbox.fail.${code}`) : code ? t("inbox.fail.code", { code }) : t("inbox.fail.other");
}

/** What may be written now. */
export type Writing = "free" | "template" | "nothing";
export const writingOf = (c: Pick<ConversationDetail, "freeUntil" | "freeAlways" | "canReceive" | "whatsappConnected">, now: number): Writing =>
  !c.canReceive || !c.whatsappConnected ? "nothing" : c.freeAlways || (c.freeUntil && new Date(c.freeUntil).getTime() > now) ? "free" : "template";

/** A template's words as the customer will read them; an empty value stays visible. */
export const filled = (body: string, params: readonly string[]): string =>
  body.replace(/\{\{\s*(\d+)\s*\}\}/g, (whole, n: string) => params[Number(n) - 1]?.trim() || whole);

/** Messages by day, so that the day is said once. */
export function byDay(messages: readonly ConversationMessage[]): { day: string; messages: ConversationMessage[] }[] {
  const days: { day: string; messages: ConversationMessage[] }[] = [];
  for (const m of messages) {
    const day = new Date(m.at).toDateString();
    const last = days[days.length - 1];
    if (last?.day === day) last.messages.push(m);
    else days.push({ day, messages: [m] });
  }
  return days;
}
