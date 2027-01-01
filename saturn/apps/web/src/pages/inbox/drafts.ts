import { useSyncExternalStore } from "react";

export type Mode = "reply" | "template" | "note";

/** What somebody is writing in one conversation. */
export interface Draft {
  reply: string;
  note: string;
  template: { name: string; params: string[] };
  /** Something of this conversation is on its way to the server. */
  sending: boolean;
  /**
   * The id of a message that was asked for and not confirmed. The same words get the same id, so that pressing again
   * after a lost answer sends nothing twice. Changing the words makes another message.
   */
  asked: Partial<Record<Mode, string>>;
}

const EMPTY: Draft = { reply: "", note: "", template: { name: "", params: [] }, sending: false, asked: {} };
const cleared = { reply: "", note: "", template: EMPTY.template } as const;

/**
 * Kept outside the screen: another conversation opened in between must neither lose what was typed, nor leave words that
 * were already sent, nor forget the id they were sent with. Gone when the page is loaded again.
 */
export class Drafts {
  private readonly all = new Map<string, Draft>();
  private readonly listeners = new Set<() => void>();
  constructor(private readonly newId: () => string = () => crypto.randomUUID()) {}

  get = (chat: string): Draft => this.all.get(chat) ?? EMPTY;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private put(chat: string, more: Partial<Draft>): void {
    this.all.set(chat, { ...this.get(chat), ...more });
    this.listeners.forEach((l) => l());
  }

  write<M extends Mode>(chat: string, mode: M, value: Draft[M]): void {
    this.put(chat, { [mode]: value, asked: { ...this.get(chat).asked, [mode]: undefined } });
  }

  /** Sends what is written now. Null: something is still on its way. */
  async send<T>(chat: string, mode: Mode, work: (draft: Draft, requestId: string) => Promise<T>): Promise<T | null> {
    const draft = this.get(chat);
    if (draft.sending) return null;
    const requestId = draft.asked[mode] ?? this.newId();
    this.put(chat, { sending: true, asked: { ...draft.asked, [mode]: requestId } });
    try {
      const result = await work(draft, requestId);
      this.write(chat, mode, cleared[mode] as Draft[typeof mode]);
      return result;
    } finally {
      this.put(chat, { sending: false });
    }
  }
}

export const drafts = new Drafts();
export const useDraft = (chat: string): Draft => useSyncExternalStore(drafts.subscribe, () => drafts.get(chat));
