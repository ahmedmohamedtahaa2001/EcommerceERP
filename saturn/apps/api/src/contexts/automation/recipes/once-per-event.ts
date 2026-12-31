import type { PoolClient } from "pg";

/**
 * A flow and an automatic message can both be about one event, say "your
 * order is on its way". Whoever writes this down first tells the customer (or
 * the team); the other keeps quiet. One statement, so two servers can't both
 * win. After 20 hours it is another day's news: a second delivery attempt may
 * be told again, by either of them. Who fails for certain gives it back with
 * `notTold`, so that the other one may still tell it.
 */
const SAME_NEWS_HOURS = 20;

/** "notice": order news asked for through the API. */
type Sender = "flow" | "recipe" | "notice";

/** `holder`: the run that asks; two flows about one event may both tell it. */
export async function mayTell(c: PoolClient, tenantId: string, orderId: string, event: string, sender: Sender, holder: string): Promise<boolean> {
  return (await c.query(
    `insert into event_messages as e (organization_id, order_id, event, sender, holders) values ($1, $2, $3, $4, array[$6::uuid])
     on conflict (order_id, event) do update set sender = excluded.sender, claimed_at = now(),
            told_at = case when e.sender = excluded.sender and e.claimed_at >= now() - make_interval(hours => $5) then e.told_at end,
            holders = case when e.sender = excluded.sender and e.claimed_at >= now() - make_interval(hours => $5) then array_append(array_remove(e.holders, $6::uuid), $6::uuid) else excluded.holders end
        where e.sender = excluded.sender or e.claimed_at < now() - make_interval(hours => $5)`,
    [tenantId, orderId, event, sender, SAME_NEWS_HOURS, holder])).rowCount === 1;
}

/** It went out, or perhaps did: the other one stays quiet. */
export async function told(c: PoolClient, tenantId: string, orderId: string, event: string, sender: Sender, holder: string): Promise<void> {
  await c.query(
    "update event_messages set told_at = now(), holders = array_remove(holders, $5::uuid) where organization_id = $1 and order_id = $2 and event = $3 and sender = $4", [tenantId, orderId, event, sender, holder]);
}

/**
 * Nothing went out, for certain. An automatic message that kept quiet for a
 * flow gets its turn, unless another flow told it or is still trying.
 */
export async function notTold(c: PoolClient, tenantId: string, orderId: string, event: string, sender: Sender, holder: string): Promise<void> {
  // First out of the list, then a look whether it is empty: two that fail at the same moment can't each take the other for busy.
  await c.query(
    "update event_messages set holders = array_remove(holders, $5::uuid) where organization_id = $1 and order_id = $2 and event = $3 and sender = $4", [tenantId, orderId, event, sender, holder]);
  await c.query(
    `with free as (delete from event_messages where organization_id = $1 and order_id = $2 and event = $3 and sender = $4 and told_at is null and holders = '{}' returning 1)
     update recipe_runs set status = 'queued', error_code = null, claimed_at = null, next_attempt_at = now(), updated_at = now()
      where $4 <> 'recipe' and exists (select 1 from free) and organization_id = $1 and order_id = $2 and recipe = $3 and status = 'skipped' and error_code = 'flow' and expires_at > now()`,
    [tenantId, orderId, event, sender]);
}

/** The other one has it, and it is not known to be out: it may still fail. */
export async function stillTrying(c: PoolClient, tenantId: string, orderId: string, event: string): Promise<boolean> {
  return (await c.query(
    `select 1 from event_messages e where organization_id = $1 and order_id = $2 and event = $3
        -- Or the server stopped right after the automatic message was taken, before that was written here.
        and (told_at is not null or exists (select 1 from recipe_runs r where r.organization_id = $1 and r.order_id = $2 and r.recipe = $3
                                               and r.status in ('sent', 'accepted', 'uncertain') and r.updated_at >= e.claimed_at))`, [tenantId, orderId, event])).rowCount === 0;
}
