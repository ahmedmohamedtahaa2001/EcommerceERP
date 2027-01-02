import { fetchWithTimeout } from "../integrations/fetch-timeout";
import { graphUrl } from "./meta-api";

/**
 * The catalogue of providers a business can connect from the dashboard.
 * Each provider declares its fields (secret or not) and, when the provider
 * has a safe read-only endpoint, how to test the credentials. Adding a
 * provider is adding an entry here; the screen is built from this list.
 */

export type ProviderCategory = "messaging" | "email" | "payments" | "stores" | "ai" | "custom";

export interface ProviderField {
  key: string;
  label: { ar: string; en: string };
  secret: boolean;
  required: boolean;
  /** "url" | "number" | "email" | "text" | "select" */
  kind?: "text" | "url" | "number" | "email" | "select" | "boolean";
  options?: readonly string[];
  placeholder?: string;
  help?: { ar: string; en: string };
  /** Generated on first save when left empty (e.g. a webhook verify token). */
  generate?: boolean;
  /** Shortest value accepted. */
  minLength?: number;
  default?: string;
}

export interface TestResult {
  ok: boolean;
  /** Short, human message (e.g. the account name the credentials belong to). */
  detail: string;
}

/** `timeoutMs`: how long to wait for an answer; 10 seconds unless said otherwise. */
export type ProviderFetch = (url: string, init?: RequestInit, timeoutMs?: number) => Promise<Response>;

export interface ProviderDefinition {
  id: string;
  category: ProviderCategory;
  name: { ar: string; en: string };
  description: { ar: string; en: string };
  docsUrl?: string;
  fields: readonly ProviderField[];
  /** Has an inbound webhook; the screen shows its URL. */
  webhook?: boolean;
  /** Checks the credentials against the provider without changing anything. */
  test?: (
    values: { config: Record<string, string>; secrets: Record<string, string> },
    fetch: ProviderFetch,
  ) => Promise<TestResult>;
}

const f = (
  key: string,
  en: string,
  ar: string,
  extra: Partial<ProviderField> = {},
): ProviderField => ({ key, label: { en, ar }, secret: false, required: true, ...extra });
const secret = (key: string, en: string, ar: string, extra: Partial<ProviderField> = {}) =>
  f(key, en, ar, { secret: true, ...extra });

async function describeFailure(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  let message = text.slice(0, 200);
  try {
    const body = JSON.parse(text) as { error?: { message?: string } | string; message?: string; detail?: string };
    message =
      (typeof body.error === "object" ? body.error?.message : body.error) ?? body.message ?? body.detail ?? message;
  } catch {
    // not JSON
  }
  return `HTTP ${res.status}${message ? `: ${message}` : ""}`;
}

export const PROVIDERS: readonly ProviderDefinition[] = [
  {
    id: "whatsapp_cloud",
    category: "messaging",
    name: { en: "WhatsApp Business (Meta Cloud API)", ar: "واتساب بيزنس (Meta Cloud API)" },
    description: {
      en: "Sends COD confirmations and order updates on WhatsApp, and reads the customer's reply.",
      ar: "يبعت رسائل تأكيد الطلبات وتحديثاتها على واتساب، ويقرأ رد العميل.",
    },
    docsUrl: "https://developers.facebook.com/docs/whatsapp/cloud-api/get-started",
    webhook: true,
    fields: [
      f("phone_number_id", "Phone number ID", "معرّف رقم الهاتف (Phone number ID)", { placeholder: "1234567890" }),
      f("business_account_id", "WhatsApp Business account ID", "معرّف حساب واتساب بيزنس", { required: false }),
      secret("access_token", "Access token (permanent / system user)", "رمز الوصول (Access token)"),
      secret("app_secret", "App secret", "App secret", {
        help: {
          en: "Used to verify that incoming webhooks really come from Meta.",
          ar: "يُستخدم للتأكد إن الرسائل الواردة جاية فعلاً من Meta.",
        },
      }),
      secret("verify_token", "Webhook verify token", "رمز التحقق من الـ Webhook", {
        required: false,
        generate: true,
        help: { en: "Leave empty to generate one.", ar: "سيبه فاضي ونولّده لك." },
      }),
      f("confirmation_template", "Confirmation template name", "اسم قالب التأكيد", {
        required: false,
        help: {
          en: "An approved template with 3 body variables: name, order number, amount. Needed to message customers who haven't written to you in 24 hours.",
          ar: "قالب معتمد فيه ٣ متغيرات: الاسم ورقم الطلب والمبلغ. لازم عشان تبعت لعميل ما كلمكش آخر ٢٤ ساعة.",
        },
      }),
      f("cart_recovery_template", "Abandoned-cart template name", "اسم قالب السلة المتروكة", {
        required: false,
        help: {
          en: "An approved MARKETING template with 3 body variables: name, items, checkout link. Needed for abandoned-cart reminders.",
          ar: "قالب تسويقي معتمد فيه ٣ متغيرات: الاسم والمنتجات ولينك إكمال الطلب. لازم لرسائل السلة المتروكة.",
        },
      }),
      f("template_language", "Template language", "لغة القالب", { required: false, default: "ar" }),
    ],
    test: async ({ config, secrets }, fetch) => {
      const res = await fetch(
        `${graphUrl(config.phone_number_id ?? "")}?fields=display_phone_number,verified_name`,
        { headers: { authorization: `Bearer ${secrets.access_token}` } },
      );
      if (!res.ok) return { ok: false, detail: await describeFailure(res) };
      const body = (await res.json()) as { display_phone_number?: string; verified_name?: string };
      return { ok: true, detail: [body.verified_name, body.display_phone_number].filter(Boolean).join(" · ") };
    },
  },
  {
    id: "whatsapp_openwa",
    category: "messaging",
    name: { en: "WhatsApp through your own gateway (OpenWA)", ar: "واتساب من خلال بوابتك الخاصة (OpenWA)" },
    description: {
      en: "Sends from an ordinary WhatsApp phone linked to an OpenWA server you run. Not an official WhatsApp service: WhatsApp can block the number.",
      ar: "يبعت من تليفون واتساب عادي مربوط بسيرفر OpenWA إنت اللي مشغّله. دي مش خدمة رسمية من واتساب، وواتساب ممكن يوقف الرقم.",
    },
    docsUrl: "https://github.com/rmyndharis/OpenWA",
    webhook: true,
    fields: [
      f("base_url", "Gateway address", "عنوان البوابة", { kind: "url", placeholder: "https://wa.example.com" }),
      f("session_id", "Session ID", "معرّف الجلسة (Session ID)", {
        placeholder: "0a941dac-a965-45e7-b318-74ae8be134f0",
        help: { en: "The long ID of the session, not its name.", ar: "الرقم الطويل بتاع الجلسة، مش اسمها." },
      }),
      secret("api_key", "API key", "مفتاح الـ API", {
        help: { en: "An operator key that may use only this session. Never the master key.", ar: "مفتاح بصلاحية operator للجلسة دي بس. متستخدمش المفتاح الرئيسي أبداً." },
      }),
      secret("webhook_secret", "Webhook secret", "كلمة سر الـ Webhook", {
        minLength: 16,
        help: {
          en: "Make up a long random one (16 characters or more) and give OpenWA the same when you register the webhook.",
          ar: "اعمل كلمة سر عشوائية طويلة (١٦ حرف أو أكتر) واديها لـ OpenWA نفسها وإنت بتسجل الـ Webhook.",
        },
      }),
    ],
    test: async (values, fetch) => {
      // Loaded when needed: the adapter itself uses this file.
      const { openWaAdapter } = await import("../whatsapp/openwa/adapter");
      const h = await openWaAdapter({ fetch }).health({ connectionId: "test", ...values });
      // The access is right, also when the phone still has to be linked.
      return { ok: h.state !== "misconfigured" && h.state !== "unreachable", detail: [h.identity, h.state.replace("_", " "), h.detail].filter(Boolean).join(" · ") };
    },
  },
  {
    id: "twilio_sms",
    category: "messaging",
    name: { en: "SMS (Twilio)", ar: "رسائل SMS (Twilio)" },
    description: {
      en: "SMS fallback when a customer isn't on WhatsApp.",
      ar: "رسائل SMS بديلة لو العميل مش على واتساب.",
    },
    docsUrl: "https://www.twilio.com/docs/sms",
    fields: [
      f("account_sid", "Account SID", "Account SID", { placeholder: "AC…" }),
      secret("auth_token", "Auth token", "Auth token"),
      f("from_number", "Sender number or name", "رقم أو اسم المرسل", { placeholder: "+1…" }),
    ],
    test: async ({ config, secrets }, fetch) => {
      const auth = Buffer.from(`${config.account_sid}:${secrets.auth_token}`).toString("base64");
      const res = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(config.account_sid ?? "")}.json`,
        { headers: { authorization: `Basic ${auth}` } },
      );
      if (!res.ok) return { ok: false, detail: await describeFailure(res) };
      const body = (await res.json()) as { friendly_name?: string; status?: string };
      return { ok: true, detail: `${body.friendly_name ?? ""} (${body.status ?? "?"})` };
    },
  },
  {
    id: "telegram",
    category: "messaging",
    name: { en: "Telegram (reports to managers)", ar: "تليجرام (تقارير للمديرين)" },
    description: {
      en: "Sends the morning report and alerts to a Telegram chat or group.",
      ar: "يبعت تقرير الصبح والتنبيهات على شات أو جروب تليجرام.",
    },
    docsUrl: "https://core.telegram.org/bots#how-do-i-create-a-bot",
    fields: [
      secret("bot_token", "Bot token (from @BotFather)", "توكن البوت (من ‎@BotFather)", { placeholder: "123456:ABC…" }),
      f("chat_id", "Chat or group ID", "رقم الشات أو الجروب", {
        placeholder: "-1001234567890",
        help: {
          en: "Add the bot to the group, send a message, then read the id from getUpdates.",
          ar: "ضيف البوت للجروب، ابعت رسالة، وخد الرقم من getUpdates.",
        },
      }),
    ],
    test: async ({ secrets }, fetch) => {
      const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(secrets.bot_token ?? "")}/getMe`);
      if (!res.ok) return { ok: false, detail: await describeFailure(res) };
      const body = (await res.json()) as { result?: { username?: string } };
      return { ok: true, detail: body.result?.username ? `@${body.result.username}` : "connected" };
    },
  },
  {
    id: "smtp",
    category: "email",
    name: { en: "Email (SMTP)", ar: "البريد الإلكتروني (SMTP)" },
    description: {
      en: "Sends invites, password resets and customer emails from your own address.",
      ar: "يبعت الدعوات وإعادة تعيين كلمة السر وإيميلات العملاء من عنوانك.",
    },
    fields: [
      f("host", "SMTP host", "خادم SMTP", { placeholder: "smtp.gmail.com" }),
      f("port", "Port", "المنفذ", { kind: "number", default: "587" }),
      f("security", "Security", "الأمان", { kind: "select", options: ["starttls", "tls", "none"], default: "starttls" }),
      f("username", "Username", "اسم المستخدم", { required: false }),
      secret("password", "Password / app password", "كلمة السر", { required: false }),
      f("from_email", "From address", "عنوان المرسل", { kind: "email", placeholder: "orders@yourstore.com" }),
      f("from_name", "From name", "اسم المرسل", { required: false }),
    ],
    // Tested with a real SMTP handshake by ConnectionService (needs a socket, not fetch).
  },
  {
    id: "paymob",
    category: "payments",
    name: { en: "Paymob", ar: "Paymob" },
    description: {
      en: "Card and wallet payment links, and payment confirmations.",
      ar: "روابط دفع بالكارت والمحافظ، وتأكيد الدفع.",
    },
    docsUrl: "https://developers.paymob.com/egypt",
    webhook: true,
    fields: [
      secret("api_key", "API key", "API key"),
      secret("hmac_secret", "HMAC secret", "HMAC secret"),
      f("integration_id", "Integration ID", "Integration ID", { required: false }),
      f("iframe_id", "iFrame ID", "iFrame ID", { required: false }),
    ],
    test: async ({ secrets }, fetch) => {
      const res = await fetch("https://accept.paymob.com/api/auth/tokens", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ api_key: secrets.api_key }),
      });
      if (!res.ok) return { ok: false, detail: await describeFailure(res) };
      const body = (await res.json()) as { profile?: { company_name?: string } };
      return { ok: true, detail: body.profile?.company_name ?? "authenticated" };
    },
  },
  {
    id: "salla",
    category: "stores",
    name: { en: "Salla", ar: "سلة" },
    description: { en: "Store on Salla: orders and products.", ar: "متجرك على سلة: الطلبات والمنتجات." },
    docsUrl: "https://docs.salla.dev",
    webhook: true,
    fields: [
      f("client_id", "Client ID", "Client ID", { required: false }),
      secret("client_secret", "Client secret", "Client secret", { required: false }),
      secret("access_token", "Access token", "Access token"),
      secret("webhook_secret", "Webhook secret", "Webhook secret", { required: false, generate: true }),
    ],
    test: async ({ secrets }, fetch) => {
      const res = await fetch("https://api.salla.dev/admin/v2/store/info", {
        headers: { authorization: `Bearer ${secrets.access_token}` },
      });
      if (!res.ok) return { ok: false, detail: await describeFailure(res) };
      const body = (await res.json()) as { data?: { name?: string } };
      return { ok: true, detail: body.data?.name ?? "connected" };
    },
  },
  {
    id: "easyorders",
    category: "stores",
    name: { en: "EasyOrders", ar: "EasyOrders" },
    description: {
      en: "Landing-page store orders, received by webhook.",
      ar: "طلبات صفحات الهبوط، بتوصل عن طريق Webhook.",
    },
    webhook: true,
    fields: [
      secret("api_key", "API key", "API key", { required: false }),
      secret("webhook_secret", "Webhook secret", "Webhook secret", { required: false, generate: true }),
    ],
    // No public read-only endpoint to verify against; saved as "saved".
  },
  {
    id: "anthropic",
    category: "ai",
    name: { en: "Claude (Anthropic)", ar: "Claude (Anthropic)" },
    description: {
      en: "AI for the agents console, reply drafting and summaries.",
      ar: "الذكاء الاصطناعي لوحدة الوكلاء وصياغة الردود والملخصات.",
    },
    docsUrl: "https://platform.claude.com/docs",
    fields: [
      secret("api_key", "API key", "API key", { placeholder: "sk-ant-…" }),
      f("model", "Default model", "النموذج الافتراضي", {
        kind: "select",
        options: ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"],
        default: "claude-sonnet-5-5",
      }),
    ],
    test: async ({ secrets }, fetch) => {
      const res = await fetch("https://api.anthropic.com/v1/models?limit=1", {
        headers: { "x-api-key": secrets.api_key ?? "", "anthropic-version": "2023-06-01" },
      });
      if (!res.ok) return { ok: false, detail: await describeFailure(res) };
      return { ok: true, detail: "API key accepted" };
    },
  },
  {
    id: "custom_http",
    category: "custom",
    name: { en: "Custom API", ar: "API مخصص" },
    description: {
      en: "Any other service: a base URL and the credential to call it with.",
      ar: "أي خدمة تانية: رابط أساسي وبيانات الدخول اللي بتتبعت معاه.",
    },
    fields: [
      f("base_url", "Base URL", "الرابط الأساسي", { kind: "url", placeholder: "https://api.example.com" }),
      f("auth_header", "Auth header name", "اسم هيدر التوثيق", { default: "Authorization" }),
      secret("auth_value", "Auth header value", "قيمة هيدر التوثيق", {
        placeholder: "Bearer …",
      }),
      f("health_path", "Health-check path", "مسار فحص الاتصال", { required: false, placeholder: "/health" }),
    ],
    test: async ({ config, secrets }, fetch) => {
      let url: URL;
      try {
        url = new URL(config.health_path || "/", config.base_url);
      } catch {
        return { ok: false, detail: "Base URL is not a valid URL." };
      }
      if (url.protocol !== "https:") return { ok: false, detail: "Only https:// URLs are allowed." };
      const res = await fetch(url.toString(), {
        headers: { [config.auth_header || "Authorization"]: secrets.auth_value ?? "" },
      });
      if (res.status >= 400) return { ok: false, detail: await describeFailure(res) };
      return { ok: true, detail: `HTTP ${res.status}` };
    },
  },
];

export function providerById(id: string): ProviderDefinition | undefined {
  return PROVIDERS.find((p) => p.id === id);
}

export const defaultProviderFetch: ProviderFetch = (url, init, timeoutMs = 10_000) => fetchWithTimeout(url, init, timeoutMs);
