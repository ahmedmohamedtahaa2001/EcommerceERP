import { createHmac, timingSafeEqual } from "node:crypto";

import { deliveryReports } from "../../connections/message-log";
import { inboundForThreads } from "../../connections/threads";
import { type ProviderNews, noNews } from "../types";
import { isMetaAccountCode } from "./errors";

/** Meta signs webhook bodies with the app secret: `sha256=<hex HMAC>`. */
export function verifyMetaSignature(rawBody: string | undefined, header: unknown, appSecret: string | undefined): boolean {
  if (!rawBody || typeof header !== "string" || !appSecret || !header.startsWith("sha256=")) return false;
  const expected = Buffer.from(createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex"));
  const given = Buffer.from(header.slice(7));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export interface InboundText {
  from: string;
  text: string;
  messageId: string;
  /** The id we gave the button or list row that was tapped. */
  choiceId?: string;
  /** Our message it answers, by the provider's number. */
  answersTo?: string;
  /** When the customer wrote it. An answer can't be older than its question. */
  writtenAt?: Date;
  /** When somebody here last wrote to them before that: then the words answer that person. */
  personWroteAt?: Date | null;
}

const objects = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null) : []);
/** Whatever is not the documented shape is passed over: an error here would make Meta send it again and again. */
const changes = (body: unknown) => objects((body as { entry?: unknown } | null | undefined)?.entry).flatMap((e) => objects(e.changes));
const inboundMessages = (body: unknown) => changes(body).flatMap((c) => objects((c.value as { messages?: unknown } | null | undefined)?.messages));

/**
 * Messages whose writer WhatsApp names by a user id only. Since April 2026 a
 * person may have a username, and then the phone number is left out unless we
 * wrote to them, or they to us, in the last 30 days. They can't be tied to a
 * customer or an order, so nobody acts on them, but they must not vanish.
 */
export function inboundWithoutNumber(body: unknown): { messageId: string; userId: string | null; text: string | null }[] {
  return inboundMessages(body)
    // "system" is WhatsApp telling us about the person (a new number), not the person writing.
    .filter((m) => typeof m.id === "string" && m.id !== "" && !(typeof m.from === "string" && m.from !== "") && m.type !== "system")
    .map((m) => {
      const text = (m.text as { body?: unknown } | undefined)?.body;
      return { messageId: m.id as string, userId: typeof m.from_user_id === "string" ? m.from_user_id.slice(0, 200) : null, text: typeof text === "string" ? text : null };
    });
}

/** Customer messages in a WhatsApp Cloud API webhook (text, button, list replies). */
export function inboundWhatsAppTexts(body: unknown): InboundText[] {
  const out: InboundText[] = [];
  for (const m of inboundMessages(body)) {
    const interactive = m.interactive as { button_reply?: { id?: string }; list_reply?: { id?: string } } | undefined;
    const buttonId = interactive?.button_reply?.id ?? interactive?.list_reply?.id;
    const answersTo = (m.context as { id?: unknown } | undefined)?.id;
    const text =
      (/^cod_confirm\b/.test(buttonId ?? "") ? "1" : /^cod_cancel\b/.test(buttonId ?? "") ? "2" : undefined) ??
      (m.text as { body?: string } | undefined)?.body ??
      (m.button as { text?: string } | undefined)?.text ??
      (m.interactive as { button_reply?: { title?: string } } | undefined)?.button_reply?.title ??
      (m.interactive as { list_reply?: { title?: string } } | undefined)?.list_reply?.title;
    if (typeof m.from === "string" && m.from !== "" && typeof text === "string" && typeof m.id === "string" && !/\p{Cc}/u.test(m.id)) {
      out.push({
        from: m.from, text, messageId: m.id,
        ...(buttonId ? { choiceId: buttonId } : {}),
        ...(typeof answersTo === "string" ? { answersTo } : {}),
      });
    }
  }
  return out;
}

/** Codes that say: this person wants no more offers from this business. */
const STOPPED_OFFERS = new Set(["131050"]);

const part = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const digits = (v: unknown) => (typeof v === "string" ? v.replace(/\D/g, "") : "");
const problemText = (e: Record<string, unknown>): string => {
  const details = part(e.error_data).details;
  const text = [details, e.message, e.title].find((x): x is string => typeof x === "string" && x !== "") ?? "no reason given";
  return `WhatsApp reports a problem with the account: ${text} (${String(e.code ?? "?")})`.slice(0, 300);
};
/** Fields that say something about the account, its number or its templates. */
const ABOUT_ACCOUNT = new Set(["account_update", "account_alerts", "phone_number_quality_update", "phone_number_name_update", "business_capability_update", "message_template_status_update"]);

/**
 * A Cloud API webhook in SATURN's own shape. One Meta app can serve several
 * numbers and sends them all to one address: parts about another number than
 * this connection's are left out and counted. Pure.
 */
export function readMetaWebhook(body: unknown, phoneNumberId: string | undefined, now: Date): ProviderNews {
  const news = noNews();
  const mine = changes(body).filter((c) => {
    const id = part(part(c.value).metadata).phone_number_id;
    const other = typeof id === "string" && id !== "" && !!phoneNumberId && id !== phoneNumberId;
    if (other) news.foreign++;
    return !other;
  });
  const own = { entry: [{ changes: mine }] };
  const keys = new Map<string, string>();
  for (const c of mine) {
    const value = part(c.value);
    const problems = [...objects(value.errors)];
    for (const s of objects(value.statuses)) {
      if (typeof s.id === "string" && typeof s.biz_opaque_callback_data === "string") keys.set(s.id, s.biz_opaque_callback_data);
      for (const e of objects(s.errors)) {
        const code = String(e.code ?? "");
        if (s.status === "failed" && isMetaAccountCode(Number(code))) problems.push(e);
        const phone = digits(s.recipient_id);
        if (STOPPED_OFFERS.has(code) && phone && typeof s.id === "string") news.stops.push({ phone: `+${phone}`, ref: s.id });
      }
    }
    if (problems[0]) news.accountProblem ??= problemText(problems[0]);
    // The customer used WhatsApp's own "stop offers". "resume" lifts nothing here: who refused SATURN's offers in words stays refused.
    for (const u of objects(value.user_preferences)) {
      const phone = digits(u.wa_id);
      if (u.category === "marketing_messages" && u.value === "stop" && phone) news.stops.push({ phone: `+${phone}`, ref: `user_preferences ${String(u.timestamp ?? "")}`.trim() });
    }
    if (problems.length > 0 || ABOUT_ACCOUNT.has(String(c.field))) news.lookAgain = true;
  }
  news.reports = deliveryReports(own).map((r) => { const key = keys.get(r.messageId); return key ? { ...r, key } : r; });
  news.messages = inboundForThreads(own, now);
  news.answers = inboundWhatsAppTexts(own);
  news.withoutNumber = inboundWithoutNumber(own);
  return news;
}
