import { InvalidPhoneError, normalizePhone } from "@saturn/shared";

import { MessagingError } from "./errors";
import type { Capabilities, Content, MediaKind } from "./types";

/** What a module may ask for. `OutboundMessage` has more; only this decides the form. */
export interface Wish {
  body: string;
  templateParams?: string[];
  templateConfigKey?: string;
  templateName?: string;
  buttons?: { id: string; title: string }[];
  list?: { open: string; rows: { id: string; title: string }[] };
  imageUrl?: string;
  media?: { kind: MediaKind; url: string; filename?: string };
}

const refuse = (words: string, code: string) => new MessagingError(words, "refused", code);
/** The choices of a message, whatever they look like at the provider. */
export const choicesOf = (m: Pick<Wish, "buttons" | "list">): { id: string; title: string }[] => m.list?.rows.slice(0, 10) ?? m.buttons?.slice(0, 3) ?? [];
const arabic = (s: string) => /[\u0600-\u06FF]/.test(s);

/** "01012345678", "+20 101…", "20101…" → "+20101…"; a foreign number keeps its own code. */
export function international(phone: string): string {
  try {
    return normalizePhone(phone);
  } catch (error) {
    if (!(error instanceof InvalidPhoneError)) throw error;
    const digits = phone.replace(/\D/g, "").replace(/^00/, "");
    if (digits.length < 7 || digits.length > 15 || digits.startsWith("0")) throw refuse("This is not a phone number WhatsApp can reach.", "bad-number");
    return `+${digits}`;
  }
}

/** Without buttons the customer answers with a number: `TypedChoices` reads it as the button. */
export const withNumbers = (body: string, choices: { title: string }[]): string =>
  `${body}\n\n${choices.map((c, i) => `${i + 1}. ${c.title}`).join("\n")}\n${arabic(body) ? "ابعت رقم اختيارك." : "Reply with the number of your choice."}`;

/**
 * Turns what a module asked for into what this provider can carry. What it
 * can't do is put in words, or refused openly; never dropped in silence. Pure.
 */
export function compose(m: Wish, config: Record<string, string>, can: Capabilities): Content {
  const text = (words: string): Content => {
    if (words.trim() === "") throw refuse("The message is empty.", "empty");
    if (words.length > can.maxText) throw refuse(`The message is longer than ${can.maxText} characters.`, "too-long");
    return { kind: "text", text: words };
  };
  const template = m.templateName ?? config[m.templateConfigKey ?? "confirmation_template"];
  // Where no templates exist, the same news goes out in SATURN's own words.
  if (can.templates && template && m.templateParams) return { kind: "template", name: template, language: config.template_language || "ar", params: m.templateParams };
  const choices = choicesOf(m);
  if (choices.length > 0 && !can.choices) return text(withNumbers(m.body, choices));
  if (m.list) return { kind: "list", text: m.body.slice(0, 4096), open: m.list.open.slice(0, 20), rows: choices.map((r) => ({ id: r.id, title: r.title.slice(0, 24) })) };
  if (m.buttons) return { kind: "buttons", text: m.body.slice(0, 1024), buttons: choices.map((b) => ({ id: b.id, title: b.title.slice(0, 20) })) };
  const media = m.media ?? (m.imageUrl ? { kind: "image" as const, url: m.imageUrl } : null);
  if (media) {
    if (!can.media.includes(media.kind)) throw refuse(`This provider can't send a file of this kind (${media.kind}).`, "media-not-supported");
    if (!/^https:\/\//i.test(media.url)) throw refuse("A file needs a public https address.", "bad-media-address");
    const caption = m.body.slice(0, can.maxCaption);
    return { kind: "media", media: media.kind, url: media.url, ...(caption ? { caption } : {}), ...("filename" in media && media.filename ? { filename: media.filename.slice(0, 200) } : {}) };
  }
  return text(m.body);
}
