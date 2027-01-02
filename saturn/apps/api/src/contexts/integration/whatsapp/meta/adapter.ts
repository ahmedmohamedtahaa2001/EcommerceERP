import { createHash } from "node:crypto";

import { FileError, fileFailed, fileGone, MAX_FILE_BYTES, readFile, tooLarge } from "../../connections/files";
import { graphUrl } from "../../connections/meta-api";
import { defaultProviderFetch, type ProviderFetch } from "../../connections/providers";
import { redactSecrets } from "../../connections/vault";
import { MessagingError, noAnswer } from "../errors";
import type { Capabilities, ConnectionHealth, Content, CustomerFile, Envelope, LiveState, ProviderAccount, WhatsAppAdapter } from "../types";
import { metaFailure } from "./errors";
import { readMetaWebhook, verifyMetaSignature } from "./webhook";

/** Meta's documented limits (developers.facebook.com/documentation/business-messaging/whatsapp/messages). */
export const META_CAPABILITIES: Capabilities = {
  templates: true, choices: true, freeWindowHours: 24,
  // Meta documents no way to name a request, so an unclear send is never repeated.
  safeRepeat: false,
  session: false, media: ["image", "video", "audio", "document"], maxText: 4096, maxCaption: 1024, gapMs: 0,
};

type Json = Record<string, unknown>;
const object = (v: unknown): Json => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : {});
const text = (v: unknown): string => (typeof v === "string" ? v : "");

function payloadOf(content: Content): Json {
  switch (content.kind) {
    case "template":
      return {
        type: "template",
        template: {
          name: content.name, language: { code: content.language },
          components: [{ type: "body", parameters: content.params.map((value) => ({ type: "text", text: value })) }],
        },
      };
    case "list":
      return {
        type: "interactive",
        interactive: { type: "list", body: { text: content.text }, action: { button: content.open, sections: [{ rows: content.rows }] } },
      };
    case "buttons":
      return {
        type: "interactive",
        interactive: { type: "button", body: { text: content.text }, action: { buttons: content.buttons.map((reply) => ({ type: "reply", reply })) } },
      };
    case "media":
      return {
        type: content.media,
        [content.media]: {
          link: content.url,
          // A voice or sound file takes no words.
          ...(content.caption && content.media !== "audio" ? { caption: content.caption } : {}),
          ...(content.filename && content.media === "document" ? { filename: content.filename } : {}),
        },
      };
    case "text":
      return { type: "text", text: { body: content.text, preview_url: false } };
  }
}

/** Meta hands out a file's address; only its own servers may get the access token. */
const META_HOSTS = /^([a-z0-9-]+\.)*(fbsbx\.com|whatsapp\.net|facebook\.com|fbcdn\.net)$/;

export function metaAdapter(fetcher: ProviderFetch = defaultProviderFetch): WhatsAppAdapter {
  const bearer = (a: ProviderAccount) => ({ authorization: `Bearer ${a.secrets.access_token}` });

  /** Reads one thing at Meta: its answer, or Meta's own error. Throws only without an answer. */
  const look = async (a: ProviderAccount, url: string): Promise<{ ok: boolean; status: number; body: Json; error: Json }> => {
    const res = await fetcher(url, { headers: bearer(a) });
    const body = object(await res.json().catch(() => null));
    return { ok: res.ok, status: res.status, body, error: object(body.error) };
  };

  return {
    id: "whatsapp_cloud",
    name: "WhatsApp",
    capabilities: META_CAPABILITIES,

    async send(account, m: Envelope) {
      const fail = (words: string, failure: MessagingError["failure"], code: string | null) =>
        new MessagingError(redactSecrets(words, account.secrets), failure, code);
      let res: Response;
      try {
        res = await fetcher(graphUrl(account.config.phone_number_id ?? "", "messages"), {
          method: "POST",
          headers: { ...bearer(account), "content-type": "application/json" },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            // With the plus: without it Meta puts the business's own country code in front.
            to: m.to,
            ...(m.replyTo ? { context: { message_id: m.replyTo } } : {}),
            // Comes back with every report: the only way to learn later what became of an unclear send.
            ...(m.key ? { biz_opaque_callback_data: m.key } : {}),
            ...payloadOf(m.content),
          }),
        });
      } catch (error) {
        const none = noAnswer(error);
        throw fail(`WhatsApp did not answer: ${none.text}`, none.failure, none.code);
      }
      const body = (await res.json().catch(() => null)) as Json | null;
      if (!res.ok) {
        const error = object(body?.error);
        const code = typeof error.code === "number" ? error.code : undefined;
        // The details hold the real reason; the message is often only a title.
        const words = [text(error.message), text(object(error.error_data).details)].filter((x, i, all) => x !== "" && all.indexOf(x) === i).join(": ");
        throw fail(`WhatsApp refused the message: ${words || res.status}`, metaFailure(res.status, code, words !== ""), String(code ?? res.status));
      }
      if (body === null) throw fail("WhatsApp gave an answer that can't be read.", "uncertain", null);
      const id = (body.messages as { id?: unknown }[] | undefined)?.[0]?.id;
      if (typeof id !== "string" || id === "") throw fail("The provider answered without a message number.", "uncertain", null);
      return { messageId: id };
    },

    async health(account): Promise<ConnectionHealth> {
      const result = (state: LiveState, problems: string[], more: Partial<ConnectionHealth> = {}): ConnectionHealth => ({
        state, problems, identity: null, facts: {}, ...more, detail: more.detail ? redactSecrets(more.detail, account.secrets).slice(0, 300) : null,
      });
      try {
        const number = await look(account, `${graphUrl(account.config.phone_number_id ?? "")}?fields=display_phone_number,verified_name,status,quality_rating,name_status,whatsapp_business_manager_messaging_limit,health_status`);
        if (!number.ok) {
          const detail = text(number.error.message) || `HTTP ${number.status}`;
          const failure = metaFailure(number.status, typeof number.error.code === "number" ? number.error.code : undefined, true);
          return failure === "temporary" ? result("unreachable", ["provider_down"], { detail }) : result("misconfigured", ["access_refused"], { detail });
        }
        const n = number.body;
        const identity = [text(n.verified_name), text(n.display_phone_number)].filter(Boolean).join(" · ") || null;
        const facts = Object.fromEntries(([["quality", n.quality_rating], ["limit", n.whatsapp_business_manager_messaging_limit], ["status", n.status]] as const)
          .flatMap(([k, v]) => (text(v) ? [[k, text(v)]] : [])));
        const sending = object(n.health_status);
        const why = (Array.isArray(sending.entities) ? sending.entities : []).flatMap((e) => { const errors = object(e).errors; return Array.isArray(errors) ? errors : []; })
          .map((e) => text(object(e).error_description)).find(Boolean) ?? null;
        if (sending.can_send_message === "BLOCKED") return result("blocked", ["sending_blocked"], { identity, facts, detail: why });
        // Left out by Meta when it has nothing to say: only a clear word counts.
        const connected = !text(n.status) || n.status === "CONNECTED";
        // A flagged number may still send: Meta's own word about sending counts more than the status.
        if (!connected && !["AVAILABLE", "LIMITED"].includes(text(sending.can_send_message))) return result("misconfigured", ["number_not_connected"], { identity, facts, detail: why });
        const problems: string[] = connected ? [] : ["number_not_connected"];
        if (sending.can_send_message === "LIMITED") problems.push("sending_limited");
        if (n.quality_rating === "RED") problems.push("quality_red");
        const owner = account.config.business_account_id?.trim();
        if (!owner) problems.push("no_account_id");
        else {
          const [apps, funding] = await Promise.all([look(account, graphUrl(owner, "subscribed_apps")), look(account, `${graphUrl(owner)}?fields=primary_funding_id`)]);
          if (!apps.ok) problems.push("account_not_readable");
          else if (Array.isArray(apps.body.data) && apps.body.data.length === 0) problems.push("not_subscribed");
          if (funding.ok && !text(funding.body.primary_funding_id)) problems.push("no_payment_method");
        }
        return result(problems.length > 0 ? "limited" : "ready", problems, { identity, facts, detail: why });
      } catch (error) {
        return result("unreachable", ["no_answer"], { detail: (error as Error).message });
      }
    },

    verifyWebhook: (rawBody, headers, account) => verifyMetaSignature(rawBody, headers["x-hub-signature-256"], account.secrets.app_secret),
    deliveryKey: (rawBody) => `meta:${createHash("sha256").update(rawBody).digest("hex")}`,
    // Meta sends the number of a file, never the file.
    trim: (body) => body,
    read: (body, account, now) => readMetaWebhook(body, account.config.phone_number_id, now),

    async file(account, fileId): Promise<CustomerFile> {
      try {
        const about = await look(account, graphUrl(fileId));
        if (about.status === 400 || about.status === 404) throw fileGone();
        if (!about.ok || typeof about.body.url !== "string") throw fileFailed();
        if (Number(about.body.file_size) > MAX_FILE_BYTES) throw tooLarge();
        const address = new URL(about.body.url);
        if (address.protocol !== "https:" || !META_HOSTS.test(address.hostname)) throw fileFailed();
        const res = await fetcher(address.href, { headers: bearer(account), redirect: "error" });
        if (res.status === 404) throw fileGone();
        if (!res.ok) throw fileFailed();
        return await readFile(res);
      } catch (error) {
        throw error instanceof FileError ? error : fileFailed();
      }
    },
  };
}
