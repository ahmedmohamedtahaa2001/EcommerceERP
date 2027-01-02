import { describe, expect, it } from "vitest";

import { assertGateway, gatewayOrigin, internalOrigins, isInternalGateway } from "../src/contexts/integration/whatsapp/openwa/address";
import { openWaAdapter } from "../src/contexts/integration/whatsapp/openwa/adapter";
import { openWaFailure } from "../src/contexts/integration/whatsapp/openwa/errors";
import { MessagingError } from "../src/contexts/integration/whatsapp/errors";
import type { Envelope, ProviderAccount } from "../src/contexts/integration/whatsapp/types";
import { customerMessage, type Failure, fakeOpenWa, storedMessage } from "./helpers/fake-openwa";

const baseUrl = "https://wa.example.com";
const sessionId = "0a941dac-a965-45e7-b318-74ae8be134f0";
const apiKey = "owa_k1_topsecretkey1234567890";
const webhookSecret = "a-long-webhook-secret-42";
const connectionId = "5b0c8a52-0c0e-4f57-9a53-0b1d1f1d9f10";
const resolve = async () => ["203.0.113.10"];

function world(config: Record<string, string> = {}, secrets: Record<string, string> = {}) {
  const gateway = fakeOpenWa({ baseUrl, apiKey, sessionId, webhookSecret });
  const account: ProviderAccount = { connectionId, config: { base_url: baseUrl, session_id: sessionId, ...config }, secrets: { api_key: apiKey, webhook_secret: webhookSecret, ...secrets } };
  return { gateway, account, adapter: openWaAdapter({ fetch: gateway.fetch, resolve, internal: [], sleep: async () => undefined }) };
}
const hello: Envelope = { to: "+201012345678", content: { kind: "text", text: "أهلاً" }, key: "11111111-1111-4111-8111-111111111111" };
const problem = async (p: Promise<unknown>): Promise<MessagingError> => {
  const error = await p.then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(MessagingError);
  return error as MessagingError;
};

describe("the gateway's address", () => {
  const check = (url: string, addresses = ["203.0.113.10"], internal: string[] = []) => assertGateway(url, { resolve: async () => addresses, internal });

  it("takes a public https address, with a path in front", async () => {
    expect(await check("https://wa.example.com/")).toBe("https://wa.example.com");
    expect(await check(" https://wa.example.com:8443/gateway/ ")).toBe("https://wa.example.com:8443/gateway");
  });

  it.each([
    "http://wa.example.com", "ftp://wa.example.com", "not an address", "", "https://user:pass@wa.example.com", "https://wa.example.com/?a=1", "https://wa.example.com/?",
    "https://wa.example.com/#x", "https://localhost", "https://127.0.0.1", "https://10.0.0.5", "https://169.254.169.254", "https://2130706433", "https://0x7f.1",
    "https://openwa.railway.internal", "https://[::1]", "https://[::ffff:127.0.0.1]", "https://[fd00::1]",
  ])("refuses %s", async (url) => {
    await expect(check(url)).rejects.toMatchObject({ code: "unsafe-url" });
  });

  it("refuses a public name that leads inside, also when only one of its addresses does", async () => {
    await expect(check(baseUrl, ["203.0.113.10", "192.168.1.4"])).rejects.toMatchObject({ unresolved: false });
  });

  it("takes an inside address only when the server's operator listed exactly that origin", async () => {
    const internal = internalOrigins({ OPENWA_INTERNAL_ORIGINS: " http://openwa.railway.internal:2785 , nonsense, http://x.internal/path,http://10.0.0.5:2785/" });
    expect(internal).toEqual(["http://openwa.railway.internal:2785", "http://10.0.0.5:2785"]);
    expect(await check("http://openwa.railway.internal:2785/", [], internal)).toBe("http://openwa.railway.internal:2785");
    for (const other of ["http://openwa.railway.internal:5432", "https://openwa.railway.internal:2785", "http://openwa.railway.internal", "http://openwa.railway.internal:2785@evil.example"]) {
      expect(isInternalGateway(other, internal)).toBe(false);
      await expect(check(other, [], internal)).rejects.toThrow();
    }
    expect(internalOrigins({})).toEqual([]);
    expect(gatewayOrigin("http://openwa.railway.internal:2785/x")).toBe("http://openwa.railway.internal:2785");
    expect(gatewayOrigin("nope")).toBeNull();
  });

  it("is checked before every request, and a redirect is never followed", async () => {
    const { gateway, account } = world();
    let inside = false;
    const adapter = openWaAdapter({ fetch: gateway.fetch, resolve: async () => [inside ? "10.0.0.5" : "203.0.113.10"], internal: [] });
    await adapter.send(account, hello);
    inside = true;
    expect(await problem(adapter.send(account, { ...hello, key: "2" }))).toMatchObject({ failure: "account", providerCode: "address-refused" });
    expect(gateway.requests).toHaveLength(1);
    expect(gateway.requests[0]!.init.redirect).toBe("error");
  });

  it("a name that can't be looked up just now is no reason to give up", async () => {
    const { gateway, account } = world();
    const adapter = openWaAdapter({ fetch: gateway.fetch, resolve: async () => { throw new Error("EAI_AGAIN"); }, internal: [] });
    expect((await problem(adapter.send(account, hello))).failure).toBe("temporary");
    expect(await adapter.health(account)).toMatchObject({ state: "unreachable" });
  });
});

describe("sending", () => {
  it("a text: digits as chat, the key as a header, the answer's number", async () => {
    const { adapter, account, gateway } = world();
    const { messageId } = await adapter.send(account, { ...hello, replyTo: "false_201012345678@c.us_ABC" });
    expect(gateway.sent).toEqual([{ messageId, chatId: "201012345678@c.us", route: "send-text", key: hello.key, body: { chatId: "201012345678@c.us", text: "أهلاً", quotedMessageId: "false_201012345678@c.us_ABC" } }]);
    expect(gateway.requests[0]).toMatchObject({ method: "POST", path: `/sessions/${sessionId}/messages/send-text`, timeoutMs: 60_000 });
  });

  it("files by address; words only where WhatsApp shows them", async () => {
    const { adapter, account, gateway } = world();
    const send = (media: "image" | "video" | "audio" | "document") =>
      adapter.send(account, { to: hello.to, content: { kind: "media", media, url: "https://cdn.example.com/f", caption: "c", filename: "f.pdf" } });
    for (const media of ["image", "video", "audio", "document"] as const) await send(media);
    const base = { chatId: "201012345678@c.us", url: "https://cdn.example.com/f" };
    expect(gateway.sent.map((m) => [m.route, m.body, m.key])).toEqual([
      ["send-image", { ...base, caption: "c" }, null], ["send-video", { ...base, caption: "c" }, null],
      ["send-audio", base, null], ["send-document", { ...base, caption: "c", filename: "f.pdf" }, null],
    ]);
    expect(gateway.requests.every((r) => r.timeoutMs === 120_000)).toBe(true);
  });

  it("refuses what it can't carry, and what is no phone, without asking the gateway", async () => {
    const { adapter, account, gateway } = world();
    for (const content of [
      { kind: "template", name: "t", language: "ar", params: [] }, { kind: "buttons", text: "t", buttons: [] }, { kind: "list", text: "t", open: "o", rows: [] },
    ] as Envelope["content"][]) expect((await problem(adapter.send(account, { to: hello.to, content }))).failure).toBe("refused");
    expect((await problem(adapter.send(account, { ...hello, to: "+12" }))).providerCode).toBe("bad-number");
    expect((await problem(adapter.send({ ...account, config: { base_url: baseUrl, session_id: "../auth/api-keys" } }, hello))).failure).toBe("account");
    expect(gateway.requests).toHaveLength(0);
  });

  it("a key that fits no header is hashed, the same way each time", async () => {
    const { adapter, account, gateway } = world();
    await adapter.send(account, { ...hello, key: "طلب 1" });
    await adapter.send(account, { ...hello, key: "طلب 1" });
    expect(gateway.sent).toHaveLength(1);
    expect(gateway.sent[0]!.key).toMatch(/^[0-9a-f]{64}$/);
  });

  it("no answer after sending is uncertain; the same key again brings the number and sends nothing", async () => {
    const { adapter, account, gateway } = world();
    gateway.failNext("timeout-after-sending");
    expect((await problem(adapter.send(account, hello))).failure).toBe("uncertain");
    const { messageId } = await adapter.send(account, hello);
    expect(gateway.sent.map((m) => m.messageId)).toEqual([messageId]);
  });

  it("an unclear failure stays unclear when it is asked again, and nothing is sent twice", async () => {
    const { adapter, account, gateway } = world();
    gateway.failNext("error-after-sending");
    expect(await problem(adapter.send(account, hello))).toMatchObject({ failure: "uncertain", providerCode: "ENGINE_PAGE_ERROR" });
    expect(await problem(adapter.send(account, hello))).toMatchObject({ failure: "uncertain", providerCode: "IDEMPOTENCY_OUTCOME_UNKNOWN" });
    expect(await problem(adapter.send(account, { ...hello, content: { kind: "text", text: "other" } }))).toMatchObject({ failure: "uncertain", providerCode: "IDEMPOTENCY_KEY_REUSED" });
    expect(gateway.sent).toHaveLength(1);
  });

  it.each<[string, Failure, string, string | null]>([
    ["no connection", "not-connected", "temporary", "ECONNREFUSED"],
    ["out without a number", "no-id", "uncertain", "no-message-id"],
    ["a success that can't be read", { status: 201, body: "<html>" }, "uncertain", "unreadable"],
    ["a proxy's 502", { status: 502, body: "<html>" }, "uncertain", "502"],
  ])("%s", async (_name, failure, meaning, code) => {
    const { adapter, account, gateway } = world();
    gateway.failNext(failure);
    expect(await problem(adapter.send(account, hello))).toMatchObject({ failure: meaning, providerCode: code });
  });

  it("a stopped or logged-out session holds messages back, it does not give them up", async () => {
    const { adapter, account, gateway } = world();
    for (const status of ["created", "qr_ready", "authenticating", "disconnected"]) {
      gateway.setStatus(status);
      expect((await problem(adapter.send(account, hello))).failure).toBe("account");
    }
    expect(gateway.sent).toHaveLength(0);
  });

  it("a redirect means a wrong address: nothing was sent", async () => {
    const { account } = world();
    const fetch = async () => { throw Object.assign(new TypeError("fetch failed"), { cause: new Error("unexpected redirect") }); };
    expect(await problem(openWaAdapter({ fetch, resolve, internal: [] }).send(account, hello))).toMatchObject({ failure: "account", providerCode: "redirected" });
  });

  it("no secret in any error", async () => {
    const { account } = world();
    const answers: (() => Promise<Response>)[] = [
      async () => { throw new TypeError(`Headers.append: "${apiKey}" is an invalid header value.`); },
      async () => Response.json({ message: [`bad key ${apiKey}`, `and ${webhookSecret}`] }, { status: 401 }),
      async () => Response.json({ message: "x".repeat(390) + apiKey }, { status: 500 }),
    ];
    for (const fetch of answers) {
      const adapter = openWaAdapter({ fetch, resolve, internal: [] });
      const said = [(await problem(adapter.send(account, hello))).message, JSON.stringify(await adapter.health(account)), (await problem(adapter.session!.start(account))).message, (await problem(adapter.catchUp!(account, new Date(), new Date()))).message].join("\n");
      expect(said).not.toContain(apiKey);
      expect(said).not.toContain("owa_k1_");
      expect(said).not.toContain(webhookSecret);
    }
  });
});

describe("what a refusal means", () => {
  it.each<[number, Record<string, unknown>, string]>([
    [400, { message: `Session '${sessionId}' is not active. Start the session first.` }, "account"],
    [400, { message: ["text must be shorter than or equal to 4096 characters"] }, "refused"],
    [400, { message: "WhatsApp reports recipient 2010@c.us is not registered" }, "refused"],
    [400, { message: "WhatsApp could not resolve the recipient 2010@c.us." }, "refused"],
    [400, { message: "Media fetch failed" }, "refused"],
    [401, { message: "Invalid API key" }, "account"],
    [403, { message: "API key not authorized for this session" }, "account"],
    [403, { message: "IP address not allowed" }, "account"],
    [403, {}, "account"],
    [403, { message: "WhatsApp Web does not allow this: nothing was sent" }, "refused"],
    [404, { message: `Session with id '${sessionId}' not found` }, "account"],
    [404, { message: "Cannot POST /api/x" }, "account"],
    [404, { message: "Message false_2010@c.us_AB not found in chat 2010@c.us" }, "refused"],
    [408, {}, "uncertain"],
    [409, { code: "ENGINE_PAGE_RELOADING", message: "WhatsApp Web is reloading its page" }, "temporary"],
    [409, { message: "Session is not connected. The WhatsApp client is not ready." }, "account"],
    [409, { message: "WhatsApp Web reloaded its page while the message was being sent, and it may or may not have been sent." }, "uncertain"],
    [409, { message: "The WhatsApp connection is not ready, and it may or may not have been sent." }, "uncertain"],
    [409, { code: "IDEMPOTENCY_KEY_IN_PROGRESS", message: "still running" }, "uncertain"],
    [409, { code: "IDEMPOTENCY_OUTCOME_UNKNOWN", message: "the message may have been sent" }, "uncertain"],
    [409, { message: "something new" }, "uncertain"],
    [413, {}, "refused"],
    [422, { code: "IDEMPOTENCY_KEY_REUSED" }, "uncertain"],
    [422, {}, "refused"],
    [429, { message: "ThrottlerException: Too Many Requests" }, "temporary"],
    [429, { code: "SEND_PACING_LIMITED", reason: "min_gap" }, "temporary"],
    [429, { code: "SEND_PACING_LIMITED", reason: "daily_cap" }, "account"],
    [429, { code: "SEND_PACING_LIMITED", reason: "quiet_hours" }, "account"],
    [500, { message: "the engine returned no message for this send, so it may not have been delivered" }, "uncertain"],
    [501, {}, "refused"],
    [502, {}, "uncertain"],
    [503, { message: "WhatsApp did not answer a lookup of the recipient the send depends on" }, "temporary"],
    [503, { message: "WhatsApp rate-limited the send (code 429)" }, "temporary"],
    [503, { message: "Server is shutting down" }, "temporary"],
    [503, { message: "WhatsApp timed out a query the send depends on (code 408)" }, "uncertain"],
    [503, {}, "uncertain"],
    [504, {}, "uncertain"],
  ])("%i %j: %s", (status, body, meaning) => {
    expect(openWaFailure(status, body).failure).toBe(meaning);
    expect(openWaFailure(status, body).code).toBe(body.code ?? String(status));
  });
});

describe("how it stands", () => {
  const ours = { active: true, url: `https://saturn.example/v1/webhooks/connections/${connectionId}`, events: ["message.received", "message.ack"] };

  it("ready, with whose number it is and the version", async () => {
    const { adapter, account, gateway } = world();
    gateway.state.webhooks = [ours];
    expect(await adapter.health(account)).toEqual({ state: "ready", problems: [], detail: null, identity: "Shop · +201000000001", facts: { version: "0.43.1", status: "ready" } });
  });

  it("says when nothing would come back", async () => {
    const { adapter, account, gateway } = world();
    for (const hooks of [[], [{ ...ours, active: false }], [{ ...ours, events: ["message.received"] }], [{ ...ours, url: "https://saturn.example/other" }]]) {
      gateway.state.webhooks = hooks;
      expect(await adapter.health(account)).toMatchObject({ state: "limited", problems: ["no_webhook"] });
    }
    gateway.state.webhooks = [{ ...ours, events: ["*"] }];
    expect((await adapter.health(account)).state).toBe("ready");
  });

  it("a key that may not see the webhooks is no problem", async () => {
    const { account, gateway } = world();
    const fetch: typeof gateway.fetch = async (url, init, ms) => (url.endsWith("/webhooks") ? Response.json({ message: "blocked" }, { status: 403 }) : gateway.fetch(url, init, ms));
    expect((await openWaAdapter({ fetch, resolve, internal: [] }).health(account)).state).toBe("ready");
  });

  it.each<[string, Record<string, unknown>, string, string[]]>([
    ["created", {}, "stopped", []], ["initializing", {}, "connecting", []], ["authenticating", {}, "connecting", []], ["qr_ready", {}, "needs_login", []],
    ["disconnected", { engineLoaded: true }, "connecting", []], ["disconnected", { engineLoaded: false }, "stopped", []],
    ["action_required", {}, "needs_login", ["action_required"]], ["failed", { lastError: "no browser" }, "stopped", ["session_failed"]],
    ["ready", { restriction: { kind: "tos_block", code: "x", expiresAt: null } }, "blocked", ["restricted"]],
    ["action_required", { restriction: { kind: "passkey_required", code: "x" } }, "needs_login", ["passkey_required"]],
  ])("%s %j: %s", async (status, more, state, problems) => {
    const { adapter, account, gateway } = world();
    gateway.setStatus(status, more);
    expect(await adapter.health(account)).toMatchObject({ state, problems, detail: more.lastError ?? null });
  });

  it.each<[string | null, string, string | undefined]>([
    ["0.41.9", "misconfigured", "version_too_old"], ["0.9.0", "misconfigured", "version_too_old"], [null, "misconfigured", "version_unknown"], ["dev", "misconfigured", "version_unknown"],
    ["0.42.0", "limited", "no_webhook"], ["1.0.0", "limited", "no_webhook"],
  ])("version %s: %s", async (version, state, word) => {
    const { adapter, account, gateway } = world();
    gateway.state.version = version;
    expect(await adapter.health(account)).toMatchObject({ state, problems: [word] });
  });

  it("wrong settings each have their own word", async () => {
    const say = async (config: Record<string, string>, secrets: Record<string, string> = {}) => {
      const { adapter, account } = world(config, secrets);
      const { state, problems } = await adapter.health(account);
      return [state, ...problems];
    };
    expect(await say({}, { api_key: "wrong-key" })).toEqual(["misconfigured", "key_refused"]);
    expect(await say({ session_id: "shop" })).toEqual(["misconfigured", "session_unknown"]);
    expect(await say({ session_id: connectionId })).toEqual(["misconfigured", "session_unknown"]);
    expect(await say({ base_url: "http://10.0.0.1:2785" })).toEqual(["misconfigured", "address_refused"]);
    expect(await say({ base_url: "https://other.example.com" })).toEqual(["unreachable", "no_answer"]);
  });
});

describe("the session", () => {
  it("starting twice is fine, and stopping keeps it down", async () => {
    const { adapter, account, gateway } = world();
    await adapter.session!.start(account);
    await adapter.session!.stop(account);
    expect((await adapter.health(account)).state).toBe("stopped");
    await adapter.session!.start(account);
    expect((await adapter.health(account)).state).toBe("connecting");
    expect(gateway.requests.filter((r) => r.path.endsWith("/start"))).toHaveLength(2);
  });

  it("another refusal to start is told", async () => {
    const { account } = world();
    const fetch = async () => Response.json({ message: "Maximum number of concurrent sessions reached" }, { status: 400 });
    expect((await problem(openWaAdapter({ fetch, resolve, internal: [] }).session!.start(account))).message).toContain("Maximum number");
  });

  it("the code to scan: only a picture, and null while there is none", async () => {
    const { adapter, account, gateway } = world();
    expect(await adapter.session!.qr(account)).toBeNull();
    gateway.state.qr = "data:image/png;base64,iVBORw0KGgo=";
    expect(await adapter.session!.qr(account)).toBe(gateway.state.qr);
    gateway.state.qr = `data:image/png;base64,AAAA" onerror="x`;
    expect(await adapter.session!.qr(account)).toBeNull();
  });
});

describe("a customer's file", () => {
  const id = "openwa:201012345678@c.us/false_201012345678@c.us_AB12";
  const key = "201012345678@c.us/false_201012345678@c.us_AB12";

  it("is fetched, and asked for again once when the gateway did not keep it", async () => {
    const { adapter, account, gateway } = world();
    gateway.files.set(key, { bytes: new Uint8Array([1, 2, 3]), mime: "image/jpeg", stored: false });
    expect(await adapter.file(account, id)).toEqual({ bytes: Buffer.from([1, 2, 3]), mime: "image/jpeg" });
    expect(gateway.requests.map((r) => r.method)).toEqual(["GET", "POST", "GET"]);
    await adapter.file(account, id);
    expect(gateway.requests).toHaveLength(4);
  });

  it("gone is gone; too large and trouble have their own words", async () => {
    const { adapter, account, gateway } = world();
    await expect(adapter.file(account, id)).rejects.toMatchObject({ code: "file-gone" });
    gateway.files.set(key, { bytes: new Uint8Array(16 * 1024 * 1024 + 1), mime: "video/mp4", stored: true });
    await expect(adapter.file(account, id)).rejects.toMatchObject({ code: "file-too-large" });
    const broken = openWaAdapter({ fetch: async () => Response.json({}, { status: 500 }), resolve, internal: [] });
    await expect(broken.file(account, id)).rejects.toMatchObject({ code: "file-failed" });
  });

  it.each(["openwa:../x/y", "openwa:201012345678@c.us/..", "openwa:201012345678@c.us/a/b", "openwa:201012345678@c.us/a?b", "openwa:1@g.us/a", "12345", `openwa:201012345678@c.us/${"a".repeat(200)}`])(
    "never asks for %s", async (bad) => {
      const { adapter, account, gateway } = world();
      await expect(adapter.file(account, bad)).rejects.toMatchObject({ code: "file-gone" });
      expect(gateway.requests).toHaveLength(0);
    });
});

describe("what was missed", () => {
  const now = new Date();
  const since = new Date(now.getTime() - 3_600_000);

  it("reads the same message the same way as the webhook", async () => {
    const { adapter, account, gateway } = world();
    const at = Math.floor(now.getTime() / 1000) - 60;
    const live = customerMessage("+201012345678", "1", { timestamp: at, quotedMessage: { id: "true_201012345678@c.us_Q", body: "?" } });
    const photo = customerMessage("+201012345678", "see", { timestamp: at, type: "image", media: { mimetype: "image/jpeg", omitted: true, sizeBytes: 5 } });
    gateway.state.messages = [live, photo].map((m) => storedMessage(String(m.id), { body: m.body, type: m.type, timestamp: at, metadata: { media: m.media, quotedMessage: m.quotedMessage } }));
    const missed = await adapter.catchUp!(account, since, now);
    for (const m of [live, photo]) {
      const { payload } = gateway.signed("message.received", m);
      const told = adapter.read(JSON.parse(payload), account, now);
      expect(missed.messages).toContainEqual(told.messages[0]);
      for (const answer of told.answers) expect(missed.answers).toContainEqual(answer);
    }
    expect(missed.answers).toHaveLength(1);
  });

  it("goes back page by page, oldest first, and says so when it can not reach the end", async () => {
    const { adapter, account, gateway } = world();
    const at = Math.floor(now.getTime() / 1000);
    gateway.state.messages = Array.from({ length: 300 }, (_, i) => storedMessage(`M${i}`, { timestamp: at - i }));
    const { messages, cutShort } = await adapter.catchUp!(account, since, now);
    expect([messages.length, messages[0]!.messageId, messages.at(-1)!.messageId, cutShort]).toEqual([300, "M299", "M0", undefined]);
    gateway.state.messages = Array.from({ length: 2100 }, (_, i) => storedMessage(`N${i}`, { timestamp: at - i }));
    const more = await adapter.catchUp!(account, since, now);
    expect([more.messages.length, more.messages[0]!.messageId, more.cutShort]).toEqual([2000, "N1999", true]);
  });

  it("too fast for the gateway: it waits and goes on; too much from it: it stops", async () => {
    const { account, gateway } = world();
    const at = Math.floor(now.getTime() / 1000);
    gateway.state.messages = Array.from({ length: 300 }, (_, i) => storedMessage(`M${i}`, { timestamp: at - i }));
    let n = 0;
    const naps: number[] = [];
    const limited = openWaAdapter({ resolve, internal: [], sleep: async (ms) => void naps.push(ms), fetch: async (url, init, ms) => url.includes("/messages?") && ++n === 4 ? new Response(JSON.stringify({ message: "ThrottlerException: Too Many Requests" }), { status: 429 }) : gateway.fetch(url, init, ms) });
    expect((await limited.catchUp!(account, since, now)).messages).toHaveLength(300);
    expect(naps).toContain(1_500);
    const flood = (rows: number, size: number) => openWaAdapter({ resolve, internal: [], sleep: async () => undefined, fetch: async () => new Response(JSON.stringify({ messages: Array.from({ length: rows }, (_, i) => storedMessage(`F${n++}-${i}`, { timestamp: at, body: "x".repeat(size) })) })) });
    await expect(flood(51, 1).catchUp!(account, since, now)).rejects.toThrow("more messages than were asked for");
    expect((await flood(50, 40_000).catchUp!(account, since, now)).cutShort).toBe(true);
    await expect(flood(50, 100_000).catchUp!(account, since, now)).rejects.toThrow();
  });

  it("reports of our messages; a message the gateway gave up on proves nothing", async () => {
    const { adapter, account, gateway } = world();
    const out = (id: string | null, status: string, more = {}) => storedMessage(id as string, { direction: "outgoing", status, ...more });
    gateway.state.messages = [out("A", "delivered"), out("B", "pending"), out("C", "failed"), out("D", "failed", { metadata: { reapedAt: "x" } }), out(null, "sent"), out("E", "read", { chatId: "1203@g.us" })];
    const news = await adapter.catchUp!(account, since, now);
    expect(news.messages).toEqual([]);
    expect(news.reports.map((r) => [r.messageId, r.status]).sort()).toEqual([["A", "delivered"], ["C", "failed"]]);
  });

  it("no groups, no deleted ones; a private number gets its phone when the gateway knows it", async () => {
    const { adapter, account, gateway } = world();
    gateway.state.phones = { "99887766554433@lid": "201099999999" };
    const lid = (id: string, who: string) => storedMessage(id, { from: who, chatId: who });
    gateway.state.messages = [
      storedMessage("G", { chatId: "1203@g.us", from: "1203@g.us", author: "201012345678@c.us" }), storedMessage("R", { type: "revoked", body: "" }),
      lid("L1", "99887766554433@lid"), lid("L2", "11112222333344@lid"),
    ];
    const news = await adapter.catchUp!(account, since, now);
    expect(news.messages.map((m) => [m.messageId, m.phone, m.userId]).sort()).toEqual([["L1", "+201099999999", "99887766554433@lid"], ["L2", null, "11112222333344@lid"]]);
    expect(news.withoutNumber.map((m) => m.messageId)).toEqual(["L2"]);
  });

  it("trouble is an error, not silence", async () => {
    const { adapter, account } = world({}, { api_key: "wrong-key" });
    expect((await problem(adapter.catchUp!(account, since, now))).failure).toBe("account");
  });
});
