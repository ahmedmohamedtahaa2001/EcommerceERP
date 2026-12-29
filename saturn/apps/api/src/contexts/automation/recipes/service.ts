import type { Pool } from "pg";

import type { OrgMessenger } from "../../integration/connections/messaging";
import { runAsServer } from "../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../infrastructure/supabase/with-org";

/**
 * Automation recipes (Nexus comparison: "one business event, one clear next
 * action" instead of a blank canvas). Customer recipes message the customer
 * on WhatsApp / SMS; team recipes alert the team on Telegram. Each run is
 * logged once per source event, so the runner can safely repeat.
 */

export const RECIPES = {
  order_confirmed: { audience: "customer", status: "confirmed" },
  order_shipped: { audience: "customer", status: "shipped" },
  cash_reminder: { audience: "customer", status: "out_for_delivery" },
  refused_alert: { audience: "team", status: "returned_to_sender" },
  return_alert: { audience: "team", status: null },
} as const;
export type RecipeKey = keyof typeof RECIPES;
export const RECIPE_KEYS = Object.keys(RECIPES) as RecipeKey[];

export interface RecipeSetting {
  enabled: boolean;
  /** Message with placeholders: {name} {order} {amount} {tracking} {reason}. */
  ar: string;
  en: string;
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

export function resolveRecipes(stored: Partial<RecipeSettings> | null | undefined): RecipeSettings {
  const recipes = { ...DEFAULT_RECIPES.recipes };
  for (const key of RECIPE_KEYS) {
    const s = stored?.recipes?.[key];
    if (!s) continue;
    recipes[key] = {
      enabled: s.enabled === true,
      ar: typeof s.ar === "string" && s.ar.trim() ? s.ar.trim().slice(0, 1000) : DEFAULT_RECIPES.recipes[key].ar,
      en: typeof s.en === "string" && s.en.trim() ? s.en.trim().slice(0, 1000) : DEFAULT_RECIPES.recipes[key].en,
    };
  }
  return { lang: stored?.lang === "en" ? "en" : "ar", recipes };
}

export function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(name|order|amount|tracking|reason)\}/g, (_, k: string) => vars[k] ?? "");
}

interface Due {
  sourceId: string;
  orderId: string;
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

  async saveSettings(tenantId: string, input: unknown): Promise<RecipeSettings> {
    const settings = resolveRecipes(input as Partial<RecipeSettings>);
    await this.deps.settings.set(tenantId, RECIPES_KEY, settings);
    return settings;
  }

  /** The run inspector: what each recipe did, newest first. */
  async runs(tenantId: string, limit = 200) {
    return withOrg(this.deps.pool, tenantId, async (c) => {
      const { rows } = await c.query(
        `select r.id, r.recipe, r.status, r.channel, r.recipient, r.detail, r.created_at, o.order_number, r.order_id
           from recipe_runs r left join orders o on o.id = r.order_id
          where r.organization_id = $1 order by r.created_at desc limit $2`,
        [tenantId, limit],
      );
      return rows.map((r) => ({
        id: r.id, recipe: r.recipe, status: r.status, channel: r.channel, recipient: r.recipient,
        detail: r.detail, createdAt: r.created_at, orderNumber: r.order_number, orderId: r.order_id,
      }));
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
    for (const org of orgs) runs += await this.runFor(org);
    return { businesses: orgs.length, runs };
  }

  /** Runs the enabled recipes of one business. Returns how many runs were logged. */
  async runFor(tenantId: string): Promise<number> {
    const settings = await this.getSettings(tenantId);
    let count = 0;
    for (const key of RECIPE_KEYS) {
      const recipe = settings.recipes[key];
      if (!recipe.enabled) continue;
      for (const due of await this.due(tenantId, key)) {
        count += await this.execute(tenantId, key, recipe[settings.lang], settings.lang, due);
      }
    }
    return count;
  }

  private async due(tenantId: string, key: RecipeKey): Promise<Due[]> {
    const spec = RECIPES[key];
    return runAsServer(async () => {
      const client = await this.deps.pool.connect();
      try {
        const common = `o.id as order_id, o.order_number, o.currency, cu.full_name as name, cu.phone,
            coalesce((select p.amount_minor from payments p where p.order_id = o.id and p.method = 'cod'), 0) as amount,
            (select s.tracking_number from shipments s where s.order_id = o.id and s.tracking_number is not null
              order by s.created_at desc limit 1) as tracking`;
        const sql =
          key === "return_alert"
            ? `select r.id as source_id, ${common}, r.reason_code as reason
                 from returns r join orders o on o.id = r.order_id join customers cu on cu.id = o.customer_id
                where r.organization_id = $1 and r.created_at > now() - make_interval(hours => $2)
                  and not exists (select 1 from recipe_runs x where x.organization_id = $1 and x.recipe = $3 and x.source_id = r.id)
                order by r.created_at limit 200`
            : `select e.id as source_id, ${common}, null as reason
                 from order_events e join orders o on o.id = e.order_id join customers cu on cu.id = o.customer_id
                where e.organization_id = $1 and e.to_status = $4
                  -- Steps passed over on the way (never really happened on their own) send nothing.
                  and coalesce(e.metadata ->> 'implied', 'false') <> 'true' and e.created_at > now() - make_interval(hours => $2)
                  and not exists (select 1 from recipe_runs x where x.organization_id = $1 and x.recipe = $3 and x.source_id = e.id)
                order by e.created_at limit 200`;
        const params: unknown[] = [tenantId, LOOKBACK_HOURS, key];
        if (key !== "return_alert") params.push(spec.status);
        const { rows } = await client.query(sql, params);
        return rows.map((r) => ({
          sourceId: r.source_id, orderId: r.order_id, orderNumber: r.order_number, name: r.name, phone: r.phone,
          amountMinor: Number(r.amount), currency: r.currency, tracking: r.tracking, reason: r.reason,
        }));
      } finally {
        client.release();
      }
    });
  }

  private async execute(tenantId: string, key: RecipeKey, template: string, lang: "ar" | "en", due: Due): Promise<number> {
    // In the order's own currency.
    const amount = new Intl.NumberFormat(lang === "ar" ? "ar-EG" : "en-EG", { style: "currency", currency: due.currency, maximumFractionDigits: 0 })
      .format(due.amountMinor / 100);
    const text = fill(template, {
      name: due.name ?? "",
      order: due.orderNumber,
      amount,
      tracking: due.tracking ?? "—",
      reason: due.reason ?? "—",
    });
    let status: "sent" | "simulated" | "skipped" | "failed";
    let channel: string | null = null;
    let detail: string | null = null;
    const recipient = RECIPES[key].audience === "customer" ? due.phone : "team";
    try {
      if (key === "cash_reminder" && due.amountMinor === 0) {
        status = "skipped";
        detail = "prepaid order";
      } else if (RECIPES[key].audience === "customer") {
        const r = await this.deps.messenger.send(tenantId, { to: due.phone, body: text });
        status = r.channel === "simulated" ? "simulated" : "sent";
        channel = r.channel;
      } else {
        const ok = await this.deps.messenger.sendTelegram(tenantId, text);
        status = ok ? "sent" : "simulated";
        channel = ok ? "telegram" : null;
        if (!ok) detail = "Telegram not connected";
      }
    } catch (error) {
      status = "failed";
      detail = (error as Error).message.slice(0, 300);
    }
    // Logged as the server so a repeat run never sends twice (unique per source event).
    return runAsServer(async () => {
      const client = await this.deps.pool.connect();
      try {
        const r = await client.query(
          `insert into recipe_runs (organization_id, recipe, source_id, order_id, status, channel, recipient, detail)
           values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict do nothing`,
          [tenantId, key, due.sourceId, due.orderId, status, channel, recipient, detail ?? text.slice(0, 300)],
        );
        return r.rowCount ?? 0;
      } finally {
        client.release();
      }
    });
  }
}
