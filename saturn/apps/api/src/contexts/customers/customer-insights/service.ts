import type { Pool, PoolClient } from "pg";

import { runAsServer } from "../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../infrastructure/supabase/with-org";

/**
 * Customer lifecycle, ready-made lists and duplicate merging (Nexus
 * comparison). Stages are computed from delivered orders with thresholds
 * the business sets, so "VIP" or "at risk" mean what they decide.
 */

export const LIFECYCLE_STAGES = ["new", "first_time", "repeat", "vip", "at_risk", "lost", "recovered"] as const;
export type LifecycleStage = (typeof LIFECYCLE_STAGES)[number];
export const LISTS = [...LIFECYCLE_STAGES, "reorder_candidates", "high_value_inactive", "contact_today"] as const;
export type ListKey = (typeof LISTS)[number];

export interface LifecycleRules {
  /** Delivered orders needed to be VIP. */
  vipOrders: number;
  /** Or total spent (minor units) to be VIP. */
  vipSpendMinor: number;
  /** Days since the last delivered order before a customer is "at risk". */
  atRiskDays: number;
  /** Days before they count as lost. */
  lostDays: number;
  /** Reorder window: last delivered order between these many days ago. */
  reorderFromDays: number;
  reorderToDays: number;
}

export const DEFAULT_RULES: LifecycleRules = {
  vipOrders: 5,
  vipSpendMinor: 1_000_000,
  atRiskDays: 60,
  lostDays: 120,
  reorderFromDays: 30,
  reorderToDays: 90,
};
export const RULES_KEY = "customers.lifecycle";

export class CustomerInsightError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 422) {
    super(message);
    this.statusCode = statusCode;
  }
}

export function resolveRules(stored: Partial<LifecycleRules> | null | undefined): LifecycleRules {
  const pick = (k: keyof LifecycleRules, min: number, max: number) => {
    const v = stored?.[k];
    return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? Math.round(v) : DEFAULT_RULES[k];
  };
  const rules: LifecycleRules = {
    vipOrders: pick("vipOrders", 2, 1000),
    vipSpendMinor: pick("vipSpendMinor", 0, 10_000_000_000),
    atRiskDays: pick("atRiskDays", 7, 3650),
    lostDays: pick("lostDays", 14, 3650),
    reorderFromDays: pick("reorderFromDays", 1, 3650),
    reorderToDays: pick("reorderToDays", 2, 3650),
  };
  if (rules.lostDays <= rules.atRiskDays) rules.lostDays = rules.atRiskDays + 30;
  if (rules.reorderToDays <= rules.reorderFromDays) rules.reorderToDays = rules.reorderFromDays + 30;
  return rules;
}

/**
 * Per-customer facts and stage. "Recovered": they bought again after a gap
 * longer than the at-risk window.
 */
const FACTS_SQL = `
  with d as (
    select o.customer_id, o.created_at, o.total_minor, o.currency,
           lag(o.created_at) over (partition by o.customer_id order by o.created_at) as prev_at
      from orders o
     where o.organization_id = $1 and o.status in ('delivered','closed')
  ), f as (
    select c.id, c.full_name, c.phone, c.email, c.created_at,
           count(d.customer_id) as delivered,
           -- Spend in the business currency only: never added across currencies.
           coalesce(sum(d.total_minor) filter (where d.currency = (select default_currency from organizations where id = $1)), 0) as spent,
           max(d.created_at) as last_at,
           bool_or(d.prev_at is not null and d.created_at - d.prev_at > make_interval(days => $3)
                   and d.created_at = (select max(d2.created_at) from d d2 where d2.customer_id = c.id)) as came_back,
           (select count(*) from orders o2 where o2.customer_id = c.id and o2.organization_id = $1
              and o2.status not in ('delivered','closed','cancelled','returned_to_sender')) as open_orders
      from customers c left join d on d.customer_id = c.id
     where c.organization_id = $1
     group by c.id
  )
  select f.*, (select default_currency from organizations where id = $1) as currency,
         case when last_at is null then null else floor(extract(epoch from now() - last_at) / 86400) end as days_since,
         case
           when delivered = 0 then 'new'
           when now() - last_at > make_interval(days => $4) then 'lost'
           when now() - last_at > make_interval(days => $3) then 'at_risk'
           when came_back then 'recovered'
           when delivered >= $2 or spent >= $5 then 'vip'
           when delivered >= 2 then 'repeat'
           else 'first_time'
         end as stage
    from f`;

export class CustomerInsightsService {
  constructor(
    private readonly pool: Pool,
    private readonly settings: {
      get<T>(tenantId: string, key: string, fallback: T): Promise<T>;
      set<T>(tenantId: string, key: string, value: T): Promise<T>;
    },
  ) {}

  async getRules(tenantId: string): Promise<LifecycleRules> {
    return resolveRules(await this.settings.get<Partial<LifecycleRules>>(tenantId, RULES_KEY, {}));
  }

  async saveRules(tenantId: string, input: unknown): Promise<LifecycleRules> {
    const rules = resolveRules(input as Partial<LifecycleRules>);
    await this.settings.set(tenantId, RULES_KEY, rules);
    return rules;
  }

  private params(tenantId: string, r: LifecycleRules) {
    return [tenantId, r.vipOrders, r.atRiskDays, r.lostDays, r.vipSpendMinor];
  }

  /** How many customers are in each stage and list. */
  async overview(tenantId: string) {
    const rules = await this.getRules(tenantId);
    return withOrg(this.pool, tenantId, async (c) => {
      const { rows } = await c.query(
        `select stage, count(*) as n from (${FACTS_SQL}) x group by stage`,
        this.params(tenantId, rules),
      );
      const counts = Object.fromEntries(LIFECYCLE_STAGES.map((s) => [s, 0])) as Record<string, number>;
      for (const r of rows) counts[r.stage] = Number(r.n);
      const lists: Record<string, number> = {};
      for (const key of ["reorder_candidates", "high_value_inactive", "contact_today"] as const) {
        lists[key] = (await this.list(tenantId, key, 100_000)).length;
      }
      return { rules, stages: counts, lists };
    });
  }

  /** The customers in a stage or ready-made list, most valuable first. */
  async list(tenantId: string, key: unknown, limit = 500) {
    if (!(LISTS as readonly string[]).includes(key as string)) throw new CustomerInsightError("Unknown list.", 404);
    const rules = await this.getRules(tenantId);
    const where: Record<string, string> = {
      reorder_candidates: `delivered >= 1 and stage not in ('at_risk','lost')
                           and days_since between ${rules.reorderFromDays} and ${rules.reorderToDays} and open_orders = 0`,
      high_value_inactive: `stage in ('at_risk','lost') and (delivered >= $2 or spent >= $5 or delivered >= 2)`,
      // Who to contact today: VIPs slipping away, reorder candidates at the start
      // of their window, and customers who just came back.
      contact_today: `(stage = 'at_risk' and (delivered >= 2 or spent >= $5))
                      or (delivered >= 1 and days_since between ${rules.reorderFromDays} and ${rules.reorderFromDays + 6} and open_orders = 0)
                      or (stage = 'recovered' and days_since <= 7)`,
    };
    const filter = where[key as string] ?? `stage = '${key as string}'`;
    return withOrg(this.pool, tenantId, async (c) => {
      const { rows } = await c.query(
        `select * from (${FACTS_SQL}) x where ${filter}
          order by spent desc, last_at desc nulls last limit ${Math.min(Math.max(limit, 1), 100_000)}`,
        this.params(tenantId, rules),
      );
      return rows.map((r) => ({
        customerId: r.id,
        name: r.full_name,
        phone: r.phone,
        email: r.email,
        stage: r.stage as LifecycleStage,
        deliveredOrders: Number(r.delivered),
        spentMinor: Number(r.spent),
        currency: r.currency as string,
        lastOrderAt: r.last_at,
        daysSinceLastOrder: r.days_since === null ? null : Number(r.days_since),
        openOrders: Number(r.open_orders),
        reason: reasonFor(key as ListKey, r, rules),
      }));
    });
  }

  /**
   * Probable duplicates: same email, or same name and the same delivery
   * street (different phone numbers). Phones are unique already.
   */
  async duplicates(tenantId: string) {
    return withOrg(this.pool, tenantId, async (c) => {
      const { rows } = await c.query(
        `with keyed as (
           select c.id, c.full_name, c.phone, c.email, c.created_at,
                  lower(trim(c.email)) as k_email,
                  lower(regexp_replace(coalesce(c.full_name, ''), '\\s+', ' ', 'g')) as k_name,
                  (select lower(regexp_replace(a.line1, '\\s+', ' ', 'g')) from addresses a
                    where a.customer_id = c.id order by a.created_at desc limit 1) as k_street
             from customers c where c.organization_id = $1
         )
         select a.id as a_id, a.full_name as a_name, a.phone as a_phone, a.created_at as a_created,
                b.id as b_id, b.full_name as b_name, b.phone as b_phone, b.created_at as b_created,
                case when a.k_email is not null and a.k_email = b.k_email then 'same_email' else 'same_name_and_street' end as reason
           from keyed a join keyed b on a.id < b.id
          where (a.k_email is not null and a.k_email = b.k_email)
             or (a.k_name <> '' and a.k_name = b.k_name and a.k_street is not null and a.k_street = b.k_street)
          limit 200`,
        [tenantId],
      );
      return rows.map((r) => {
        // Keep the older record; merge the newer one into it.
        const aOlder = new Date(r.a_created) <= new Date(r.b_created);
        const keep = aOlder ? { id: r.a_id, name: r.a_name, phone: r.a_phone } : { id: r.b_id, name: r.b_name, phone: r.b_phone };
        const merge = aOlder ? { id: r.b_id, name: r.b_name, phone: r.b_phone } : { id: r.a_id, name: r.a_name, phone: r.a_phone };
        return { keep, merge, reason: r.reason as "same_email" | "same_name_and_street" };
      });
    });
  }

  /**
   * Merges `sourceId` into `targetId`: every row in every table that points
   * at the duplicate (found from the database's own foreign keys, so tables
   * added later are covered too) is moved, then the duplicate is deleted.
   */
  async merge(tenantId: string, sourceId: string, targetId: string) {
    if (sourceId === targetId) throw new CustomerInsightError("A customer can't be merged into itself.");
    // Runs as the server in one transaction: the route has already checked the
    // caller may merge, and the rows it touches (consents, conversations,
    // segment memberships) aren't all writable by the caller's role.
    return asServer(this.pool, async (c) => {
      const found = await c.query<{ id: string }>(
        "select id from customers where organization_id = $1 and id = any($2::uuid[]) for update",
        [tenantId, [sourceId, targetId]],
      );
      if (found.rowCount !== 2) throw new CustomerInsightError("Both customers must exist in this business.", 404);
      // Rows that are unique per customer: keep the target's, drop the duplicate's.
      for (const sql of [
        "delete from segment_members where organization_id = $1 and customer_id = $2",
        "delete from customer_profiles where organization_id = $1 and customer_id = $2",
        // The latest word counts: a refusal is never lost to an older yes.
        `delete from consents o using consents n where o.organization_id = $1 and n.organization_id = $1 and o.customer_id in ($2, $3) and n.customer_id in ($2, $3)
           and o.customer_id <> n.customer_id and o.channel = n.channel and o.purpose = n.purpose
           and (o.granted_at < n.granted_at or (o.granted_at = n.granted_at and o.granted and not n.granted)
                or (o.granted_at = n.granted_at and o.granted = n.granted and o.customer_id = $2))`,
        // Every number is kept (the main one too); one the target already has is not written twice.
        `insert into customer_phones (organization_id, customer_id, phone, source)
         select organization_id, id, phone, 'merge' from customers where organization_id = $1 and id = $2 and $3::uuid is not null
         on conflict (customer_id, phone) do nothing`,
        `delete from customer_phones s where s.organization_id = $1 and s.customer_id = $2
           and (exists (select 1 from customer_phones t where t.customer_id = $3 and t.phone = s.phone)
                or exists (select 1 from customers k where k.id = $3 and k.phone = s.phone))`,
      ]) {
        await c.query(sql, sql.includes("$3") ? [tenantId, sourceId, targetId] : [tenantId, sourceId]);
      }
      const fks = await c.query<{ table_name: string; column_name: string }>(
        // pg_catalog, not information_schema: the latter hides constraints on
        // tables the API role doesn't own.
        `select src.relname as table_name, att.attname as column_name
           from pg_constraint con
           join pg_class src on src.oid = con.conrelid
           join pg_namespace ns on ns.oid = src.relnamespace
           join pg_attribute att on att.attrelid = con.conrelid and att.attnum = con.conkey[1]
          where con.contype = 'f' and ns.nspname = 'public'
            and con.confrelid = 'public.customers'::regclass and array_length(con.conkey, 1) = 1
         union
         -- Columns named customer_id without a declared foreign key (e.g. leads).
         select c.relname, a.attname
           from pg_attribute a
           join pg_class c on c.oid = a.attrelid and c.relkind = 'r'
           join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
          where a.attname = 'customer_id' and not a.attisdropped and c.relname <> 'customers'`,
      );
      const moved: Record<string, number> = {};
      for (const fk of fks.rows) {
        if (!/^[a-z_]+$/.test(fk.table_name) || !/^[a-z_]+$/.test(fk.column_name)) continue;
        const r = await c.query(
          `update ${fk.table_name} set ${fk.column_name} = $2 where ${fk.column_name} = $1`,
          [sourceId, targetId],
        );
        if ((r.rowCount ?? 0) > 0) moved[fk.table_name] = (moved[fk.table_name] ?? 0) + (r.rowCount ?? 0);
      }
      await c.query(
        `update customers t set full_name = coalesce(t.full_name, s.full_name), email = coalesce(t.email, s.email), updated_at = now()
           from customers s where t.id = $2 and s.id = $1 and t.organization_id = $3
             and (t.email is not null or s.email is null or not exists (
               select 1 from customers x where x.organization_id = $3 and lower(x.email) = lower(s.email) and x.id <> s.id))`,
        [sourceId, targetId, tenantId],
      );
      await c.query("delete from customers where organization_id = $1 and id = $2", [tenantId, sourceId]);
      return { targetId, moved };
    });
  }
}

function asServer<T>(pool: Pool, work: (c: PoolClient) => Promise<T>): Promise<T> {
  return runAsServer(() => serverTransaction(pool, work));
}

async function serverTransaction<T>(pool: Pool, work: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    const result = await work(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

function reasonFor(key: ListKey, r: Record<string, unknown>, rules: LifecycleRules): { ar: string; en: string } | null {
  const days = r.days_since === null ? null : Number(r.days_since);
  const orders = Number(r.delivered);
  if (key === "reorder_candidates" || (key === "contact_today" && days !== null && days >= rules.reorderFromDays && days <= rules.reorderFromDays + 6)) {
    return { en: `Last order ${days} days ago — time to reorder`, ar: `آخر طلب من ${days} يوم — وقت يطلب تاني` };
  }
  if (r.stage === "at_risk") {
    return { en: `${orders} orders, nothing for ${days} days`, ar: `${orders} طلب، ومفيش من ${days} يوم` };
  }
  if (r.stage === "recovered") return { en: "Came back after a long gap", ar: "رجع يشتري بعد غياب" };
  if (r.stage === "lost") return { en: `No order for ${days} days`, ar: `مفيش طلب من ${days} يوم` };
  return null;
}
