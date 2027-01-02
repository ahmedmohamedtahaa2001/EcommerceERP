import { describe, expect, it } from "vitest";

import type { ConversationMessage, ConversationRow } from "../../lib/api/conversations";
import { translate } from "../../lib/i18n";
import { byDay, failureText, filled, nameOf, previewOf, writingOf } from "./words";

const t = (key: string, p?: Record<string, string | number>) => translate("en", key, p);
const row = (more: Partial<ConversationRow>) => ({ customerName: null, contactName: null, contactPhone: null, last: null, ...more }) as ConversationRow;

describe("the Inbox's words", () => {
  it("names a person by our customer, then WhatsApp, then the number", () => {
    expect([nameOf(row({ customerName: "Mona", contactName: "M" }), t), nameOf(row({ contactName: "M", contactPhone: "+201" }), t), nameOf(row({ contactPhone: "+201" }), t), nameOf(row({}), t)]).toEqual(["Mona", "M", "+201", "No name"]);
  });
  it("says in the list who spoke last, and what a message without words was", () => {
    const last = { kind: "text", text: "Hi\n there", sender: "customer", status: null };
    expect([previewOf(row({ last: { ...last, direction: "in" } }), t), previewOf(row({ last: { ...last, direction: "out", sender: "person" } }), t), previewOf(row({ last: { ...last, direction: "in", kind: "image", text: null } }), t), previewOf(row({ last: { ...last, direction: "in", kind: "new_kind", text: null } }), t)])
      .toEqual(["Hi there", "Us: Hi there", "Picture", "Another kind of message"]);
  });
  it("free words only inside the day, a template after it, nothing without WhatsApp or a number", () => {
    const base = { canReceive: true, whatsappConnected: true, freeUntil: "2027-01-01T10:00:00Z" };
    const at = Date.parse("2027-01-01T09:00:00Z");
    expect([writingOf(base, at), writingOf(base, at + 3_600_000), writingOf({ ...base, freeUntil: null }, at), writingOf({ ...base, whatsappConnected: false }, at), writingOf({ ...base, canReceive: false }, at)]).toEqual(["free", "template", "template", "nothing", "nothing"]);
    // A provider without the 24-hour rule; the number and the connection are still needed.
    const always = { ...base, freeUntil: null, freeAlways: true };
    expect([writingOf(always, at), writingOf({ ...always, whatsappConnected: false }, at), writingOf({ ...always, canReceive: false }, at), writingOf({ ...base, freeUntil: null, freeAlways: false }, at)]).toEqual(["free", "nothing", "nothing", "template"]);
  });
  it("never calls an unclear message failed, and shows a code nobody knows", () => {
    expect([failureText({ state: "uncertain", errorCode: "131026" }, t), failureText({ state: "failed", errorCode: "99" }, t), failureText({ state: "failed", errorCode: null }, t)])
      .toEqual(["Nobody knows whether it arrived.", "It did not arrive. WhatsApp's code: 99", "It did not arrive."]);
  });
  it("shows which value of a template is still empty", () => {
    expect(filled("Hi {{1}}, order {{ 2 }}", ["Mona", " "])).toBe("Hi Mona, order {{ 2 }}");
  });
  it("says each day once", () => {
    const m = (at: string) => ({ at }) as ConversationMessage;
    expect(byDay([m("2027-01-01T10:00:00"), m("2027-01-01T12:00:00"), m("2027-01-02T10:00:00")]).map((d) => d.messages.length)).toEqual([2, 1]);
  });
  it("every code, view, kind and state has words in both languages", () => {
    const keys = [...["waiting", "unassigned", "mine", "unread", "all", "closed"].flatMap((v) => [`inbox.view.${v}`, `inbox.none.${v}`]), ...["sending", "accepted", "sent", "delivered", "read"].map((s) => `inbox.state.${s}`),
      ...["image", "video", "audio", "document", "sticker", "location", "contacts", "button", "reaction", "handover", "other"].map((k) => `inbox.kind.${k}`),
      ...["not-connected", "temporary", "refused", "account", "uncertain", "131026", "131047", "131049", "132001", "code", "other"].map((k) => `inbox.fail.${k}`), ...["flow", "confirmation", "opt_out"].map((k) => `inbox.handled.${k}`), ...["reply", "template", "note"].map((k) => `inbox.mode.${k}`),
      ...["window-closed", "not-connected", "no-number", "answered-meanwhile", "assigned-meanwhile", "already-retried", "may-have-arrived", "did-not-fail", "template-not-ready", "template-values", "person-may-not", "phones-hidden", "file-gone", "people-only"].map((k) => `problem.${k}`)];
    for (const key of keys) for (const locale of ["ar", "en"] as const) expect(translate(locale, key), `${locale} ${key}`).not.toBe(key);
  });
});
