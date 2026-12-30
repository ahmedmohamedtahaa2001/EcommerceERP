import type { Pool, PoolClient } from "pg";

import { ACCOUNT_WAIT_MINUTES, failureOf, type MessagingError, retryAfterMinutes, type OrgMessenger } from "../../integration/connections/messaging";
import type { TemplateUse } from "../../integration/connections/templates";
import { runAsServer } from "../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../infrastructure/supabase/with-org";

/**
 * Automation recipes (Nexus comparison: "one business event, one clear next
 * action" instead of a blank canvas). Customer recipes message the customer
 * on WhatsApp / SMS; team recipes alert the team on Telegram.
 *
 * recipe_runs is the queue (G25). One row per event, claimed before it is
 * sent: queued → sending → accepted | failed | uncertain | skipped. Only a
 * clear "not taken, try later" is tried again, up to a limit; "uncertain" (no
 * clear answer, or the server stopped in the middle) waits for a person, as a
 * second try could reach the customer twice. "accepted" is the provider's
 * word that it took the message; "delivered" comes only from its report.
 */

export const RECIPES = {
  // `stillTrue`: the message is sent only while the order is in one of these.
  order_confirmed: { audience: "customer", status: "confirmed", stillTrue: ["confirmed", "allocated", "label_created"] },
  order_shipped: { audience: "customer", status: "shipped", stillTrue: ["shipped", "out_for_delivery"] },
  cash_reminder: { audience: "customer", status: "out_for_delivery", stillTrue: ["out_for_delivery"] },
  refused_alert: { audience: "team", status: "returned_to_sender", stillTrue: null },
  return_alert: { audience: "team", status: null, stillTrue: null },
} as const;
export type RecipeKey = keyof typeof RECIPES;
export const RECIPE_KEYS = Object.keys(RECIPES) as RecipeKey[];

export interface RecipeSetting {
  enabled: boolean;
  /** Message with placeholders: {name} {order} {amount} {tracking} {reason}. */
  ar: string;
  en: string;
  /** Approved WhatsApp template; its {{1}}, {{2}}… are the placeholders in the order the message uses them. */
  template?: string;
}
export interface RecipeSettings {
  lang: "ar" | "en";
  recipes: Record<RecipeKey, RecipeSetting>;
}

export const DEFAULT_RECIPES: RecipeSettings = {
  lang: "ar",
  recipes: {
    order_confirmed: {
      enabled: false,
      ar: "أهلاً {name}، طلبك {order} اتأكد وبيتجهز دلوقتي. شكراً لثقتك!",
      en: "Hi {name}, your order {order} is confirmed and being prepared. Thank you!",
    },
    order_shipped: {
      enabled: false,
      ar: "طلبك {order} اتشحن 🚚 رقم الشحنة: {tracking}",
      en: "Your order {order} has shipped 🚚 Tracking number: {tracking}",
    },
    cash_reminder: {
      enabled: false,
      ar: "طلبك {order} خرج مع المندوب النهارده. جهّز {amount} من فضلك 🙏",
      en: "Your order {order} is out for delivery today. Please have {amount} ready 🙏",
    },
    refused_alert: {
      enabled: false,
      ar: "⚠️ الطلب {order} اترفض عند الباب ({name}). راجعه قبل ما يرجع المخزن.",
      en: "⚠️ Order {order} was refused at the door ({name}). Review it before it comes back.",
    },
    return_alert: {
      enabled: false,
      ar: "↩️ طلب إرجاع جديد للطلب {order} ({name}) — السبب: {reason}",
      en: "↩️ New return request for order {order} ({name}) — reason: {reason}",
    },
  },
};
export const RECIPES_KEY = "automation.recipes";
const LOOKBACK_HOURS = 24;
/** One pass sends at most this many, so a backlog doesn't hold the timer. */
const PER_PASS = 200;
/** A send that has been "in progress" longer than this was cut off. */
const CUT_OFF_MINUTES = 10;

export class RecipeRunError extends Error {
  constructor(message: string, readonly statusCode: 404 | 409, readonly code: string) {
    super(message);
    this.name = "RecipeRunError";
  }
}

export function resolveRecipes(stored: Partial<RecipeSettings> | null | undefined): RecipeSettings {
  const recipes = { ...DEFAULT_RECIPES.recipes };
  for (const key of RECIPE_KEYS) {
    const s = stored?.recipes?.[key];
    if (!s) continue;
    recipes[key] = {
      enabled: s.enabled === true,
      ar: typeof s.ar === "string" && s.ar.trim() ? s.ar.trim().slice(0, 1000) : DEFAULT_RECIPES.recipes[key].ar,
      en: typeof s.en === "string" && s.en.trim() ? s.en.trim().slice(0, 1000) : DEFAULT_RECIPES.recipes[key].en,
      ...(typeof s.template === "string" && /^[a-z0-9_]{1,512}$/.test(s.template.trim()) ? { template: s.template.trim() } : {}),
    };
  }
  return { lang: stored?.lang === "en" ? "en" : "ar", recipes };
}

export function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(name|order|amount|tracking|reason)\}/g, (_, k: string) => vars[k] ?? "");
}

/** The values of a WhatsApp template, in the order the message names them. Meta refuses empty ones. */
export function templateValues(template: string, vars: Record<string, string>): string[] {
  return [...template.matchAll(/\{(name|order|amount|tracking|reason)\}/g)].map((m) => vars[m[1]!]?.trim() || "—");
}

const lastDigits = (phone: string | null) => (phone && phone !== "team" ? `…${phone.slice(-4)}` : phone);

interface Claimed {
  id: string;
  recipe: RecipeKey;
  attempts: number;
}
interface Due {
  orderStatus: string;
  orderNumber: string;
  name: string | null;
  phone: string;
  amountMinor: number;
  /** The order's currency: amounts in messages are shown in it. */
  currency: string;
  tracking: string | null;
  reason: string | null;
}

export class RecipeService {
  constructor(
    private readonly deps: {
      pool: Pool;
      messenger: OrgMessenger;
      settings: {
        get<T>(tenantId: string, key: string, fallback: T): Promise<T>;
        set<T>(tenantId: string, key: string, value: T): Promise<T>;
      };
    },
  ) {}

  async getSettings(tenantId: string): Promise<RecipeSettings> {
    return resolveRecipes(await this.deps.settings.get<Partial<RecipeSettings>>(tenantId, RECIPES_KEY, {}));
  }

  /** Which WhatsApp templates the messages name, for the check with Meta. */
  async templateUses(tenantId: string): Promise<TemplateUse[]> {
    const { lang, recipes } = await this.getSettings(tenantId);
    return RECIPE_KEYS.flatMap((key) => {
      const r = recipes[key];
      return r.template && RECIPES[key].audience === "customer"
        ? [{ place: `recipe:${key}`, name: r.template, values: templateValues(r[lang], {}).length, on: r.enabled }] : [];
    });
  }

  async saveSettings(tenantId: string, input: unknown): Promise<RecipeSettings> {
    const settings = resolveRecipes(input as Partial<RecipeSettings>);
    await this.deps.settings.set(tenantId, RECIPES_KEY, settings);
    return settings;
  }

  /** What each message did, newest first; `problems` keeps only those a person should look at. */
  async runs(tenantId: string, options: { problems?: boolean; limit?: number } = {}) {
    return withOrg(this.deps.pool, tenantId, async (c) => {
      const { rows } = await c.query(
        `select * from (
           select r.*, o.order_number, d.error_code as report_code, d.error_detail as report_detail, r.expires_at > now() as in_time,
                  case when r.status in ('sent', 'accepted') then coalesce(d.status, 'accepted') else r.status end as state
             from recipe_runs r left join orders o on o.id = r.order_id
             left join message_deliveries d on d.organization_id = r.organization_id and d.channel = r.channel and d.provider_message_id = r.provider_message_id
            where r.organization_id = $1) x
          where not $3 or x.state in ('failed', 'uncertain') order by x.created_at desc limit $2`,
        [tenantId, options.limit ?? 200, options.problems ?? false],
      );
      return rows.map((r) => ({
        id: r.id, recipe: r.recipe, state: r.state, channel: r.channel, recipient: lastDigits(r.recipient),
        code: r.report_code ?? r.error_code, detail: r.report_detail ?? r.detail, body: r.body,
        attempts: r.attempts, nextAttemptAt: r.status === "queued" ? r.next_attempt_at : null,
        canRetry: r.in_time === true && ["failed", "uncertain"].includes(r.state),
        createdAt: r.created_at, updatedAt: r.updated_at, orderNumber: r.order_number, orderId: r.order_id,
      }));
    });
  }

  /**
   * A person asks for one more round. An uncertain one may already have
   * arrived, so it needs them to say they know that.
   */
  async retry(tenantId: string, runId: string, mayRepeat: boolean): Promise<{ id: string; before: string }> {
    const settings = await this.getSettings(tenantId);
    return this.server(async (c) => {
      await c.query("begin");
      try {
        const run = /^[0-9a-f-]{36}$/i.test(runId)
          ? (await c.query<{ status: string; recipe: RecipeKey; in_time: boolean | null; reported: string | null }>(
              `select r.status, r.recipe, r.expires_at > now() as in_time,
                      (select d.status from message_deliveries d where d.organization_id = r.organization_id and d.channel = r.channel and d.provider_message_id = r.provider_message_id) as reported
                 from recipe_runs r where r.organization_id = $1 and r.id = $2 for update of r`, [tenantId, runId])).rows[0]
          : undefined;
        if (!run) throw new RecipeRunError("Message not found.", 404, "recipe-run-missing");
        const before = run.reported === "failed" ? "failed" : run.status;
        if (before !== "failed" && before !== "uncertain") throw new RecipeRunError("Only a message that failed can be sent again.", 409, "recipe-run-not-failed");
        if (!run.in_time) throw new RecipeRunError("It is too late: this message is no longer true.", 409, "recipe-run-expired");
        if (!settings.recipes[run.recipe]?.enabled) throw new RecipeRunError("This message is switched off.", 409, "recipe-off");
        if (before === "uncertain" && !mayRepeat) throw new RecipeRunError("The customer may already have this message.", 409, "recipe-run-uncertain");
        await c.query(
          `update recipe_runs set status = 'queued', attempts = 0, next_attempt_at = now(), claimed_at = null, provider_message_id = null, updated_at = now() where id = $1`, [runId]);
        await c.query("commit");
        return { id: runId, before };
      } catch (error) {
        await c.query("rollback");
        throw error;
      }
    });
  }

  /**
   * Runs every enabled recipe for every business, for events of the last
   * 24 hours that haven't been handled yet. Called on a timer.
   */
  async runAll(): Promise<{ businesses: number; runs: number }> {
    const orgs = await runAsServer(async () => {
      const client = await this.deps.pool.connect();
      try {
        return (
          await client.query<{ organization_id: string }>(
            `select organization_id from tenant_settings where key = $1`,
            [RECIPES_KEY],
          )
        ).rows.map((r) => r.organization_id);
      } finally {
        client.release();
      }
    });
    let runs = 0;
    let failed: unknown;
    for (const org of orgs) {
      // One business that can't be read must not silence the others.
      try {
        runs += await this.runFor(org);
      } catch (error) {
        failed ??= error;
      }
    }
    if (failed) throw failed;
    return { businesses: orgs.length, runs };
  }

  /**
   * One pass for one business: note new events, close what is too late, then
   * send what is due. Returns how many messages were tried or closed.
   */
  async runFor(tenantId: string): Promise<number> {
    const settings = await this.getSettings(tenantId);
    const on = RECIPE_KEYS.filter((k) => settings.recipes[k].enabled);
    let count = await this.server(async (c) => {
      for (const key of on) await this.note(c, tenantId, key);
      return this.closeOld(c, tenantId, on);
    });
    const customers = on.filter((k) => RECIPES[k].audience === "customer");
    const team = on.filter((k) => RECIPES[k].audience === "team");
    let ready: RecipeKey[] = [];
    for (const [keys, reachable] of [
      [customers, customers.length > 0 && (await this.deps.messenger.canReach(tenantId))],
      [team, team.length > 0 && (await this.deps.messenger.canAlertTeam(tenantId))],
    ] as const) {
      if (reachable) ready.push(...keys);
      else if (keys.length > 0) await this.server((c) => c.query("update recipe_runs set status = 'not_connected', updated_at = now() where organization_id = $1 and recipe = any($2) and status = 'queued'", [tenantId, keys]));
    }
    for (let i = 0; i < PER_PASS && ready.length > 0; i++) {
      const run = await this.claim(tenantId, ready);
      if (!run) break;
      // Its account or template takes nothing now: the rest of this recipe waits for the next pass.
      if (await this.send(tenantId, run, settings.recipes[run.recipe], settings.lang) === "account") ready = ready.filter((k) => k !== run.recipe);
      count++;
    }
    return count;
  }

  private async server<T>(work: (c: PoolClient) => Promise<T>): Promise<T> {
    return runAsServer(async () => {
      const client = await this.deps.pool.connect();
      try {
        return await work(client);
      } finally {
        client.release();
      }
    });
  }

  /** One row per event, however often this runs: the unique key is (business, recipe, event). */
  private async note(c: PoolClient, tenantId: string, key: RecipeKey): Promise<void> {
    if (key === "return_alert") {
      await c.query(
        `insert into recipe_runs (organization_id, recipe, source_id, order_id, status, next_attempt_at, expires_at)
         select $1, $2, r.id, r.order_id, 'queued', now(), r.created_at + interval '24 hours'
           from returns r where r.organization_id = $1 and r.created_at > now() - make_interval(hours => $3) order by r.created_at limit 500
         on conflict do nothing`, [tenantId, key, LOOKBACK_HOURS]);
      return;
    }
    await c.query(
      `insert into recipe_runs (organization_id, recipe, source_id, order_id, status, next_attempt_at, expires_at)
       select $1, $2, e.id, e.order_id, 'queued', now(),
              -- "Out for delivery today" is true only until the day ends.
              case when $2 = 'cash_reminder' then ((e.created_at at time zone 'Africa/Cairo')::date + 1)::timestamp at time zone 'Africa/Cairo'
                   else e.created_at + interval '24 hours' end
         from order_events e
        where e.organization_id = $1 and e.to_status = $4
          -- Steps passed over on the way (never really happened on their own) send nothing.
          and coalesce(e.metadata ->> 'implied', 'false') <> 'true' and e.created_at > now() - make_interval(hours => $3)
          and not exists (select 1 from recipe_runs x where x.organization_id = $1 and x.recipe = $2 and x.source_id = e.id)
        order by e.created_at limit 500
       on conflict do nothing`, [tenantId, key, LOOKBACK_HOURS, RECIPES[key].status]);
  }

  private async closeOld(c: PoolClient, tenantId: string, on: RecipeKey[]): Promise<number> {
    const cut = await c.query(
      `update recipe_runs set status = 'uncertain', error_code = 'cut_off', updated_at = now()
        where organization_id = $1 and status = 'sending' and claimed_at < now() - make_interval(mins => $2)`, [tenantId, CUT_OFF_MINUTES]);
    const old = await c.query(
      `update recipe_runs set updated_at = now(),
              status = case when recipe <> all($2) or (status = 'queued' and attempts = 0) then 'skipped' else 'failed' end,
              error_code = case when recipe <> all($2) then 'turned_off' when status = 'not_connected' then 'no_channel' else 'expired' end
        where organization_id = $1 and status in ('queued', 'not_connected') and (expires_at <= now() or recipe <> all($2))`, [tenantId, on]);
    return (cut.rowCount ?? 0) + (old.rowCount ?? 0);
  }

  /** Takes the next due message for this process alone, and writes that down before anything is sent. */
  private async claim(tenantId: string, keys: RecipeKey[]): Promise<Claimed | null> {
    return this.server(async (c) =>
      (await c.query<Claimed>(
        `update recipe_runs set status = 'sending', attempts = attempts + 1, claimed_at = now(), updated_at = now()
          where id = (select id from recipe_runs
                       where organization_id = $1 and recipe = any($2) and status in ('queued', 'not_connected') and (next_attempt_at is null or next_attempt_at <= now())
                       order by created_at, id limit 1 for update skip locked)
        returning id, recipe, attempts`, [tenantId, keys])).rows[0] ?? null);
  }

  /** The order as it is now, not as it was when the event happened. */
  private async read(tenantId: string, runId: string): Promise<Due | null> {
    return this.server(async (c) => {
      const r = (await c.query(
        `select o.status, o.order_number, o.currency, cu.full_name as name, cu.phone,
                coalesce((select p.amount_minor from payments p where p.order_id = o.id and p.method = 'cod' limit 1), 0) as amount,
                (select s.tracking_number from shipments s where s.order_id = o.id and s.tracking_number is not null
                  order by s.created_at desc limit 1) as tracking,
                (select t.reason_code from returns t where t.id = r.source_id) as reason
           from recipe_runs r join orders o on o.id = r.order_id join customers cu on cu.id = o.customer_id
          where r.organization_id = $1 and r.id = $2`, [tenantId, runId])).rows[0];
      return r ? {
        orderStatus: r.status, orderNumber: r.order_number, name: r.name, phone: r.phone,
        amountMinor: Number(r.amount), currency: r.currency, tracking: r.tracking, reason: r.reason,
      } : null;
    });
  }

  private async send(tenantId: string, run: Claimed, recipe: RecipeSetting, lang: "ar" | "en"): Promise<void | "account"> {
    const spec = RECIPES[run.recipe];
    const due = await this.read(tenantId, run.id);
    const stillTrue: readonly string[] | null = spec.stillTrue;
    const skip = !due ? "order_gone"
      : stillTrue && !stillTrue.includes(due.orderStatus) ? "order_moved"
        : run.recipe === "cash_reminder" && due.amountMinor === 0 ? "prepaid"
          : spec.audience === "customer" && !due.phone ? "no_phone" : null;
    if (!due || skip) return this.done(run, { status: "skipped", code: skip });

    // In the order's own currency.
    const amount = new Intl.NumberFormat(lang === "ar" ? "ar-EG" : "en-EG", { style: "currency", currency: due.currency, maximumFractionDigits: 0 })
      .format(due.amountMinor / 100);
    const vars = { name: due.name ?? "", order: due.orderNumber, amount, tracking: due.tracking ?? "—", reason: due.reason ?? "—" };
    const body = fill(recipe[lang], vars);
    const recipient = spec.audience === "customer" ? due.phone : "team";
    try {
      if (spec.audience === "customer") {
        const r = await this.deps.messenger.send(tenantId, {
          to: due.phone, body,
          ...(recipe.template ? { templateName: recipe.template, templateParams: templateValues(recipe[lang], vars) } : {}),
        });
        // Disconnected between the check and the send: it waits, as nothing went out.
        if (r.channel === "simulated") return await this.done(run, { status: "not_connected", body, recipient });
        await this.done(run, { status: "accepted", body, recipient, channel: r.channel, messageId: r.providerMessageId });
      } else {
        const ok = await this.deps.messenger.sendTelegram(tenantId, body);
        await this.done(run, { status: ok ? "accepted" : "not_connected", body, recipient, channel: ok ? "telegram" : null });
      }
    } catch (error) {
      const failure = failureOf(error);
      const wait = failure === "temporary" ? retryAfterMinutes(run.attempts) : failure === "account" ? ACCOUNT_WAIT_MINUTES : null;
      await this.done(run, {
        status: failure === "uncertain" ? "uncertain" : wait === null ? "failed" : "queued",
        body, recipient, wait,
        code: failure === "temporary" && wait === null ? "tries_used" : failure === "uncertain" ? "no_answer" : ((error as MessagingError).providerCode ?? failure),
        detail: (error as Error).message.slice(0, 300),
      });
      if (failure === "account") return "account";
    }
  }

  private async done(run: Claimed, r: {
    status: "accepted" | "skipped" | "failed" | "uncertain" | "queued" | "not_connected";
    code?: string | null; detail?: string | null; body?: string; recipient?: string; channel?: string | null; messageId?: string | null; wait?: number | null;
  }): Promise<void> {
    await this.server((c) => c.query(
      `update recipe_runs set status = $2, error_code = $3, detail = $4, body = coalesce($5, body), recipient = coalesce($6, recipient),
              channel = $7, provider_message_id = $8, next_attempt_at = now() + make_interval(mins => $9), updated_at = now()
        where id = $1 and status = 'sending'`,
      [run.id, r.status, r.code ?? null, r.detail ?? null, r.body?.slice(0, 1500) ?? null, r.recipient ?? null, r.channel ?? null, r.messageId ?? null, r.wait ?? (r.status === "not_connected" ? 5 : 0)]));
  }
}
