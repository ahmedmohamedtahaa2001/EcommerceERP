import type { Pool } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import { graphUrl, metaVersionNotice } from "./meta-api";
import { defaultProviderFetch, type ProviderFetch } from "./providers";
import type { ConnectionService } from "./service";
import { redactSecrets } from "./vault";

/**
 * The WhatsApp templates Meta knows for this business, and whether the ones
 * SATURN uses can really be sent. Reads Meta only: templates are written and
 * submitted at Meta, by a person. A template is never assumed to be approved.
 */

export interface MessageTemplate {
  name: string;
  language: string;
  /** Meta's own word: APPROVED, PENDING, REJECTED, PAUSED, DISABLED… */
  status: string;
  category: string | null;
  body: string | null;
  /** How many values its text needs. */
  values: number;
  /** It also needs something SATURN does not send: a picture, a value in the title or in a button, or named values. */
  needsMore: boolean;
}

/** A place in SATURN that names a template, and how many values it sends. */
export interface TemplateUse {
  /** `confirmation`, `cart_recovery`, or `recipe:<key>`. */
  place: string;
  name: string;
  values: number;
  /** Whether messages are sent from this place now; null when SATURN does not know here. */
  on: boolean | null;
}

export type TemplateState =
  | "ready" | "not_checked" | "old" | "missing" | "other_language" | "not_approved" | "wrong_values" | "needs_more";

/** Meta can pause or stop a template at any time: after a day its answer is no longer proof. */
export const FRESH_HOURS = 24;

export class TemplateError extends Error {
  constructor(message: string, readonly statusCode: number, readonly code: string) {
    super(message);
    this.name = "TemplateError";
  }
}

type Json = Record<string, unknown>;
const objects = (v: unknown): Json[] => (Array.isArray(v) ? v.filter((x): x is Json => typeof x === "object" && x !== null) : []);
const text = (v: unknown): string => (typeof v === "string" ? v : "");
const slots = (s: string): string[] => [...new Set([...s.matchAll(/\{\{\s*([^{}\s]+)\s*\}\}/g)].map((m) => m[1]!))];

/** One template as Meta lists it; null when it has no name, language or status. Pure. */
export function readTemplate(raw: Json): MessageTemplate | null {
  const name = text(raw.name), language = text(raw.language), status = text(raw.status).toUpperCase();
  if (!name || !language || !status) return null;
  const parts = objects(raw.components);
  const part = (type: string) => parts.find((p) => text(p.type).toUpperCase() === type);
  const body = text(part("BODY")?.text);
  const header = part("HEADER");
  const needs = slots(body);
  const headerNeeds = header !== undefined && (text(header.format).toUpperCase() !== "TEXT" || slots(text(header.text)).length > 0);
  const buttonNeeds = objects(part("BUTTONS")?.buttons).some((b) =>
    slots(text(b.url)).length > 0 || !["URL", "PHONE_NUMBER", "QUICK_REPLY"].includes(text(b.type).toUpperCase()));
  const known = ["BODY", "HEADER", "FOOTER", "BUTTONS"];
  return {
    name, language, status, category: text(raw.category) || null, body: body || null, values: needs.length,
    needsMore: !body || needs.some((n) => !/^\d+$/.test(n)) || headerNeeds || buttonNeeds
      || parts.some((p) => !known.includes(text(p.type).toUpperCase())),
  };
}

/** Whether a template named in SATURN can be sent, by Meta's last answer. Pure. */
export function templateState(
  use: Pick<TemplateUse, "name" | "values">, language: string,
  list: { templates: MessageTemplate[]; checkedAt: Date } | null, now: Date,
): { state: TemplateState; status: string | null } {
  if (!list) return { state: "not_checked", status: null };
  const named = list.templates.filter((t) => t.name === use.name);
  const found = named.find((t) => t.language === language);
  const status = found?.status ?? null;
  // What stops it stays a warning when the answer is old; only "ready" expires.
  if (!found) return { state: named.length > 0 ? "other_language" : "missing", status };
  if (found.status !== "APPROVED") return { state: "not_approved", status };
  if (found.needsMore) return { state: "needs_more", status };
  if (found.values !== use.values) return { state: "wrong_values", status };
  if (now.getTime() - list.checkedAt.getTime() > FRESH_HOURS * 3_600_000) return { state: "old", status };
  return { state: "ready", status };
}

const MAX_PAGES = 20;

export class TemplateRegistry {
  constructor(private readonly deps: {
    pool: Pool;
    connections: Pick<ConnectionService, "credentialsFor">;
    /** The other places that name templates (automatic messages). */
    uses?: (tenantId: string) => Promise<TemplateUse[]>;
    fetch?: ProviderFetch;
    now?: () => Date;
  }) {}

  async overview(tenantId: string) {
    const creds = await this.deps.connections.credentialsFor(tenantId, "whatsapp_cloud");
    const account = creds?.config.business_account_id?.trim() || null;
    const language = creds?.config.template_language || "ar";
    const row = await withOrg(this.deps.pool, tenantId, async (c) => (await c.query<{ account_id: string; templates: MessageTemplate[]; checked_at: Date }>(
      "select account_id, templates, checked_at from message_template_lists where organization_id = $1", [tenantId])).rows[0]);
    // An answer about another WhatsApp account says nothing about this one.
    const list = row && row.account_id === account ? { templates: row.templates, checkedAt: row.checked_at } : null;
    const uses: TemplateUse[] = [
      ...(["confirmation", "cart_recovery"] as const).flatMap((place) => {
        const name = creds?.config[`${place}_template`]?.trim();
        return name ? [{ place, name, values: 3, on: null }] : [];
      }),
      ...((await this.deps.uses?.(tenantId)) ?? []),
    ];
    const now = this.deps.now?.() ?? new Date();
    return {
      connected: creds !== null,
      /** Meta ends each version of its interface; near the end SATURN needs an update. */
      apiNotice: metaVersionNotice(now),
      hasAccount: account !== null,
      language,
      checkedAt: list?.checkedAt ?? null,
      templates: list?.templates ?? [],
      uses: uses.map((u) => ({ ...u, ...templateState(u, language, list, now) })),
    };
  }

  /** Asks Meta for the whole list. Half an answer is not kept: the last full one stays. */
  async check(tenantId: string, userId: string | null): Promise<{ count: number; approved: number }> {
    const creds = await this.deps.connections.credentialsFor(tenantId, "whatsapp_cloud");
    if (!creds) throw new TemplateError("Connect WhatsApp first.", 409, "template-not-connected");
    const account = creds.config.business_account_id?.trim();
    if (!account) throw new TemplateError("Add the WhatsApp Business account ID to the connection.", 409, "template-no-account");
    const found = new Map<string, MessageTemplate>();
    const failed = (why: string) => new TemplateError(redactSecrets(`Meta did not give the list: ${why}`, creds.secrets).slice(0, 300), 502, "template-check-failed");
    let after: string | null = null;
    for (let page = 1; ; page += 1) {
      if (page > MAX_PAGES) throw failed("it is longer than SATURN reads.");
      const query = new URLSearchParams({ limit: "100", ...(after ? { after } : {}) });
      let body: Json | null;
      try {
        const res = await (this.deps.fetch ?? defaultProviderFetch)(`${graphUrl(account, "message_templates")}?${query}`,
          { headers: { authorization: `Bearer ${creds.secrets.access_token}` } });
        body = (await res.json().catch(() => null)) as Json | null;
        if (!res.ok) throw failed(text((body?.error as Json | undefined)?.message) || `HTTP ${res.status}`);
      } catch (error) {
        throw error instanceof TemplateError ? error : failed((error as Error).message);
      }
      if (!Array.isArray(body?.data)) throw failed("the answer can't be read.");
      for (const raw of objects(body.data)) {
        const t = readTemplate(raw);
        if (t) found.set(`${t.name}\n${t.language}`, t);
      }
      const paging = body.paging as { next?: unknown; cursors?: { after?: unknown } } | undefined;
      if (!paging?.next) break;
      const next: string = text(paging.cursors?.after);
      if (!next || next === after) throw failed("the next page can't be read.");
      after = next;
    }
    const templates = [...found.values()].sort((a, b) => a.name.localeCompare(b.name) || a.language.localeCompare(b.language));
    await withOrg(this.deps.pool, tenantId, (c) => c.query(
      `insert into message_template_lists (organization_id, account_id, templates, checked_by) values ($1, $2, $3, $4)
       on conflict (organization_id) do update set account_id = excluded.account_id, templates = excluded.templates,
         checked_by = excluded.checked_by, checked_at = now()`,
      [tenantId, account, JSON.stringify(templates), userId]));
    return { count: templates.length, approved: templates.filter((t) => t.status === "APPROVED").length };
  }
}
