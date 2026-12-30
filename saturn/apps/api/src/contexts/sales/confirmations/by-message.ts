import { createHash } from "node:crypto";

import { CALLING_HOURS, isCancelReason, type CancelReason } from "@saturn/domain";

/**
 * What a customer can tap in a confirmation message (G37), without calling:
 * confirm, cancel, another day, and after cancelling, why. Pure.
 *
 * Every button names its task, so a tap on an old message can never answer
 * another order of the same customer.
 */
export type Tap =
  | { kind: "confirm" | "cancel" | "later"; taskId: string }
  | { kind: "day"; taskId: string; day: string }
  | { kind: "why"; taskId: string; reason: CancelReason };

const ID = /^cod_(confirm|cancel|later|day|why):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?::([a-z0-9_-]{1,40}))?$/;

export function readTap(id: string | undefined): Tap | null {
  const m = ID.exec(id ?? "");
  if (!m) return null;
  const [, kind, taskId, value] = m as unknown as [string, Tap["kind"], string, string | undefined];
  if (kind === "day") return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? { kind, taskId, day: value } : null;
  if (kind === "why") return isCancelReason(value) ? { kind, taskId, reason: value } : null;
  return { kind, taskId };
}

/** The reasons a customer can give about themselves; the others are the team's words. */
export const REASONS_TO_ASK: readonly { reason: CancelReason; title: string }[] = [
  { reason: "changed_mind", title: "غيرت رأيي · Changed mind" },
  { reason: "price", title: "السعر · Price" },
  { reason: "shipping_cost", title: "الشحن غالي · Shipping" },
  { reason: "delivery_time", title: "التوصيل متأخر · Too slow" },
  { reason: "ordered_by_mistake", title: "بالغلط · By mistake" },
  { reason: "duplicate", title: "طلب مكرر · Duplicate" },
  { reason: "other", title: "سبب تاني · Other" },
];

const cairoDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" });
const dayTitle = new Intl.DateTimeFormat("ar-EG", { timeZone: "UTC", weekday: "long", day: "numeric", month: "numeric" });

/** The next three days in Egypt. */
export function daysToOffer(now: Date): { day: string; title: string }[] {
  return [1, 2, 3].map((n) => {
    const day = new Date(`${cairoDay.format(now)}T00:00:00Z`);
    day.setUTCDate(day.getUTCDate() + n);
    return { day: day.toISOString().slice(0, 10), title: dayTitle.format(day).slice(0, 20) };
  });
}

/** When the team calls on that day: as calling hours begin in Egypt, summer or winter. */
export function callTimeOn(day: string): Date {
  const hour = String(CALLING_HOURS.from).padStart(2, "0");
  const guess = new Date(`${day}T${hour}:00:00+02:00`);
  const shown = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", hour: "2-digit", hourCycle: "h23" }).format(guess));
  return new Date(guess.getTime() - (shown - CALLING_HOURS.from) * 3_600_000);
}

/** One provider message is one answer, however often the provider delivers it. */
export function requestIdOf(messageId: string): string {
  const h = createHash("sha256").update(`whatsapp:${messageId}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
