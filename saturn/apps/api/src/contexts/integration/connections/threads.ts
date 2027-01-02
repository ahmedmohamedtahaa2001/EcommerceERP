/** Who read a customer's message. */
export type Reader = "flow" | "confirmation" | "opt_out" | "nobody";

/**
 * What the providers' side tells whoever keeps the customers' conversations.
 * The support context implements it (`support/conversations`); this context
 * only knows that there is someone to tell.
 */
export interface ThreadPort {
  /** A customer's message, written down before anybody acts on it. The same message twice is one. */
  received(tenantId: string, message: InboundMessage): Promise<void>;
  /** Who read it. "nobody": a person has to. Told twice, the last word counts. */
  readBy(tenantId: string, messageId: string, by: Reader): Promise<void>;
  /** A copy of a message that was read before, by whom if that is known; else a person looks. Changes nothing that was already said. */
  readBefore(tenantId: string, messageId: string, by: Reader | null): Promise<void>;
  /** When a person here last wrote to this number, up to then. Null: never. */
  personWroteAt(tenantId: string, phone: string, until: Date): Promise<Date | null>;
  /** SATURN wrote to a customer by itself. `messageId` null: nobody knows whether it arrived. */
  sent(tenantId: string, message: { to: string; channel: "whatsapp" | "sms"; body: string; messageId: string | null; template: boolean }): Promise<void>;
  /** The provider said something new about these messages of ours. */
  reported(tenantId: string, messageIds: string[]): Promise<void>;
}

export const MESSAGE_KINDS = ["text", "button", "image", "audio", "video", "document", "sticker", "location", "contacts", "reaction", "other"] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

export interface InboundMessage {
  messageId: string;
  /** International, "+2010…"; null when WhatsApp names the person by an id only. */
  phone: string | null;
  userId: string | null;
  name: string | null;
  kind: MessageKind;
  text: string | null;
  file: { id: string; mime: string | null; name: string | null } | null;
  answersTo: string | null;
  at: Date;
  /** SATURN reads it (an answer to a question, "stop"), and says later who did. */
  reading: boolean;
}

type Json = Record<string, unknown>;
const objects = (v: unknown): Json[] => (Array.isArray(v) ? v.filter((x): x is Json => typeof x === "object" && x !== null) : []);
const object = (v: unknown): Json => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {});
/** Postgres takes no zero character and no half emoji. */
const words = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const clean = v.replaceAll("\u0000", "").slice(0, max).replace(/\p{Surrogate}/gu, "").trim();
  return clean === "" ? null : clean;
};
const FILES = ["image", "audio", "video", "document", "sticker"] as const;

/** Every message a customer wrote, in a WhatsApp Cloud API webhook: also pictures, voice and places. Pure. */
export function inboundForThreads(body: unknown, now: Date): InboundMessage[] {
  const out: InboundMessage[] = [];
  for (const change of objects((body as { entry?: unknown } | null | undefined)?.entry).flatMap((e) => objects(e.changes))) {
    const value = object(change.value);
    const contacts = objects(value.contacts);
    for (const m of objects(value.messages)) {
      // "system" is WhatsApp telling us about the person (a new number), not the person writing.
      if (typeof m.id !== "string" || m.id === "" || m.id.length > 300 || /\p{Cc}/u.test(m.id) || m.type === "system") continue;
      const from = typeof m.from === "string" ? m.from.replace(/\D/g, "") : "";
      const phone = from.length >= 6 && from.length <= 15 ? `+${from}` : null;
      const userId = words(m.from_user_id, 200);
      const contact = contacts.find((c) => (from !== "" && c.wa_id === m.from) || (userId !== null && c.user_id === userId)) ?? (contacts.length === 1 ? contacts[0] : undefined);
      const type = typeof m.type === "string" ? m.type : "text";
      const interactive = object(m.interactive);
      const tapped = words(object(m.button).text, 4000) ?? words(object(interactive.button_reply).title, 4000) ?? words(object(interactive.list_reply).title, 4000);
      const typed = words(object(m.text).body, 8000);
      const part = object(m[type]);
      const fileId = (FILES as readonly string[]).includes(type) ? words(part.id, 200) : null;
      const place = object(m.location);
      const seconds = Number(m.timestamp);
      const at = seconds > 0 && seconds < 1e11 ? new Date(seconds * 1000) : now;
      out.push({
        messageId: m.id, phone, userId, name: words(object(contact?.profile).name, 200),
        kind: tapped !== null ? "button" : typed !== null ? "text" : (MESSAGE_KINDS as readonly string[]).includes(type) && type !== "text" && type !== "button" ? (type as MessageKind) : "other",
        text: tapped ?? typed ?? (type === "reaction" ? words(part.emoji, 20)
          : type === "location" && Number.isFinite(Number(place.latitude)) && Number.isFinite(Number(place.longitude))
            ? [words(place.name, 200), words(place.address, 400), `${Number(place.latitude)},${Number(place.longitude)}`].filter(Boolean).join("\n")
            : type === "contacts" ? words(objects(m.contacts).map((c) => [words(object(c.name).formatted_name, 200), ...objects(c.phones).map((p) => words(p.phone, 40))].filter(Boolean).join(" ")).join("\n"), 2000)
              : words(part.caption, 4000)),
        file: fileId ? { id: fileId, mime: words(part.mime_type, 100), name: words(part.filename, 200) } : null,
        answersTo: words(object(m.context).id, 300),
        // Never later than now: a wrong clock must not hide that the customer waits.
        at: at > now ? now : at,
        reading: phone !== null && (tapped !== null || typed !== null),
      });
    }
  }
  return out;
}
