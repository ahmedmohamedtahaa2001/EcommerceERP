import type { Pool, PoolClient } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";

/**
 * Order tags and saved views (G11). A tag groups orders and changes nothing
 * else: not the status, not the stock, not Shopify. Managers keep the list of
 * tags; anyone who may change orders puts them on orders. A saved view is a
 * named set of list filters, private unless a manager shares it.
 */
export const TAG_TONES = ["neutral", "primary", "secondary", "success", "warning", "alert", "info"] as const;
export type TagTone = (typeof TAG_TONES)[number];
export const MAX_TAGGED_AT_ONCE = 500;

/** The list filters a view may keep. The search text is left out: it is often a customer's phone or name. */
export const VIEW_KEYS = [
  "stage", "status", "channel", "range", "from", "to", "gov", "pay", "fin", "courier", "notes", "min", "max", "product", "tag",
] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class TagError extends Error {
  constructor(
    message: string,
    readonly statusCode: 403 | 404 | 409 | 422,
    readonly code: string,
  ) {
    super(message);
    this.name = "TagError";
  }
}

export interface Tag {
  id: string;
  name: string;
  tone: TagTone;
  archived: boolean;
  /** How many orders carry it. */
  orders: number;
}

export interface SavedView {
  id: string;
  name: string;
  query: string;
  shared: boolean;
  mine: boolean;
  owner: string | null;
}

export interface TagChange {
  /** Orders that really changed, by what happened to them. */
  added: { orderId: string; tagId: string }[];
  removed: { orderId: string; tagId: string }[];
  /** Orders asked for that this person can't see or that don't exist. */
  missing: number;
}

/** Keeps the known filters with a value, in a fixed order. Pure. */
export function cleanViewQuery(raw: string): string {
  const given = new URLSearchParams(raw);
  const kept = new URLSearchParams();
  for (const key of VIEW_KEYS) {
    const value = given.get(key)?.trim();
    if (value) kept.set(key, value.slice(0, 100));
  }
  return kept.toString();
}

export class OrderTagService {
  constructor(private readonly pool: Pool) {}

  async list(tenantId: string): Promise<Tag[]> {
    return withOrg(this.pool, tenantId, (c) => this.tags(c, tenantId));
  }

  async create(tenantId: string, name: string, tone: string, userId: string | null): Promise<Tag> {
    const wanted = tagName(name);
    return withOrg(this.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>(
        `insert into tags (organization_id, name, tone, created_by) values ($1, $2, $3, $4)
         on conflict (organization_id, lower(btrim(name))) do nothing returning id`,
        [tenantId, wanted, tagTone(tone), userId],
      );
      if (!r.rows[0]) throw nameTaken();
      return this.one(c, tenantId, r.rows[0].id);
    });
  }

  /** Renames, recolours, archives or brings back a tag. Orders keep it either way. */
  async change(
    tenantId: string,
    id: string,
    input: { name?: string; tone?: string; archived?: boolean },
  ): Promise<{ before: Tag; tag: Tag }> {
    const name = input.name === undefined ? null : tagName(input.name);
    const tone = input.tone === undefined ? null : tagTone(input.tone);
    return withOrg(this.pool, tenantId, async (c) => {
      const before = await this.one(c, tenantId, id);
      if (name !== null) {
        const taken = await c.query(
          "select 1 from tags where organization_id = $1 and lower(btrim(name)) = lower($2) and id <> $3", [tenantId, name, id]);
        if (taken.rows.length > 0) throw nameTaken();
      }
      try {
        await c.query(
          `update tags set name = coalesce($3, name), tone = coalesce($4, tone),
                  archived_at = case when $5::boolean is null then archived_at when $5 then coalesce(archived_at, now()) end
            where organization_id = $1 and id = $2`,
          [tenantId, id, name, tone, input.archived ?? null],
        );
      } catch (error) {
        if ((error as { code?: string }).code === "23505") throw nameTaken();
        throw error;
      }
      return { before, tag: await this.one(c, tenantId, id) };
    });
  }

  async forOrder(tenantId: string, orderId: string): Promise<Tag[]> {
    return withOrg(this.pool, tenantId, async (c) => {
      const all = await this.tags(c, tenantId);
      if (!UUID.test(orderId)) return [];
      const on = await c.query<{ tag_id: string }>(
        "select tag_id from order_tags where organization_id = $1 and order_id = $2", [tenantId, orderId]);
      const ids = new Set(on.rows.map((r) => r.tag_id));
      return all.filter((t) => ids.has(t.id));
    });
  }

  /** Puts tags on orders and takes others off, all or nothing. Repeating it changes nothing more. */
  async apply(
    tenantId: string,
    input: { orderIds: string[]; add: string[]; remove: string[] },
    userId: string | null,
    source: "person" | "rule" | "flow" = "person",
  ): Promise<TagChange> {
    const orderIds = [...new Set(input.orderIds)];
    const add = [...new Set(input.add)];
    const remove = [...new Set(input.remove)];
    if (orderIds.length === 0 || orderIds.length > MAX_TAGGED_AT_ONCE || add.length + remove.length === 0
        || ![...orderIds, ...add, ...remove].every((x) => UUID.test(x)) || add.some((x) => remove.includes(x))) {
      throw new TagError(`Give 1 to ${MAX_TAGGED_AT_ONCE} orders and at least one tag to add or remove.`, 422, "tag-request");
    }
    return withOrg(this.pool, tenantId, async (c) => {
      const known = await c.query<{ id: string; archived_at: Date | null }>(
        "select id, archived_at from tags where organization_id = $1 and id = any($2::uuid[]) order by id", [tenantId, [...add, ...remove]]);
      if (known.rows.length !== add.length + remove.length) throw noTag();
      if (known.rows.some((t) => t.archived_at !== null && add.includes(t.id))) {
        throw new TagError("This tag is archived. Bring it back first.", 409, "tag-archived");
      }
      const found = await c.query<{ id: string }>(
        "select id from orders where organization_id = $1 and id = any($2::uuid[])", [tenantId, orderIds]);
      const here = found.rows.map((r) => r.id);
      const added = await c.query<{ order_id: string; tag_id: string }>(
        `insert into order_tags (order_id, tag_id, organization_id, added_by, source)
         select o, t, $1, $4, $5 from unnest($2::uuid[]) o cross join unnest($3::uuid[]) t
         on conflict do nothing returning order_id, tag_id`,
        [tenantId, here, add, userId, source],
      );
      // A person's word on a tag a rule put there: from now on rules leave it alone.
      if (source === "person" && add.length > 0) {
        await c.query("update order_tags set source = 'person' where organization_id = $1 and order_id = any($2::uuid[]) and tag_id = any($3::uuid[]) and source = 'rule'", [tenantId, here, add]);
      }
      const removed = await c.query<{ order_id: string; tag_id: string }>(
        `delete from order_tags where organization_id = $1 and order_id = any($2::uuid[]) and tag_id = any($3::uuid[])
         returning order_id, tag_id`,
        [tenantId, here, remove],
      );
      const pair = (r: { order_id: string; tag_id: string }) => ({ orderId: r.order_id, tagId: r.tag_id });
      return { added: added.rows.map(pair), removed: removed.rows.map(pair), missing: orderIds.length - here.length };
    });
  }

  async views(tenantId: string, userId: string | null): Promise<SavedView[]> {
    return withOrg(this.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string; name: string; query: string; shared: boolean; owner_id: string; owner: string | null }>(
        `select id, name, query, shared, owner_id, app_member_name(organization_id, owner_id) as owner
           from saved_views where organization_id = $1 and screen = 'orders' and (shared or owner_id = $2)
          order by lower(name), id`,
        [tenantId, userId],
      );
      return r.rows.map((v) => ({
        id: v.id, name: v.name, query: v.query, shared: v.shared, mine: v.owner_id === userId, owner: v.owner,
      }));
    });
  }

  /** `mayShare`: this person leads the team (the database checks it again). */
  async saveView(
    tenantId: string,
    input: { name: string; query: string; shared: boolean },
    userId: string | null,
    mayShare: boolean,
  ): Promise<SavedView> {
    const owner = person(userId);
    if (input.shared && !mayShare) throw new TagError("Only a manager can share a view.", 403, "view-share-right");
    const name = input.name.trim();
    if (name.length < 1 || name.length > 60) throw new TagError("Give the view a name of up to 60 characters.", 422, "view-name");
    const query = cleanViewQuery(input.query);
    if (query === "") throw new TagError("Choose at least one filter first. A search text isn't saved.", 422, "view-empty");
    return withOrg(this.pool, tenantId, async (c) => {
      const r = await c.query<{ id: string }>(
        `insert into saved_views (organization_id, owner_id, screen, name, query, shared) values ($1, $2, 'orders', $3, $4, $5)
         on conflict (organization_id, owner_id, screen, lower(btrim(name))) do nothing returning id`,
        [tenantId, owner, name, query, input.shared],
      );
      if (!r.rows[0]) throw new TagError("You already have a view with this name.", 409, "view-name-taken");
      return { id: r.rows[0].id, name, query, shared: input.shared, mine: true, owner: null };
    });
  }

  async deleteView(tenantId: string, id: string, userId: string | null, mayShare: boolean): Promise<{ name: string; shared: boolean }> {
    const owner = person(userId);
    return withOrg(this.pool, tenantId, async (c) => {
      const r = UUID.test(id)
        ? await c.query<{ name: string; shared: boolean }>(
          `delete from saved_views where organization_id = $1 and id = $2 and (owner_id = $3 or (shared and $4)) returning name, shared`,
          [tenantId, id, owner, mayShare])
        : { rows: [] };
      if (!r.rows[0]) throw new TagError("View not found.", 404, "view-not-found");
      return r.rows[0];
    });
  }

  private async tags(c: PoolClient, tenantId: string): Promise<Tag[]> {
    const r = await c.query<{ id: string; name: string; tone: TagTone; archived: boolean; orders: number }>(
      `select t.id, t.name, t.tone, t.archived_at is not null as archived,
              (select count(*)::int from order_tags ot where ot.organization_id = t.organization_id and ot.tag_id = t.id) as orders
         from tags t where t.organization_id = $1 order by t.archived_at is not null, lower(t.name)`,
      [tenantId],
    );
    return r.rows;
  }

  private async one(c: PoolClient, tenantId: string, id: string): Promise<Tag> {
    const tag = (await this.tags(c, tenantId)).find((t) => t.id === id);
    if (!tag) throw noTag();
    return tag;
  }
}

const noTag = () => new TagError("Tag not found.", 404, "tag-not-found");
const nameTaken = () => new TagError("There is already a tag with this name, maybe an archived one.", 409, "tag-name-taken");

function tagName(value: string): string {
  const name = value.trim().replace(/\s+/g, " ");
  if (name.length < 1 || name.length > 40) throw new TagError("Give the tag a name of up to 40 characters.", 422, "tag-name");
  return name;
}

function tagTone(value: string): TagTone {
  if (!(TAG_TONES as readonly string[]).includes(value)) throw new TagError(`tone must be one of: ${TAG_TONES.join(", ")}.`, 422, "tag-tone");
  return value as TagTone;
}

function person(userId: string | null): string {
  if (userId === null) throw new TagError("Views belong to a signed-in person.", 403, "view-person");
  return userId;
}
