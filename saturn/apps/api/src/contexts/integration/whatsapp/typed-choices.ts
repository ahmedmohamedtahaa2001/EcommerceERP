import type { Pool } from "pg";

import { runAsServer } from "../../../infrastructure/supabase/request-context";
import type { InboundText } from "./meta/webhook";

/** So long a typed "2" may answer a question; later it may mean anything. */
const OPEN_HOURS = 72;
/** And so long a number alone may still be meant for one of our lists: it is nobody else's "yes" or "no". */
const MEANT_DAYS = 30;

type Choice = { id: string; title: string };
const spelled = (phone: string) => `+${phone.replace(/\D/g, "")}`;
const plain = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const western = (s: string) => s.replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (c) => String(c.charCodeAt(0) & 0xf));

/** Which choice these words name: its number alone, or exactly its words. Pure. */
export function chosen(text: string, choices: readonly Choice[]): Choice | null {
  const words = plain(western(text));
  // "1?" asks something; it chooses nothing.
  if (words === "" || /[?\u061F]/.test(text)) return null;
  if (/^\d{1,2}$/.test(words)) return choices[Number(words) - 1] ?? null;
  const same = choices.filter((c) => plain(western(c.title)) === words);
  return same.length === 1 ? same[0]! : null;
}

/** What a tapped button says to those who read words: the usual question knows "1" and "2". */
export const wordsOfChoice = (c: Choice): string => (/^cod_confirm\b/.test(c.id) ? "1" : /^cod_cancel\b/.test(c.id) ? "2" : c.title);

/**
 * Buttons for a provider that has none. The choices went out as numbered
 * lines; what was asked is kept here, so that "2" arrives at the module as a
 * tap on the second button. Nobody guesses: when two different questions are
 * open and the customer quoted neither, the words stay words.
 */
export class TypedChoices {
  constructor(private readonly pool: Pool) {}

  /** Before it is sent: a quick customer must not be faster than our own note. */
  async ask(tenantId: string, phone: string, choices: readonly Choice[]): Promise<string> {
    return runAsServer(async () => (await this.pool.query<{ id: string }>(
      "insert into message_choices (organization_id, phone, choices) values ($1, $2, $3) returning id", [tenantId, spelled(phone), JSON.stringify(choices)])).rows[0]!.id);
  }

  async asked(id: string, messageId: string): Promise<void> {
    await runAsServer(() => this.pool.query("update message_choices set provider_message_id = $2 where id = $1", [id, messageId]));
  }

  /** It clearly did not go out. */
  async notAsked(id: string): Promise<void> {
    await runAsServer(() => this.pool.query("delete from message_choices where id = $1", [id]));
  }

  /**
   * The same message read twice gives the same answer. Null: a number that
   * fits no open question (answered already, too old, two at once). Everywhere
   * else "2" means "cancel my order", so only a person may read this one.
   */
  async read(tenantId: string, message: InboundText): Promise<InboundText | null> {
    if (message.choiceId) return message;
    return runAsServer(async () => {
      const { rows } = await this.pool.query<{ id: string; choices: Choice[] }>(
        `select id, choices from message_choices
          where organization_id = $1 and phone = $2 and asked_at > now() - make_interval(hours => $3)
            and (answered_by is null or answered_by = $4) and ($5::text is null or provider_message_id = $5)
            -- Read late, a "1" is no answer to what was asked after it was written. Clocks differ a little.
            and asked_at <= $6::timestamptz + interval '5 seconds'
            -- Somebody here wrote after the question: "2" answers them, unless it quotes ours.
            and ($5::text is not null or $7::timestamptz is null or asked_at >= $7)
          order by asked_at desc limit 20`, [tenantId, spelled(message.from), OPEN_HOURS, message.messageId, message.answersTo ?? null, message.writtenAt ?? new Date(), message.personWroteAt ?? null]);
      // The same question sent again is one question.
      const questions = new Map(rows.map((r) => [r.choices.map((c) => c.id).join("\n"), r.choices]));
      const only = questions.size === 1 ? [...questions.values()][0]! : null;
      const choice = only && chosen(message.text, only);
      if (!choice) {
        if (!/^\d+$/.test(plain(western(message.text)))) return message;
        const asked = await this.pool.query("select 1 from message_choices where organization_id = $1 and phone = $2 and asked_at > now() - make_interval(days => $3) limit 1", [tenantId, spelled(message.from), MEANT_DAYS]);
        return asked.rowCount ? null : message;
      }
      await this.pool.query("update message_choices set answered_by = $2 where id = any($1)", [rows.map((r) => r.id), message.messageId]);
      return { ...message, text: wordsOfChoice(choice), choiceId: choice.id };
    });
  }

  async clean(): Promise<void> {
    await runAsServer(() => this.pool.query("delete from message_choices where asked_at < now() - make_interval(days => $1)", [MEANT_DAYS]));
  }
}
