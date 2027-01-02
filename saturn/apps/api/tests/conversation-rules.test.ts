import { describe, expect, it } from "vitest";

import { FileError, MAX_FILE_BYTES } from "../src/contexts/integration/connections/files";
import { inboundForThreads } from "../src/contexts/integration/connections/threads";
import { customerFile } from "../src/contexts/integration/whatsapp/customer-file";
import { cleanParam, hideNumbers, shorten, stateOf, templateWords, windowUntil } from "../src/contexts/support/conversations/types";

const NOW = new Date("2027-01-05T12:00:00Z");
const hook = (messages: unknown[], contacts: unknown[] = []) => ({ entry: [{ changes: [{ value: { contacts, messages } }] }] });
const at = (iso: string) => String(new Date(iso).getTime() / 1000);

describe("words in lists", () => {
  it("never end in half a number", () => {
    expect(shorten("call 01012345678 now", 12)).toBe("call ");
    expect(shorten("اتصل ٠١٠١٢٣٤٥٦٧٨ دلوقتي", 10)).toBe("اتصل ");
    expect(shorten("short 010", 20)).toBe("short 010");
  });
  it("hide every number of a shared contact", () => {
    expect(hideNumbers("Aly +44 20 7946 0958")).not.toMatch(/\d{2}/);
  });
});

describe("what customers write, read from WhatsApp's webhook", () => {
  it("a broken time or id does no harm", () => {
    const [m] = inboundForThreads(hook([{ id: "w1", from: "201012345678", type: "text", text: { body: "x" }, timestamp: "99999999999999999" }]), NOW);
    expect(m!.at).toEqual(NOW);
    expect(inboundForThreads(hook([{ id: "w\u00002", from: "201012345678", type: "text", text: { body: "x" } }]), NOW)).toEqual([]);
  });
  it("text with the name, its time and what it answers", () => {
    const [m] = inboundForThreads(hook([{ id: "w1", from: "201012345678", type: "text", text: { body: " أهلا " }, timestamp: at("2027-01-05T11:00:00Z"), context: { id: "ours" } }],
      [{ wa_id: "201012345678", profile: { name: "منى" } }]), NOW);
    expect(m).toEqual({ messageId: "w1", phone: "+201012345678", userId: null, name: "منى", kind: "text", text: "أهلا", file: null, answersTo: "ours", at: new Date("2027-01-05T11:00:00Z"), reading: true });
  });
  it("pictures, voice, places, cards and reactions are kept, and not read as answers", () => {
    const list = inboundForThreads(hook([
      { id: "a", from: "201012345678", type: "image", image: { id: "f1", mime_type: "image/jpeg", caption: "1" } },
      { id: "b", from: "201012345678", type: "audio", audio: { id: "f2", mime_type: "audio/ogg; codecs=opus" } },
      { id: "c", from: "201012345678", type: "location", location: { latitude: 30.1, longitude: 31.2, name: "البيت" } },
      { id: "d", from: "201012345678", type: "reaction", reaction: { emoji: "❤️", message_id: "ours" } },
      { id: "e", from: "201012345678", type: "contacts", contacts: [{ name: { formatted_name: "Aly" }, phones: [{ phone: "+201000000000" }] }] },
      { id: "f", from: "201012345678", type: "unsupported" },
      { id: "g", from: "201012345678", type: "interactive", interactive: { button_reply: { id: "cod_confirm 1", title: "تأكيد" } } },
    ]), NOW);
    expect(list.map((m) => [m.kind, m.text, m.file?.id ?? null, m.reading])).toEqual([
      ["image", "1", "f1", false], ["audio", null, "f2", false], ["location", "البيت\n30.1,31.2", null, false], ["reaction", "❤️", null, false],
      ["contacts", "Aly +201000000000", null, false], ["other", null, null, false], ["button", "تأكيد", null, true],
    ]);
  });
  it("a person without a number is kept by their id; news about a person is no message", () => {
    const list = inboundForThreads(hook([{ id: "a", from_user_id: "EG.9", type: "text", text: { body: "hi" } }, { id: "b", from: "201012345678", type: "system", system: {} }]), NOW);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ phone: null, userId: "EG.9", reading: false });
  });
  it("nonsense is passed over, and bad characters and a wrong clock do no harm", () => {
    for (const body of [null, 5, {}, { entry: 1 }, hook([null, { id: 7 }, { id: "" }, { id: "x".repeat(301), from: "201012345678" }])]) expect(inboundForThreads(body, NOW)).toEqual([]);
    const [m] = inboundForThreads(hook([{ id: "a", from: "201012345678", type: "text", text: { body: "a\u0000b\ud800" }, timestamp: at("2030-01-01T00:00:00Z") }]), NOW);
    expect(m).toMatchObject({ text: "ab", at: NOW });
  });
});

describe("rules of a conversation", () => {
  it("free words only within 24 hours of the customer's last message", () => {
    expect(windowUntil(null, NOW)).toBeNull();
    expect(windowUntil(new Date("2027-01-04T12:02:00Z"), NOW)).not.toBeNull();
    expect(windowUntil(new Date("2027-01-04T12:00:30Z"), NOW)).toBeNull();
  });
  it("a template is filled only when every value is there", () => {
    const t = { body: "أهلا {{1}}، طلبك {{2}}. {{1}}", values: 2 };
    expect(templateWords(t, ["منى", "#1"])).toBe("أهلا منى، طلبك #1. منى");
    expect(templateWords(t, ["منى"])).toBeNull();
    expect(templateWords(t, ["منى", ""])).toBeNull();
    expect(cleanParam(" a\n\tb    c ")).toBe("a b c");
  });
  it("the provider's word counts only for what it took", () => {
    expect(stateOf("accepted", null)).toBe("accepted");
    expect(stateOf("accepted", "failed")).toBe("failed");
    expect(stateOf("uncertain", null)).toBe("uncertain");
  });
});

describe("a customer's file", () => {
  const connections = { credentialsFor: async () => ({ connectionId: "c", config: {}, secrets: { access_token: "T" } }) } as never;
  const from = (url: string, mime = "image/jpeg", bytes: Uint8Array<ArrayBuffer> = new Uint8Array([1, 2]), size = 2) => {
    const asked: [string, unknown][] = [];
    return { asked, fetch: async (u: string, init?: RequestInit) => {
      asked.push([u, init?.headers]);
      return u.startsWith("https://graph.facebook.com/") ? Response.json({ url, file_size: size }) : new Response(bytes, { headers: { "content-type": mime } });
    } };
  };
  it("is fetched from Meta's own servers only, so the access token goes nowhere else", async () => {
    const good = from("https://lookaside.fbsbx.com/x?y=1");
    expect(await customerFile({ connections, fetch: good.fetch }, "t", "f")).toMatchObject({ mime: "image/jpeg", shown: true });
    for (const url of ["https://evil.example/x", "http://lookaside.fbsbx.com/x", "https://fbsbx.com.evil.example/", "https://evilfbsbx.com/", "https://127.0.0.1/"]) {
      const bad = from(url);
      await expect(customerFile({ connections, fetch: bad.fetch }, "t", "f")).rejects.toThrow(FileError);
      expect(bad.asked).toHaveLength(1);
    }
  });
  it("anything that could run as a page is only a download, and large files are refused", async () => {
    for (const mime of ["text/html", "image/svg+xml", "application/javascript", ""]) expect(await customerFile({ connections, fetch: from("https://lookaside.fbsbx.com/x", mime).fetch }, "t", "f")).toMatchObject({ mime: "application/octet-stream", shown: false });
    await expect(customerFile({ connections, fetch: from("https://lookaside.fbsbx.com/x", "image/png", new Uint8Array(1), MAX_FILE_BYTES + 1).fetch }, "t", "f")).rejects.toMatchObject({ statusCode: 413 });
    await expect(customerFile({ connections, fetch: from("https://lookaside.fbsbx.com/x", "image/png", new Uint8Array(MAX_FILE_BYTES + 1), 1).fetch }, "t", "f")).rejects.toMatchObject({ statusCode: 413 });
  });
});
