import type { Pool } from "pg";

import { runAsServer } from "../../../../infrastructure/supabase/request-context";
import type { AuditWriter } from "../../../platform/audit/types";
import { appWebhookUrl, CHANGE_TOPICS, changesWebhookUrl, orderWebhookUrl, type FoundSubscription, type ShopifyWebhookRegistrar } from "./webhook-registration";

/**
 * Looks after the store's webhook subscriptions. Shopify removes one after
 * repeated failed deliveries and tells nobody; new orders then arrive only
 * with the hourly sync, and nobody would know. So SATURN keeps what it asked
 * for and compares it with what Shopify has, some times a day.
 *
 * Looking only reads. Putting a lost one back is done by the platform
 * administrator, or by itself where SHOPIFY_WEBHOOK_REPAIR=1. No order is
 * lost meanwhile: the sync reads every change since its own mark.
 */
export interface WantedWebhook { topic: string; uri: string }

export function wantedWebhooks(baseUrl: string, tenantId: string, changes: boolean): WantedWebhook[] {
  return [
    { topic: "ORDERS_CREATE", uri: orderWebhookUrl(baseUrl, tenantId) },
    { topic: "APP_UNINSTALLED", uri: appWebhookUrl(baseUrl, tenantId) },
    ...(changes ? CHANGE_TOPICS.map((topic) => ({ topic, uri: changesWebhookUrl(baseUrl, tenantId) })) : []),
  ];
}

/** Asked for and not there. One that points elsewhere does not count: it reaches somebody else. */
export const missingWebhooks = (wanted: readonly WantedWebhook[], found: readonly FoundSubscription[]): WantedWebhook[] =>
  wanted.filter((w) => !found.some((f) => f.topic === w.topic && f.uri === w.uri));

/**
 * For a store linked before SATURN kept the address: what Shopify still has
 * that belongs to this business says where it goes. Null: nothing is left to
 * tell by. "several": two addresses, which a person must look at.
 */
export function adoptedAddress(tenantId: string, found: readonly FoundSubscription[]): { baseUrl: string; changes: boolean } | "several" | null {
  const ours = found.flatMap((f) => {
    const m = /^(https:\/\/[^/]+(?:\/.+)?)\/v1\/webhooks\/shopify\/([^/]+)\/(orders|changes|app)$/.exec(f.uri ?? "");
    return m && m[2] === tenantId ? [{ baseUrl: m[1]!, kind: m[3]! }] : [];
  });
  const bases = [...new Set(ours.map((o) => o.baseUrl))];
  if (bases.length > 1) return "several";
  return bases.length === 1 ? { baseUrl: bases[0]!, changes: ours.some((o) => o.kind === "changes") } : null;
}

export interface WebhookLook {
  state: "whole" | "missing" | "unknown" | "several";
  missing: string[];
  restored: string[];
  /** Why Shopify did not take one back. */
  refused: string[];
}

export class ShopifyWebhookWatch {
  constructor(private readonly deps: {
    pool: Pool;
    registrar: Pick<ShopifyWebhookRegistrar, "subscriptions" | "subscribe">;
    audit?: AuditWriter;
    repair?: boolean;
  }) {}

  /** Called when the link is saved or instant updates change. Never in the way of that. */
  async remember(tenantId: string, shop: string, baseUrl: string, changes?: boolean): Promise<void> {
    if (!baseUrl.startsWith("https://")) return;
    await runAsServer(() => this.deps.pool.query(
      `insert into shopify_webhook_watch as w (organization_id, shop_domain, base_url, wants_changes) values ($1, $2, $3, coalesce($4, false))
       on conflict (organization_id) do update set shop_domain = excluded.shop_domain, base_url = excluded.base_url,
         -- Another store starts without instant updates.
         wants_changes = coalesce($4, w.shop_domain = excluded.shop_domain and w.wants_changes),
         -- A saved link registers them again: whole only from the next look on.
         missing = case when $4 is not null and w.shop_domain = excluded.shop_domain
                        -- Switched off: what is no longer asked for is not missing.
                        then case when $4 or w.missing is null then w.missing else array(select t from unnest(w.missing) as t where t <> all($5::text[])) end end,
         whole_since = case when $4 is not null and w.shop_domain = excluded.shop_domain then w.whole_since end, updated_at = now()`,
      [tenantId, shop, baseUrl.replace(/\/+$/, ""), changes ?? null, CHANGE_TOPICS]));
  }

  /** SATURN took its webhooks away on purpose: nothing is asked for any more. */
  async forget(tenantId: string): Promise<void> {
    await runAsServer(() => this.deps.pool.query("delete from shopify_webhook_watch where organization_id = $1", [tenantId]));
  }

  async runAll(problem: (tenantId: string, error: unknown) => void, stopping: () => boolean = () => false) {
    const stores = (await runAsServer(() => this.deps.pool.query<{ id: string }>(
      "select organization_id as id from shopify_connections where active and auth_type is not null and uninstalled_at is null order by 1"))).rows;
    const sum = { stores: 0, missing: 0, restored: 0 };
    for (const { id } of stores) {
      if (stopping()) break;
      try {
        const look = await this.look(id, this.deps.repair ?? false);
        sum.stores++; sum.missing += look.missing.length; sum.restored += look.restored.length;
      } catch (error) { problem(id, error); }
    }
    return sum;
  }

  /** Compares, and with `repair` asks Shopify again for what is missing, then compares once more. */
  look(tenantId: string, repair: boolean, actor: string | null = null): Promise<WebhookLook> {
    return runAsServer(async () => {
      const link = (await this.deps.pool.query<{ shop: string; base_url: string | null; wants_changes: boolean | null; watched: string | null }>(
        `select c.shop_domain as shop, w.base_url, w.wants_changes, w.shop_domain as watched
           from shopify_connections c left join shopify_webhook_watch w on w.organization_id = c.organization_id
          where c.organization_id = $1 and c.active and c.auth_type is not null and c.uninstalled_at is null`, [tenantId])).rows[0];
      if (!link) throw new Error("The Shopify store is not connected.");
      try {
        let found = await this.deps.registrar.subscriptions(tenantId, link.shop);
        const kept = link.base_url && link.watched === link.shop ? { baseUrl: link.base_url, changes: link.wants_changes === true } : null;
        const wants = kept ?? adoptedAddress(tenantId, found);
        if (!wants || wants === "several") return { state: wants ?? "unknown" as const, missing: [], restored: [], refused: [] };
        if (!kept) await this.remember(tenantId, link.shop, wants.baseUrl, wants.changes);
        const wanted = wantedWebhooks(wants.baseUrl, tenantId, wants.changes);
        const lost = missingWebhooks(wanted, found);
        const refused: string[] = [];
        if (repair && lost.length > 0) {
          for (const w of lost) {
            const error = await this.deps.registrar.subscribe(tenantId, link.shop, w.topic, w.uri);
            if (error) refused.push(`${w.topic}: ${error}`);
          }
          // What counts is what Shopify has now, not what it answered.
          found = await this.deps.registrar.subscriptions(tenantId, link.shop);
        }
        const missing = missingWebhooks(wanted, found).map((w) => w.topic);
        const restored = lost.map((w) => w.topic).filter((topic) => !missing.includes(topic));
        await this.deps.pool.query(
          `update shopify_webhook_watch set checked_at = now(), missing = $2, failures = 0, last_error = $3, api_version = $4,
              restored = case when cardinality($5::text[]) > 0 then $5 else restored end,
              restored_at = case when cardinality($5::text[]) > 0 then now() else restored_at end,
              whole_since = case when cardinality($2::text[]) > 0 then null when cardinality($5::text[]) > 0 then now() else coalesce(whole_since, now()) end,
              updated_at = now()
            where organization_id = $1`,
          [tenantId, missing, refused[0]?.slice(0, 500) ?? null, found.find((f) => wanted.some((w) => w.uri === f.uri))?.apiVersion ?? null, restored]);
        if (restored.length > 0) {
          await this.deps.audit?.record({
            tenantId, actorType: actor ? "user" : "system", actorId: actor, action: "shopify.webhooks_restored",
            objectType: "shopify_connection", objectId: tenantId, before: { missing: lost.map((w) => w.topic) }, after: { missing },
          });
        }
        return { state: missing.length > 0 ? "missing" as const : "whole" as const, missing, restored, refused };
      } catch (error) {
        // Not seen is not the same as not there: the last answer stays, with its age.
        await this.deps.pool.query(
          "update shopify_webhook_watch set failures = failures + 1, last_error = $2, updated_at = now() where organization_id = $1",
          [tenantId, (error instanceof Error ? error.message : String(error)).slice(0, 500)]);
        throw error;
      }
    });
  }
}
