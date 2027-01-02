import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import type { ProviderFetch } from "../src/contexts/integration/connections/providers";
import { compose, international } from "../src/contexts/integration/whatsapp/compose";
import { metaAdapter, META_CAPABILITIES } from "../src/contexts/integration/whatsapp/meta/adapter";
import { metaFailure } from "../src/contexts/integration/whatsapp/meta/errors";
import { OPENWA_CAPABILITIES } from "../src/contexts/integration/whatsapp/openwa/adapter";
import { chosen, wordsOfChoice } from "../src/contexts/integration/whatsapp/typed-choices";
import type { Content } from "../src/contexts/integration/whatsapp/types";

const account = { connectionId: "c1", config: { phone_number_id: "111", business_account_id: "222" }, secrets: { access_token: "EAAG-very-secret", app_secret: "app-secret" } };
const json = (status: number, body: unknown) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
const taken = () => json(200, { messages: [{ id: "wamid.1" }] });
function meta(answer: (url: string) => Response | Promise<Response>) {
  const calls: { url: string; body: Record<string, unknown>; init: RequestInit }[] = [];
  const fetch: ProviderFetch = async (url, init = {}) => { calls.push({ url, init, body: init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {} }); return answer(url); };
  return { adapter: metaAdapter(fetch), calls };
}
const send = (content: Content, more = {}) => ({ to: "+201011112222", content, ...more });

describe("what goes to Meta", () => {
  it.each<[Content, Record<string, unknown>]>([
    [{ kind: "text", text: "hi" }, { type: "text", text: { body: "hi", preview_url: false } }],
    [{ kind: "template", name: "t", language: "ar", params: ["a", "b"] }, { type: "template", template: { name: "t", language: { code: "ar" }, components: [{ type: "body", parameters: [{ type: "text", text: "a" }, { type: "text", text: "b" }] }] } }],
    [{ kind: "buttons", text: "q", buttons: [{ id: "1", title: "Yes" }] }, { type: "interactive", interactive: { type: "button", body: { text: "q" }, action: { buttons: [{ type: "reply", reply: { id: "1", title: "Yes" } }] } } }],
    [{ kind: "list", text: "q", open: "Choose", rows: [{ id: "1", title: "A" }] }, { type: "interactive", interactive: { type: "list", body: { text: "q" }, action: { button: "Choose", sections: [{ rows: [{ id: "1", title: "A" }] }] } } }],
    [{ kind: "media", media: "document", url: "https://x.test/a.pdf", caption: "bill", filename: "bill.pdf" }, { type: "document", document: { link: "https://x.test/a.pdf", caption: "bill", filename: "bill.pdf" } }],
    [{ kind: "media", media: "audio", url: "https://x.test/a.ogg", caption: "no words" }, { type: "audio", audio: { link: "https://x.test/a.ogg" } }],
  ])("%o", async (content, expected) => {
    const { adapter, calls } = meta(taken);
    expect(await adapter.send(account, send(content, { key: "k1", replyTo: "wamid.0" }))).toEqual({ messageId: "wamid.1" });
    expect(calls[0]!.body).toEqual({ messaging_product: "whatsapp", to: "+201011112222", context: { message_id: "wamid.0" }, biz_opaque_callback_data: "k1", ...expected });
    expect(calls[0]!.url).toMatch(/^https:\/\/graph\.facebook\.com\/v[\d.]+\/111\/messages$/);
  });

  it.each([
    [429, { error: { code: 130429, message: "rate" } }, "temporary"], [400, { error: { code: 131056, message: "pair" } }, "temporary"], [400, { error: { code: 2, message: "down" } }, "temporary"],
    [401, { error: { code: 190, message: "expired" } }, "account"], [403, { error: { code: 200, message: "right" } }, "account"], [400, { error: { code: 131042, message: "payment" } }, "account"],
    [400, { error: { code: 33, message: "gone" } }, "account"], [400, { error: { code: 131026, message: "undeliverable" } }, "refused"], [400, { error: { code: 131047, message: "window" } }, "refused"],
    [400, { error: { code: 999999, message: "new" } }, "refused"], [500, { error: { message: "inner" } }, "temporary"], [502, "<html>", "uncertain"], [200, "<html>", "uncertain"], [200, { messages: [] }, "uncertain"],
  ])("HTTP %i %o is %s", async (status, body, failure) => {
    await expect(meta(() => json(status as number, body)).adapter.send(account, send({ kind: "text", text: "x" }))).rejects.toMatchObject({ failure });
  });

  it("no answer is uncertain, no connection is not, and no secret is in the words", async () => {
    const broken = (e: Error) => meta(() => { throw e; }).adapter.send(account, send({ kind: "text", text: "x" }));
    await expect(broken(new DOMException("timeout", "TimeoutError"))).rejects.toMatchObject({ failure: "uncertain" });
    await expect(broken(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }))).rejects.toMatchObject({ failure: "temporary" });
    const error = await broken(new Error("bad token EAAG-very-secret")).catch((e: Error) => e.message);
    expect(error).not.toContain("EAAG-very-secret");
    await expect(meta(() => json(400, { error: { code: 131009, message: "Parameter", error_data: { details: "the real reason" } } })).adapter.send(account, send({ kind: "text", text: "x" }))).rejects.toThrow("the real reason");
  });

  it("knows the whole family of missing rights", () => {
    expect([200, 250, 299].map((c) => metaFailure(400, c, true))).toEqual(["account", "account", "account"]);
    expect(metaFailure(400, 300, true)).toBe("refused");
  });
});

describe("how a Meta number stands", () => {
  const good = { display_phone_number: "+20 1", verified_name: "Shop", status: "CONNECTED", quality_rating: "GREEN" };
  const health = (number: unknown, { apps = { data: [{}] } as unknown, pay = { primary_funding_id: "9" } as unknown, status = 200, config = account.config as Record<string, string> } = {}) =>
    meta((url) => (url.includes("subscribed_apps") ? json(200, apps) : url.includes("primary_funding_id") ? json(200, pay) : json(status, number))).adapter.health({ ...account, config });
  it.each([
    ["ready", [], () => health(good)],
    ["limited", ["quality_red"], () => health({ ...good, quality_rating: "RED" })],
    ["limited", ["not_subscribed"], () => health(good, { apps: { data: [] } })],
    ["limited", ["no_payment_method"], () => health(good, { pay: {} })],
    ["limited", ["no_account_id"], () => health(good, { config: { phone_number_id: "111" } })],
    ["blocked", ["sending_blocked"], () => health({ ...good, health_status: { can_send_message: "BLOCKED", entities: [{ errors: [{ error_description: "why" }] }] } })],
    ["misconfigured", ["number_not_connected"], () => health({ ...good, status: "DISCONNECTED" })],
    ["misconfigured", ["access_refused"], () => health({ error: { code: 190, message: "expired" } }, { status: 401 })],
    ["unreachable", ["provider_down"], () => health({ error: { code: 2, message: "down" } }, { status: 503 })],
  ] as const)("%s %o", async (state, problems, look) => {
    expect(await look()).toMatchObject({ state, problems });
  });
  it("never throws and only reads", async () => {
    expect(await meta(() => { throw new Error("EAAG-very-secret"); }).adapter.health(account)).toMatchObject({ state: "unreachable", detail: expect.not.stringContaining("EAAG") });
    const { adapter, calls } = meta(() => json(200, good));
    await adapter.health(account);
    expect(calls.every((c) => (c.init.method ?? "GET") === "GET")).toBe(true);
  });
});

describe("what Meta tells us", () => {
  const { adapter } = meta(taken);
  const now = new Date("2027-01-02T10:00:00Z");
  const change = (value: object, field = "messages") => ({ entry: [{ changes: [{ field, value }] }] });
  const read = (body: unknown) => adapter.read(body, account, now);

  it("checks the signature over the bytes", () => {
    const raw = '{"a":1}';
    const sign = (secret: string) => `sha256=${createHmac("sha256", secret).update(raw).digest("hex")}`;
    expect(adapter.verifyWebhook(raw, { "x-hub-signature-256": sign("app-secret") }, account)).toBe(true);
    expect(adapter.verifyWebhook(`${raw} `, { "x-hub-signature-256": sign("app-secret") }, account)).toBe(false);
    expect(adapter.verifyWebhook(raw, { "x-hub-signature-256": sign("other") }, account)).toBe(false);
    expect(adapter.verifyWebhook(raw, {}, account)).toBe(false);
    expect(adapter.verifyWebhook(raw, { "x-hub-signature-256": sign("") }, { ...account, secrets: {} })).toBe(false);
    expect(adapter.deliveryKey(raw, {})).toBe(adapter.deliveryKey(raw, {}));
    expect(adapter.deliveryKey(raw, {})).not.toBe(adapter.deliveryKey(`${raw} `, {}));
  });

  it("gives a report back with our own name for the message", () => {
    expect(read(change({ metadata: { phone_number_id: "111" }, statuses: [{ id: "w1", status: "delivered", biz_opaque_callback_data: "key" }, { id: "w2", status: "read" }] })).reports)
      .toEqual([{ messageId: "w1", status: "delivered", errorCode: null, errorDetail: null, key: "key" }, { messageId: "w2", status: "read", errorCode: null, errorDetail: null }]);
  });

  it("leaves out another number's news, also its reports and stops", () => {
    const news = read(change({ metadata: { phone_number_id: "999" }, statuses: [{ id: "w1", status: "failed", errors: [{ code: 190 }] }], messages: [{ id: "m", from: "2010", type: "text", text: { body: "x" } }] }));
    expect(news).toMatchObject({ foreign: 1, reports: [], messages: [], answers: [], accountProblem: null, lookAgain: false });
  });

  it("an account failure that comes late is the account's, a customer's own is not", () => {
    const failed = (code: number) => read(change({ metadata: { phone_number_id: "111" }, statuses: [{ id: "w", status: "failed", recipient_id: "201011112222", errors: [{ code, error_data: { details: "why" } }] }] }));
    expect(failed(131042)).toMatchObject({ accountProblem: expect.stringContaining("why"), lookAgain: true });
    expect(failed(131026)).toMatchObject({ accountProblem: null, lookAgain: false });
    expect(failed(131050).stops).toEqual([{ phone: "+201011112222", ref: "w" }]);
    expect(read(change({ event: "DISABLED_UPDATE" }, "account_update")).lookAgain).toBe(true);
  });

  it("stop is taken, resume lifts nothing, and nonsense breaks nothing", () => {
    const wish = (value: string) => read(change({ metadata: { phone_number_id: "111" }, user_preferences: [{ wa_id: "201011112222", category: "marketing_messages", value, timestamp: 5 }] }, "user_preferences")).stops;
    expect(wish("stop")).toEqual([{ phone: "+201011112222", ref: "user_preferences 5" }]);
    expect(wish("resume")).toEqual([]);
    for (const body of [null, [], "x", {}, { entry: 1 }, { entry: [null, { changes: [null, { value: null }, { value: { statuses: [null, { id: 3 }], messages: "x", errors: [null], user_preferences: [{}] } }] }] }]) expect(() => read(body)).not.toThrow();
  });
});

describe("one message, two providers", () => {
  const buttons = [{ id: "a", title: "Yes, confirm the whole order" }, { id: "b", title: "No" }];
  it("writes choices as lines only where there are no buttons", () => {
    expect(compose({ body: "Sure?", buttons }, {}, META_CAPABILITIES)).toEqual({ kind: "buttons", text: "Sure?", buttons: [{ id: "a", title: "Yes, confirm the who" }, { id: "b", title: "No" }] });
    expect(compose({ body: "أكيد؟", buttons }, {}, OPENWA_CAPABILITIES)).toEqual({ kind: "text", text: "أكيد؟\n\n1. Yes, confirm the whole order\n2. No\nابعت رقم اختيارك." });
  });
  it("refuses openly instead of cutting", () => {
    expect(() => compose({ body: " " }, {}, META_CAPABILITIES)).toThrow("empty");
    expect(() => compose({ body: "x".repeat(4097) }, {}, META_CAPABILITIES)).toThrow("longer");
    expect(() => compose({ body: "x", media: { kind: "video", url: "https://x.test/v" } }, {}, { ...META_CAPABILITIES, media: ["image"] })).toThrow("kind");
  });
  it("spells numbers one way", () => {
    expect(["01012345678", "+20 101 234 5678", "٠١٠١٢٣٤٥٦٧٨", "966501234567", "00966501234567"].map(international)).toEqual(["+201012345678", "+201012345678", "+201012345678", "+966501234567", "+966501234567"]);
    for (const bad of ["", "123", "not a number", "1234567890123456"]) expect(() => international(bad), bad).toThrow();
  });
  it("reads a typed choice, and never guesses", () => {
    const c = [{ id: "cod_confirm:1", title: "أيوه" }, { id: "x", title: "لأ" }];
    expect(["1", " 2. ", "٢", "أيوه!", "لأ"].map((t) => chosen(t, c)?.id)).toEqual(["cod_confirm:1", "x", "x", "cod_confirm:1", "x"]);
    for (const t of ["3", "0", "", "1 2", "maybe", "12 pieces"]) expect(chosen(t, c), t).toBeNull();
    expect(chosen("same", [{ id: "1", title: "Same" }, { id: "2", title: "same" }])).toBeNull();
    expect(wordsOfChoice(c[0]!)).toBe("1");
  });
});
