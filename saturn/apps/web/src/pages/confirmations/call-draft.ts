import { CALL_RESULTS, type CallResult, type CancelReason } from "../../lib/call-queue";

/** What a caller typed and has not saved, and the id under which it was last sent. */
export interface CallDraft {
  result: CallResult | null;
  note: string;
  reason: CancelReason | "";
  when: string;
  sent: SentCall | null;
}
export interface SentCall { key: string; id: string; at: number }
export const EMPTY_DRAFT: CallDraft = { result: null, note: "", reason: "", when: "", sent: null };
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const PREFIX = "saturn.call-draft:";
const name = (user: string, taskId: string) => `${PREFIX}${user}:${taskId}`;
/** Trying again after a lost answer happens within minutes. Later, the same words are another call. */
const SAME_CALL_MS = 10 * 60_000;

/** The id for sending this answer: the earlier one when this is the same answer tried again. */
export function sentAs(last: SentCall | null, key: string, now: number, fresh: () => string): SentCall {
  return last?.key === key && now - last.at < SAME_CALL_MS ? last : { key, id: fresh(), at: now };
}

/**
 * Kept in this tab only: a refresh in the middle of a call loses nothing.
 * `calls` is how many calls the customer had: when that has changed, the draft
 * belongs to a call that is already saved, and is not used for the next one.
 */
export function readDraft(store: Store, user: string, taskId: string, calls: number): CallDraft {
  try {
    const saved = JSON.parse(store.getItem(name(user, taskId)) ?? "null") as (Partial<CallDraft> & { calls?: unknown }) | null;
    const text = (v: unknown) => (typeof v === "string" ? v : "");
    if (!saved || saved.calls !== calls) return EMPTY_DRAFT;
    const { sent } = saved;
    return {
      result: CALL_RESULTS.find((r) => r === saved.result) ?? null,
      note: text(saved.note), reason: text(saved.reason) as CallDraft["reason"], when: text(saved.when),
      sent: sent && typeof sent.key === "string" && typeof sent.id === "string" && typeof sent.at === "number" ? sent : null,
    };
  } catch {
    return EMPTY_DRAFT;
  }
}

/** Null forgets it. A full or blocked store only means that a refresh forgets. */
export function writeDraft(store: Store, user: string, taskId: string, calls: number, draft: CallDraft | null): void {
  try {
    if (draft === null || (!draft.result && draft.note === "" && !draft.sent)) store.removeItem(name(user, taskId));
    else store.setItem(name(user, taskId), JSON.stringify({ ...draft, calls }));
  } catch {
    /* see above */
  }
}
