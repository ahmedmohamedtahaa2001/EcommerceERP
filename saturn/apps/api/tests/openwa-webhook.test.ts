import { describe, expect, it } from "vitest";

import { openWaAdapter } from "../src/contexts/integration/whatsapp/openwa/adapter";
import type { ProviderAccount } from "../src/contexts/integration/whatsapp/types";
import { customerMessage, fakeOpenWa } from "./helpers/fake-openwa";

const sessionId = "0a941dac-a965-45e7-b318-74ae8be134f0";
const gateway = fakeOpenWa({ baseUrl: "https://wa.example.com", apiKey: "owa_k1_key", sessionId, webhookSecret: "a-long-webhook-secret-42" });
const adapter = openWaAdapter({ fetch: gateway.fetch, resolve: async () => ["203.0.113.10"], internal: [] });
const account: ProviderAccount = { connectionId: "c1", config: { base_url: "https://wa.example.com", session_id: sessionId }, secrets: { api_key: "owa_k1_key", webhook_secret: "a-long-webhook-secret-42" } };
const now = new Date();
const read = (event: string, data: Record<string, unknown>, more = {}) => adapter.read(JSON.parse(gateway.signed(event, data, more).payload), account, now);
const received = (body: string, more: Record<string, unknown> = {}) => read("message.received", customerMessage("+201012345678", body, more));

describe("who sent a webhook", () => {
  it("believes only the signature over the very same bytes", () => {
    const { payload, headers } = gateway.signed("message.received", customerMessage("+201012345678", "أهلاً 👋"));
    expect(adapter.verifyWebhook(payload, headers, account)).toBe(true);
    expect(adapter.verifyWebhook(`${payload} `, headers, account)).toBe(false);
    expect(adapter.verifyWebhook(undefined, headers, account)).toBe(false);
    expect(adapter.verifyWebhook(payload, {}, account)).toBe(false);
    expect(adapter.verifyWebhook(payload, { "x-openwa-signature": ["sha256=x"] }, account)).toBe(false);
    expect(adapter.verifyWebhook(payload, { "x-openwa-signature": "sha256=" }, account)).toBe(false);
    expect(adapter.verifyWebhook(payload, gateway.signed("x", {}, { secret: "another-long-secret" }).headers, account)).toBe(false);
  });

  it("without a secret nothing is believed, also not what an empty secret signs", () => {
    const { payload, headers } = gateway.signed("message.received", {}, { secret: "" });
    expect(adapter.verifyWebhook(payload, headers, { ...account, secrets: { api_key: "k" } })).toBe(false);
    expect(adapter.verifyWebhook(payload, headers, { ...account, secrets: { api_key: "k", webhook_secret: "" } })).toBe(false);
  });

  it("every try of one delivery has one key, taken from the signed body", () => {
    const keys = [1, 2].map(() => {
      const { payload } = gateway.signed("message.ack", { id: "A" }, { idempotencyKey: "ack_s_A_read_w" });
      return adapter.deliveryKey(payload, JSON.parse(payload));
    });
    expect(keys).toEqual(["openwa:ack_s_A_read_w", "openwa:ack_s_A_read_w"]);
    expect(adapter.deliveryKey("{}", {})).toMatch(/^openwa:[0-9a-f]{64}$/);
    expect(adapter.deliveryKey("{}", { idempotencyKey: "x".repeat(5000) })).toMatch(/^openwa:[0-9a-f]{64}$/);
  });

  it("another session's news is not ours to read", () => {
    const news = read("message.received", customerMessage("+201012345678", "hi"), { sessionId: "other" });
    expect(news).toMatchObject({ foreign: 1, messages: [], answers: [], lookAgain: false });
  });

  it("passes over what it does not know", () => {
    for (const body of [null, undefined, 5, "x", [], {}, { event: "message.received" }, { event: "message.received", sessionId, data: null }, { event: "message.ack", sessionId, data: { id: 5 } }, { event: "test", sessionId, data: {} }, { event: "message.sent", sessionId, data: customerMessage("+201012345678", "x") }]) {
      expect(adapter.read(body, account, now)).toEqual({ reports: [], messages: [], answers: [], withoutNumber: [], stops: [], accountProblem: null, lookAgain: false, foreign: 0 });
    }
  });
});

describe("what is kept of a webhook", () => {
  it("no files and no login code; the rest stays", () => {
    const file = { mimetype: "image/jpeg", filename: "a.jpg", sizeBytes: 9, data: "QUJD".repeat(50) };
    const { payload } = gateway.signed("message.received", customerMessage("+201012345678", "see", { type: "image", media: file, quotedMessage: { id: "q", media: [file] } }));
    const kept = adapter.trim(JSON.parse(payload)) as { data: Record<string, unknown> };
    expect(JSON.stringify(kept)).not.toContain("QUJD");
    expect(kept.data.media).toEqual({ mimetype: "image/jpeg", filename: "a.jpg", sizeBytes: 9, omitted: true });
    expect(adapter.read(kept, account, now)).toEqual(adapter.read(JSON.parse(payload), account, now));
    const code = adapter.trim(JSON.parse(gateway.signed("session.qr", { sessionId, qr: "data:image/png;base64,SECRET" }).payload));
    expect(JSON.stringify(code)).not.toContain("SECRET");
    expect(adapter.read(code, account, now).lookAgain).toBe(true);
    expect(adapter.trim(null)).toBeNull();
  });
});

describe("a customer's message", () => {
  it("words: in the thread, and for whoever asked", () => {
    const { messages, answers, withoutNumber } = received(" 1 ", { id: "M1", quotedMessage: { id: "true_x_Q", body: "?" }, timestamp: 1_700_000_000 });
    expect(messages).toEqual([{
      messageId: "M1", phone: "+201012345678", userId: null, name: "Mona", kind: "text", text: "1", file: null, answersTo: "true_x_Q", at: new Date(1_700_000_000_000), reading: true,
    }]);
    expect(answers).toEqual([{ from: "201012345678", text: "1", messageId: "M1", answersTo: "true_x_Q" }]);
    expect(withoutNumber).toEqual([]);
  });

  it.each([["image", "image"], ["video", "video"], ["audio", "audio"], ["voice", "audio"], ["document", "document"], ["sticker", "sticker"]])("a file of type %s", (type, kind) => {
    const { messages: [m], answers } = received("caption", { id: "false_201012345678@c.us_AB", type, media: { mimetype: "x/y", filename: "f.bin", omitted: true, sizeBytes: 1 } });
    expect(m).toMatchObject({ kind, text: "caption", reading: false, file: { id: "openwa:201012345678@c.us/false_201012345678@c.us_AB", mime: "x/y", name: "f.bin" } });
    expect(m!.file!.id.length).toBeLessThanOrEqual(200);
    expect(answers).toEqual([]);
  });

  it("a file whose name would be too long or strange has no name", () => {
    expect(received("", { id: "A".repeat(200), type: "image" }).messages[0]!.file).toBeNull();
    expect(received("", { id: "a/../b", type: "image" }).messages[0]!.file).toBeNull();
  });

  it("places, contact cards, and kinds SATURN has no word for", () => {
    expect(received("", { type: "location", location: { latitude: 30.1, longitude: 31.2, description: "Home", address: "Cairo" } }).messages[0]).toMatchObject({ kind: "location", text: "Home\nCairo\n30.1,31.2" });
    const card = "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Ali\r\nitem1.TEL;type=CELL;waid=2010:+20 10\r\nNOTE:secret\r\nEND:VCARD";
    expect(received(card, { type: "contact" }).messages[0]).toMatchObject({ kind: "contacts", text: "Ali\n+20 10" });
    for (const type of ["poll", "call", "order", "masked", "unknown", "constructor"]) expect(received("x", { type }).messages[0]).toMatchObject({ kind: "other", reading: false });
  });

  it("a tapped choice counts as words", () => {
    expect(received("Yes", { type: "unknown", button: { id: "b1", text: "Yes" } })).toMatchObject({ messages: [{ kind: "button", reading: true }], answers: [{ text: "Yes" }] });
  });

  it("cleans the text and never looks into the future", () => {
    const [m] = received("a\u0000b\ud83d", { timestamp: now.getTime() / 1000 + 9999 }).messages;
    expect(m).toMatchObject({ text: "ab", at: now });
    expect(received("x", { timestamp: undefined }).messages[0]!.at).toEqual(now);
  });

  it("a privacy number is not a phone: only the one the gateway found counts", () => {
    const lid = { from: "99887766554433@lid", chatId: "99887766554433@lid", isLidSender: true, contact: { number: "99887766554433", pushName: "Sara" } };
    for (const senderPhone of [undefined, null, "", "123", "abc", 201099999999]) {
      const news = received("1", { id: "L", ...lid, senderPhone });
      expect(news.messages[0]).toMatchObject({ phone: null, userId: "99887766554433@lid", reading: false });
      expect(news.withoutNumber).toEqual([{ messageId: "L", userId: "99887766554433@lid", text: "1" }]);
      expect(news.answers).toEqual([]);
    }
    const known = received("1", { ...lid, senderPhone: "201099999999" });
    expect(known.answers).toMatchObject([{ from: "201099999999", text: "1" }]);
    expect(known.withoutNumber).toEqual([]);
  });

  it("no groups, channels or status posts, nothing of our own, nothing deleted or without a number", () => {
    for (const more of [
      { kind: "group", isGroup: true, from: "1203@g.us", chatId: "1203@g.us", author: "201012345678@c.us" }, { kind: "channel" }, { kind: "status" }, { kind: undefined }, { isStatusBroadcast: true },
      { fromMe: true }, { type: "revoked" }, { hdCopyOf: "M0" }, { id: "" }, { id: "a\nb" }, { id: "x".repeat(301) }, { from: "someone" },
    ]) expect(received("1", more)).toMatchObject({ messages: [], answers: [], withoutNumber: [] });
  });
});

describe("what became of our messages", () => {
  it("steps forward are reported; waiting is no news; a failure has no reason", () => {
    const report = (event: string, status: string, more = {}) => read(event, { id: "A", messageId: "A", status, ack: 0, ...more }).reports;
    for (const status of ["sent", "delivered", "read"]) expect(report("message.ack", status)).toEqual([{ messageId: "A", status, errorCode: null, errorDetail: null }]);
    for (const event of ["message.ack", "message.failed"]) expect(report(event, "failed")).toEqual([{ messageId: "A", status: "failed", errorCode: "openwa-failed", errorDetail: null }]);
    expect(report("message.ack", "pending")).toEqual([]);
    expect(report("message.ack", "read", { chatId: "1203@g.us" })).toEqual([]);
    expect(report("message.ack", "read", { chatId: "99887766554433@lid" })).toHaveLength(1);
  });
});

describe("the session's own news", () => {
  it("always means: look again; a person is called only when one is needed", () => {
    const problem = (event: string, data: Record<string, unknown>) => {
      const news = read(event, { sessionId, ...data });
      expect(news.lookAgain).toBe(true);
      return news.accountProblem;
    };
    expect(problem("session.status", { status: "ready" })).toBeNull();
    expect(problem("session.disconnected", { reason: "NAVIGATION" })).toBeNull();
    for (const reason of ["LOGOUT", "logged out", "UNPAIRED", "UNPAIRED_IDLE"]) expect(problem("session.disconnected", { reason })).toContain("scans the code again");
    expect(problem("session.restriction", { active: true, kind: "tos_block" })).toContain("tos_block");
    expect(problem("session.restriction", { active: true, kind: "passkey_required" })).toContain("passkey");
    expect(problem("session.restriction", { active: false, kind: "tos_block" })).toBeNull();
  });
});
