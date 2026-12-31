import type { OrderEvent } from "../../lib/api/orders";
import { formatDayAndTime } from "../../lib/format";

type Translate = (key: string, params?: Record<string, string | number>) => string;

export interface TimelineEntry {
  id: string;
  title: string;
  /** When it happened (Shopify's / the courier's time for their events). */
  at: string;
  /** Who or what caused it, in words ("By Sara", "Shopify", "Bosta"…). */
  by: string;
  note: string | null;
  /** Steps the order only passed through on the way to this one. */
  passedThrough: string[];
}

/** "Synced from Shopify (fulfilled)" → the generic words; other notes as written. */
function noteText(note: string | null, t: Translate): string | null {
  if (note === null || note.trim() === "") return null;
  if (note.startsWith("Synced from Shopify")) return t("orders.detail.timeline.fromShopify");
  if (note === "The customer wrote a message.") return t("orders.timeline.wrote");
  return note;
}

/** Who or what caused the event, in words. Pure. */
export function eventSourceLabel(event: OrderEvent, t: Translate): string {
  if (event.actorType === "user") {
    return event.actorName
      ? t("orders.timeline.by.user", { name: event.actorName })
      : t("orders.timeline.by.someone");
  }
  if (event.actorType === "api_key") return t("orders.timeline.by.api_key");
  const source = event.source ?? "system";
  if (source === "carrier" && event.note?.startsWith("Bosta")) return t("orders.timeline.by.bosta");
  return t(`orders.timeline.by.${source}`);
}

/**
 * The order's history as the timeline shows it: one entry per thing that
 * really happened, oldest first. A step only passed through (the state
 * machine walked it when the courier reported a later state) is not an entry
 * of its own: it is listed under the step that caused it. Pure.
 */
export function timelineEntries(events: readonly OrderEvent[], t: Translate): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  let pending: string[] = [];
  for (const event of events) {
    const status = event.toStatus;
    if (event.eventType === "status_changed" && event.implied && status) {
      pending.push(t(`orderStatus.${status}`));
      continue;
    }
    const placed = event.eventType === "status_changed" && event.fromStatus === null && status === "pending";
    const title = placed
      ? event.source === "shopify"
        ? t("orders.timeline.placedInShopify")
        : t("orders.timeline.created")
      : event.eventType === "note"
        ? t("orders.timeline.note")
        : status
          ? t(`orderStatus.${status}`)
          : event.eventType === "call"
            ? t("call.timeline", { result: t(`call.result.${event.callResult ?? "no_answer"}`) })
            : event.eventType;
    const details = [
      event.cancelReason ? t(`call.reason.${event.cancelReason}`) : null,
      noteText(event.note, t),
      event.nextCallAt ? t("call.timeline.next", { when: t("orders.placedAt", formatDayAndTime(event.nextCallAt)) }) : null,
    ].filter((x) => x !== null);
    entries.push({
      id: event.id,
      title,
      at: event.createdAt,
      by: eventSourceLabel(event, t),
      note: details.length > 0 ? details.join(" · ") : null,
      passedThrough: pending,
    });
    pending = [];
  }
  return entries;
}
