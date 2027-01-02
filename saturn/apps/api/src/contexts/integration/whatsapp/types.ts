import type { DeliveryUpdate } from "../connections/message-log";
import type { InboundText } from "./meta/webhook";
import type { InboundMessage } from "../connections/threads";

/**
 * The port between SATURN and whoever carries its WhatsApp messages.
 *
 * Modules never see this: they call `OrgMessenger.send` (or queue a message in
 * `MessageOutbox`) with plain words, buttons and a picture. The messenger asks
 * the gateway which provider the business uses, turns the message into a
 * `Content` that provider can carry (`compose.ts`), and hands it to the
 * adapter. Everything that comes back has one shape, whoever sent it.
 *
 * A new provider is: an entry in `connections/providers.ts` (its settings and
 * secrets), an adapter that implements `WhatsAppAdapter`, and a line in
 * `gateway.ts`. See docs/architecture/whatsapp-messaging.md.
 */
export const WHATSAPP_PROVIDERS = ["whatsapp_cloud", "whatsapp_openwa"] as const;
export type WhatsAppProviderId = (typeof WHATSAPP_PROVIDERS)[number];

export const MEDIA_KINDS = ["image", "video", "audio", "document"] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

/** What a provider can really do. Nobody may assume that two can do the same. */
export interface Capabilities {
  /** Approved templates exist, and are needed once the free window is over. */
  templates: boolean;
  /** Buttons and lists. Without them the choices are written as numbered lines. */
  choices: boolean;
  /** Hours after the customer's last message in which free words may be sent; null: no such rule. */
  freeWindowHours: number | null;
  /** The same message with the same key is never sent twice, so an unclear send may be tried again. */
  safeRepeat: boolean;
  /** The phone is linked by scanning a code, and can be logged out. */
  session: boolean;
  media: readonly MediaKind[];
  maxText: number;
  maxCaption: number;
  /** Least time between two queued messages of one business. */
  gapMs: number;
}

/** A message as a provider gets it: already checked against its capabilities. */
export type Content =
  | { kind: "text"; text: string }
  | { kind: "template"; name: string; language: string; params: string[] }
  | { kind: "buttons"; text: string; buttons: { id: string; title: string }[] }
  | { kind: "list"; text: string; open: string; rows: { id: string; title: string }[] }
  | { kind: "media"; media: MediaKind; url: string; caption?: string; filename?: string };

export interface Envelope {
  /** International: "+2010…". */
  to: string;
  content: Content;
  /** The provider's number of the message this one answers. */
  replyTo?: string;
  /** Names this message for good: the same key is the same message. */
  key?: string;
}

/** A connection's settings and secrets, as the vault gives them to server code. */
export interface ProviderAccount {
  connectionId: string;
  config: Record<string, string>;
  secrets: Record<string, string>;
}

/**
 * How a connection stands:
 *  - `ready`: messages can go out;
 *  - `limited`: they can, but something needs a look (quality, limits, payment);
 *  - `connecting`: wait;
 *  - `needs_login`: a person must scan the code;
 *  - `stopped`: switched off at the provider;
 *  - `blocked`: WhatsApp restricted the account or number;
 *  - `misconfigured`: wrong key, number or rights, or a version too old;
 *  - `unreachable`: no answer from the provider.
 */
export const LIVE_STATES = ["ready", "limited", "connecting", "needs_login", "stopped", "blocked", "misconfigured", "unreachable"] as const;
export type LiveState = (typeof LIVE_STATES)[number];

export interface ConnectionHealth {
  state: LiveState;
  /** Stable words the screen translates, e.g. "quality_red", "key_refused". */
  problems: string[];
  /** The provider's own explanation, without secrets. */
  detail: string | null;
  /** Whose number it is, as the provider says: "Shop · +20…". */
  identity: string | null;
  /** Facts worth showing: version, quality, limit. */
  facts: Record<string, string>;
}

/** What a webhook, or a look at what was missed, brought. */
export interface ProviderNews {
  /** What became of messages we sent. */
  reports: (DeliveryUpdate & { /** The key we sent it with, when the provider gives it back. */ key?: string })[];
  /** Every message a customer wrote, for the thread. */
  messages: InboundMessage[];
  /** Those of them with words or a tapped choice, for whoever asked something. */
  answers: InboundText[];
  /** People whose number the provider does not tell. */
  withoutNumber: { messageId: string; userId: string | null; text: string | null }[];
  /** They asked WhatsApp itself to get no more offers from this business. */
  stops: { phone: string; ref: string }[];
  /** The account, not one message, has a problem. */
  accountProblem: string | null;
  /** The connection itself changed: look at it now. */
  lookAgain: boolean;
  /** Parts about another number: not ours to read. */
  foreign: number;
  /** More was missed than could be fetched: the oldest are not here. */
  cutShort?: true;
}

export const noNews = (): ProviderNews => ({
  reports: [], messages: [], answers: [], withoutNumber: [], stops: [], accountProblem: null, lookAgain: false, foreign: 0,
});

export interface CustomerFile {
  bytes: Buffer;
  /** As the provider says; the caller decides what a browser may open. */
  mime: string;
}

export interface SessionControl {
  /** Brings the session up. Safe to ask twice. */
  start(account: ProviderAccount): Promise<void>;
  /** Takes it down; the login is kept. */
  stop(account: ProviderAccount): Promise<void>;
  /** The code to scan, as a PNG data address; null when there is none to scan now. */
  qr(account: ProviderAccount): Promise<string | null>;
}

export interface WhatsAppAdapter {
  readonly id: WhatsAppProviderId;
  /** For messages to people: "WhatsApp", "OpenWA". */
  readonly name: string;
  readonly capabilities: Capabilities;

  /**
   * Hands one message over. Resolves only when the provider took it and gave
   * it a number: that is not yet delivery. Every failure is a `MessagingError`
   * that says whether trying again is safe. Secrets never appear in its words.
   */
  send(account: ProviderAccount, message: Envelope): Promise<{ messageId: string }>;

  /** Looks, changes nothing, never throws: a fault is an answer. */
  health(account: ProviderAccount): Promise<ConnectionHealth>;

  /** Whether this webhook really comes from the provider. Over the bytes as they came. */
  verifyWebhook(rawBody: string | undefined, headers: Record<string, unknown>, account: ProviderAccount): boolean;
  /** One value for every copy of the same delivery. */
  deliveryKey(rawBody: string, body: unknown): string;
  /** The webhook without what must not be stored (whole files). */
  trim(body: unknown): unknown;
  /** Reads a verified webhook. Pure; what is not in the known shape is passed over. */
  read(body: unknown, account: ProviderAccount, now: Date): ProviderNews;

  /** A customer's file, when somebody opens it. */
  file(account: ProviderAccount, fileId: string): Promise<CustomerFile>;

  /** What came in or changed since then, for a provider whose webhooks can get lost. */
  catchUp?(account: ProviderAccount, since: Date, now: Date): Promise<ProviderNews>;
  session?: SessionControl;
}
