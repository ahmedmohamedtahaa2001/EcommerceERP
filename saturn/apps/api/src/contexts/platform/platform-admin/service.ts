import { randomUUID } from "node:crypto";

import { DomainError } from "@saturn/shared";
import type { Pool, PoolClient } from "pg";

import type { PasswordHasher, SessionStore } from "../auth/types";
import type { CurrencyChange } from "../company/business-currency";
import {
  normalizeShopDomain,
  type ShopifyConnectionView,
  type ShopifyService,
} from "../../integration/integrations/shopify/service";
import {
  appWebhookUrl,
  changesWebhookUrl,
  orderWebhookUrl,
  type InstantUpdates,
  type ShopifyWebhookRegistrar,
  type WebhookRegistration,
} from "../../integration/integrations/shopify/webhook-registration";
import type { ShopifyWebhookWatch, WebhookLook } from "../../integration/integrations/shopify/webhook-watch";
import { runAsServer } from "../../../infrastructure/supabase/request-context";
import { MemberNotFoundError, UserValidationError } from "../users/errors";
import type { TeamMember, UserAdminService } from "../users/service";

const MAX_BUSINESS_NAME = 120;
const MIN_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_LENGTH = 200;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class PlatformError extends DomainError {
  constructor(
    code: string,
    message: string,
    readonly statusCode: number,
  ) {
    super(code, message);
  }
}

export class StoreNotFoundError extends PlatformError {
  constructor() {
    super("store-not-found", "Store not found.", 404);
  }
}

/** One business and the Shopify store it is linked to, for the platform list. */
export interface StoreSummary {
  id: string;
  name: string;
  slug: string;
  createdAt: string;
  activeMembers: number;
  products: number;
  orders: number;
  lastOrderAt: string | null;
  store: {
    shopDomain: string;
    active: boolean;
    authType: string | null;
    lastTestAt: string | null;
    lastTestError: string | null;
  } | null;
}

export interface StoreDetail {
  id: string;
  name: string;
  slug: string;
  createdAt: string;
  /** Where to point the store's Shopify order webhooks. */
  webhookPath: string;
  connection: ShopifyConnectionView | null;
  members: TeamMember[];
  /** After a link or link change: whether SATURN registered the order webhook in Shopify. */
  webhook?: WebhookRegistration;
  /** After a link save: the business currency changed to the store's. */
  currencyChange?: CurrencyChange;
}

/** Where this API is reachable from Shopify, e.g. https://app.example.com. */
export interface LinkOptions {
  publicBaseUrl?: string;
}

/** The Shopify link as the platform form sends it; blank secrets keep the saved ones. */
export interface StoreLinkInput {
  shopDomain?: unknown;
  webhookSecret?: unknown;
  clientId?: unknown;
  clientSecret?: unknown;
  active?: unknown;
}

export interface PlatformAdminDeps {
  pool: Pool;
  shopify: ShopifyService;
  users: UserAdminService;
  hasher: PasswordHasher;
  /** Ends the member's open sessions after a password reset. */
  sessions?: Pick<SessionStore, "deleteAllForUser">;
  /** Remembers what Shopify was asked to send, and compares it with what it has. */
  webhookWatch?: Pick<ShopifyWebhookWatch, "remember" | "look" | "forget">;
  /** Registers and removes the store's order (and app-uninstalled) webhooks in Shopify. */
  webhooks?: Pick<ShopifyWebhookRegistrar, "ensureOrderWebhook" | "removeOrderWebhook"> &
    Partial<
      Pick<
        ShopifyWebhookRegistrar,
        "instantUpdates" | "setInstantUpdates" | "ensureUninstallWebhook" | "removeUninstallWebhook"
      >
    >;
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

function requireBusinessName(value: unknown): string {
  const name = typeof value === "string" ? value.trim() : "";
  if (name === "" || name.length > MAX_BUSINESS_NAME) {
    throw new UserValidationError(
      `businessName is required (at most ${MAX_BUSINESS_NAME} characters).`,
    );
  }
  return name;
}

/**
 * Order in which to empty the business's tables: a table comes after every
 * table that references it, so restrictive foreign keys (an order line on a
 * variant, a stock movement on a location) never block the purge. Tables
 * caught in a reference cycle come last, in name order, and rely on their
 * cascades. Pure, for tests.
 */
export function purgeOrder(
  tables: readonly string[],
  references: ReadonlyArray<{ child: string; parent: string }>,
): string[] {
  const remaining = new Set(tables);
  const order: string[] = [];
  for (;;) {
    const referenced = new Set(
      references
        .filter((r) => r.child !== r.parent && remaining.has(r.child) && remaining.has(r.parent))
        .map((r) => r.parent),
    );
    const free = [...remaining].filter((t) => !referenced.has(t)).sort();
    if (free.length === 0) break;
    for (const table of free) {
      order.push(table);
      remaining.delete(table);
    }
  }
  return [...order, ...[...remaining].sort()];
}

/** Deletes every row of one business, child tables first, then the business. */
async function purgeOrganization(client: PoolClient, storeId: string): Promise<void> {
  const tables = await client.query<{ table_name: string }>(
    `select c.table_name
       from information_schema.columns c
       join information_schema.tables t
         on t.table_schema = c.table_schema and t.table_name = c.table_name
      where c.table_schema = 'public' and c.column_name = 'organization_id'
        and t.table_type = 'BASE TABLE' and c.table_name <> 'organizations'`,
  );
  const references = await client.query<{ child: string; parent: string }>(
    `select distinct cl.relname as child, pl.relname as parent
       from pg_constraint k
       join pg_class cl on cl.oid = k.conrelid
       join pg_class pl on pl.oid = k.confrelid
       join pg_namespace n on n.oid = cl.relnamespace
      where k.contype = 'f' and n.nspname = 'public'`,
  );
  const order = purgeOrder(
    tables.rows.map((r) => r.table_name),
    references.rows,
  );
  for (const table of order) {
    await client.query(
      `delete from ${quoteIdent(table)} where organization_id = $1`,
      [storeId],
    );
  }
  await client.query(`delete from organizations where id = $1`, [storeId]);
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function requireStoreId(id: string): void {
  if (!UUID_PATTERN.test(id)) throw new StoreNotFoundError();
}

function requirePassword(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.length < MIN_PASSWORD_LENGTH ||
    value.length > MAX_PASSWORD_LENGTH
  ) {
    throw new UserValidationError(
      `password must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters.`,
    );
  }
  return value;
}

/** The shop a link form names, normalized like the saved one (null if unreadable). */
function normalizedShop(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    return normalizeShopDomain(value);
  } catch {
    return null;
  }
}

/** The body `ShopifyService.saveConnection` takes, for a Dev Dashboard app. */
function toConnectionInput(link: StoreLinkInput) {
  return {
    shopDomain: link.shopDomain,
    webhookSecret: link.webhookSecret,
    ...(link.active !== undefined ? { active: link.active } : {}),
    adminAuth: {
      authType: "dev_dashboard",
      clientId: link.clientId,
      // Blank means "keep the saved secret" when the store is already linked.
      ...(typeof link.clientSecret === "string" && link.clientSecret.trim() !== ""
        ? { clientSecret: link.clientSecret }
        : {}),
    },
  };
}

/**
 * What the platform administrator (super admin) does across businesses:
 * create a business with its owner account and Shopify store link, change
 * that link, and manage the business's accounts.
 *
 * Everything runs in the service context, because the administrator is a
 * member of no business and RLS would show them nothing. The routes allow
 * only platform administrators in, and every query here names the business
 * it touches. The routes write each change to that business's audit log, so
 * its owner can see what the administrator did.
 */
export class PlatformAdminService {
  constructor(private readonly deps: PlatformAdminDeps) {}

  listStores(): Promise<StoreSummary[]> {
    return runAsServer(async () => {
      const r = await this.deps.pool.query<{
        id: string;
        name: string;
        slug: string;
        created_at: Date;
        active_members: number;
        products: number;
        orders: number;
        last_order_at: Date | null;
        shop_domain: string | null;
        active: boolean | null;
        auth_type: string | null;
        last_test_at: Date | null;
        last_test_error: string | null;
      }>(
        `select o.id, o.name, o.slug, o.created_at,
                (select count(*)::int from memberships m
                  where m.organization_id = o.id and m.active) as active_members,
                (select count(*)::int from products p where p.organization_id = o.id) as products,
                (select count(*)::int from orders x where x.organization_id = o.id) as orders,
                (select max(x.created_at) from orders x where x.organization_id = o.id) as last_order_at,
                s.shop_domain, s.active, s.auth_type, s.last_test_at, s.last_test_error
           from organizations o
           left join shopify_connections s on s.organization_id = o.id
          order by o.created_at desc`,
      );
      return r.rows.map((row) => ({
        id: row.id,
        name: row.name,
        slug: row.slug,
        createdAt: row.created_at.toISOString(),
        activeMembers: row.active_members,
        products: row.products,
        orders: row.orders,
        lastOrderAt: row.last_order_at?.toISOString() ?? null,
        store:
          row.shop_domain === null
            ? null
            : {
                shopDomain: row.shop_domain,
                active: row.active ?? false,
                authType: row.auth_type,
                lastTestAt: row.last_test_at?.toISOString() ?? null,
                lastTestError: row.last_test_error,
              },
      }));
    });
  }

  getStore(storeId: string): Promise<StoreDetail> {
    requireStoreId(storeId);
    return runAsServer(async () => {
      const r = await this.deps.pool.query<{
        id: string;
        name: string;
        slug: string;
        created_at: Date;
      }>(`select id, name, slug, created_at from organizations where id = $1`, [storeId]);
      const org = r.rows[0];
      if (!org) throw new StoreNotFoundError();
      const [connection, members] = await Promise.all([
        this.deps.shopify.getConnection(storeId),
        this.deps.users.list(storeId),
      ]);
      return {
        id: org.id,
        name: org.name,
        slug: org.slug,
        createdAt: org.created_at.toISOString(),
        webhookPath: `/v1/webhooks/shopify/${org.id}/orders`,
        connection,
        members,
      };
    });
  }

  /**
   * Creates a business, its owner account and its Shopify link, all or
   * nothing: Shopify checks the credentials before anything is kept, and a
   * refusal (or any other failure) removes what was created.
   */
  createStore(
    input: {
      businessName?: unknown;
      owner?: { email?: unknown; fullName?: unknown; password?: unknown };
      shopify?: StoreLinkInput;
    },
    options: LinkOptions = {},
  ): Promise<StoreDetail> {
    return runAsServer(async () => {
      const businessName =
        typeof input.businessName === "string" ? input.businessName.trim() : "";
      if (businessName === "" || businessName.length > MAX_BUSINESS_NAME) {
        throw new UserValidationError(
          `businessName is required (at most ${MAX_BUSINESS_NAME} characters).`,
        );
      }
      const base = slugify(businessName);
      if (base === "") {
        throw new UserValidationError("businessName must contain letters or digits.");
      }
      if (!input.owner || typeof input.owner !== "object") {
        throw new UserValidationError("owner (email, password) is required.");
      }
      requirePassword(input.owner.password);
      if (!input.shopify || typeof input.shopify !== "object") {
        throw new UserValidationError(
          "shopify (shopDomain, clientId, clientSecret) is required.",
        );
      }
      const link = input.shopify;
      for (const field of ["shopDomain", "clientId", "clientSecret"] as const) {
        const value = link[field];
        if (typeof value !== "string" || value.trim() === "") {
          throw new UserValidationError(`shopify.${field} is required.`);
        }
      }

      const storeId = randomUUID();
      await this.deps.pool.query(
        // A taken identifier gets a short unique suffix.
        `insert into organizations (id, slug, name)
         values ($1,
                 case when exists (select 1 from organizations where slug = $2)
                      then $2 || '-' || $4 else $2 end,
                 $3)`,
        [storeId, base, businessName, storeId.slice(0, 6)],
      );
      let ownerUserId: string | null = null;
      let currencyChange: CurrencyChange | undefined;
      try {
        const owner = await this.deps.users.invite(storeId, {
          email: input.owner.email,
          fullName: input.owner.fullName,
          role: "owner",
          password: input.owner.password,
        });
        ownerUserId = owner.userId;
        currencyChange = (
          await this.deps.shopify.saveConnection(storeId, {
            ...toConnectionInput(link),
            active: true,
          })
        ).businessCurrencyChange;
      } catch (error) {
        await this.removeUnfinishedStore(storeId, ownerUserId);
        throw error;
      }

      const store = await this.getStore(storeId);
      const webhook = await this.registerWebhook(store, options);
      return { ...store, ...(webhook ? { webhook } : {}), ...(currencyChange ? { currencyChange } : {}) };
    });
  }

  /** Changes the store link; blank secrets keep the saved ones. Verified with Shopify first. */
  updateStoreLink(
    storeId: string,
    link: StoreLinkInput,
    options: LinkOptions = {},
  ): Promise<{ before: StoreDetail; after: StoreDetail }> {
    requireStoreId(storeId);
    return runAsServer(async () => {
      const before = await this.getStore(storeId);
      // A different shop: take the webhook off the old one first.
      if (before.connection && before.connection.shopDomain !== normalizedShop(link.shopDomain)) {
        await this.unregisterWebhook(before, options);
      }
      const saved = await this.deps.shopify.saveConnection(storeId, toConnectionInput(link)).catch(async (error: unknown) => {
        // Not taken: the store linked before stays, and needs its webhooks back.
        if (before.connection && before.connection.shopDomain !== normalizedShop(link.shopDomain)) {
          await this.registerWebhook(before, options).catch(() => undefined);
        }
        throw error;
      });
      const after = await this.getStore(storeId);
      const webhook = await this.registerWebhook(after, options);
      const currencyChange = saved.businessCurrencyChange;
      return {
        before,
        after: { ...after, ...(webhook ? { webhook } : {}), ...(currencyChange ? { currencyChange } : {}) },
      };
    });
  }

  /** Best effort: a store whose webhook could not be registered still syncs on schedule. */
  private async registerWebhook(store: StoreDetail, options: LinkOptions): Promise<WebhookRegistration | null> {
    if (!this.deps.webhooks || !store.connection?.active || !options.publicBaseUrl) return null;
    await this.deps.webhookWatch?.remember(store.id, store.connection.shopDomain, options.publicBaseUrl).catch(() => undefined);
    const orders = await this.deps.webhooks.ensureOrderWebhook(
      store.id,
      store.connection.shopDomain,
      orderWebhookUrl(options.publicBaseUrl, store.id),
    );
    // So SATURN stops syncing the moment the app is removed from the store.
    const uninstall = (await this.deps.webhooks.ensureUninstallWebhook?.(
      store.id,
      store.connection.shopDomain,
      appWebhookUrl(options.publicBaseUrl, store.id),
    )) ?? { registered: true, error: null };
    return {
      registered: orders.registered && uninstall.registered,
      error: orders.error ?? (uninstall.error ? `app/uninstalled: ${uninstall.error}` : null),
    };
  }

  /** Optional instant updates: whether the store sends its changes to SATURN. */
  instantUpdates(storeId: string, options: LinkOptions): Promise<InstantUpdates> {
    // Server context: the super admin is not a member of the store, so the
    // store's Shopify credentials are invisible to them under RLS.
    return runAsServer(async () => {
      const store = await this.getStore(storeId);
      const webhooks = this.deps.webhooks;
      if (!webhooks?.instantUpdates || !store.connection?.active || !options.publicBaseUrl) {
        return { enabled: false, topics: [], errors: [] };
      }
      return webhooks.instantUpdates(store.id, store.connection.shopDomain, changesWebhookUrl(options.publicBaseUrl, store.id));
    });
  }

  /** Turns optional instant updates on or off for a linked store. */
  async setInstantUpdates(
    storeId: string,
    enabled: unknown,
    options: LinkOptions,
  ): Promise<{ before: InstantUpdates; after: InstantUpdates }> {
    if (typeof enabled !== "boolean") throw new UserValidationError("enabled must be true or false.");
    return runAsServer(async () => {
      const store = await this.getStore(storeId);
      const webhooks = this.deps.webhooks;
      if (!webhooks?.setInstantUpdates || !store.connection?.active || !options.publicBaseUrl) {
        throw new UserValidationError("Link an active Shopify store first.");
      }
      const url = changesWebhookUrl(options.publicBaseUrl, store.id);
      const before = await this.instantUpdates(storeId, options);
      const after = await webhooks.setInstantUpdates(store.id, store.connection.shopDomain, url, enabled);
      await this.deps.webhookWatch?.remember(store.id, store.connection.shopDomain, options.publicBaseUrl, enabled).catch(() => undefined);
      return { before, after };
    });
  }

  /** Compares the store's webhooks with what SATURN asked for; `repair` puts lost ones back. */
  async checkWebhooks(storeId: string, repair: boolean, actor: string | null, options: LinkOptions): Promise<WebhookLook> {
    return runAsServer(async () => {
      const store = await this.getStore(storeId);
      if (!this.deps.webhookWatch || !store.connection?.active) throw new UserValidationError("Link an active Shopify store first.");
      const look = await this.deps.webhookWatch.look(storeId, repair, actor);
      if (look.state !== "unknown" || !repair || !options.publicBaseUrl) return look;
      // Nothing left in Shopify to tell the address by: the administrator's own is the one.
      await this.deps.webhookWatch.remember(storeId, store.connection.shopDomain, options.publicBaseUrl);
      return this.deps.webhookWatch.look(storeId, repair, actor);
    });
  }

  private async unregisterWebhook(store: StoreDetail, options: LinkOptions): Promise<void> {
    if (!this.deps.webhooks || !store.connection || !options.publicBaseUrl) return;
    // Instant updates go with the order webhook (best effort, never throws).
    await this.deps.webhooks
      .setInstantUpdates?.(store.id, store.connection.shopDomain, changesWebhookUrl(options.publicBaseUrl, store.id), false)
      .catch(() => undefined);
    await this.deps.webhooks
      .removeUninstallWebhook?.(store.id, store.connection.shopDomain, appWebhookUrl(options.publicBaseUrl, store.id))
      .catch(() => undefined);
    await this.deps.webhooks.removeOrderWebhook(
      store.id,
      store.connection.shopDomain,
      orderWebhookUrl(options.publicBaseUrl, store.id),
    );
  }

  /**
   * Disconnects the business from its Shopify store: the saved link and its
   * credentials are removed, so webhooks are refused and sync stops. The
   * business's products, orders and customers stay. Linking again is done
   * with `updateStoreLink`, which verifies the new credentials first.
   */
  disconnectStore(
    storeId: string,
    options: LinkOptions = {},
  ): Promise<{ before: StoreDetail; after: StoreDetail }> {
    requireStoreId(storeId);
    return runAsServer(async () => {
      const before = await this.getStore(storeId);
      if (before.connection === null) {
        throw new PlatformError("store-not-linked", "This store is not linked to Shopify.", 409);
      }
      // While the credentials still exist: stop Shopify sending orders here.
      await this.unregisterWebhook(before, options);
      await this.deps.shopify.deleteConnection(storeId);
      // Only now: while a link exists, its missing webhooks must stay visible.
      await this.deps.webhookWatch?.forget(storeId).catch(() => undefined);
      return { before, after: await this.getStore(storeId) };
    });
  }

  /** Adds an account (any role) to a business. */
  addMember(
    storeId: string,
    input: { email?: unknown; fullName?: unknown; role?: unknown; password?: unknown },
  ): Promise<TeamMember> {
    requireStoreId(storeId);
    return runAsServer(async () => {
      await this.requireStore(storeId);
      return this.deps.users.invite(storeId, {
        email: input.email,
        fullName: input.fullName,
        role: input.role,
        password: input.password,
      });
    });
  }

  /** Changes an account's role or activates/deactivates it (a business keeps one active owner). */
  updateMember(
    adminUserId: string,
    storeId: string,
    membershipId: string,
    change: { role?: unknown; active?: unknown; fullName?: unknown; email?: unknown },
  ): Promise<{ before: TeamMember; after: TeamMember }> {
    requireStoreId(storeId);
    return runAsServer(() =>
      this.deps.users.update(storeId, adminUserId, membershipId, change),
    );
  }

  /** Removes an account from a business (and deletes it when it has no other business). */
  removeMember(adminUserId: string, storeId: string, membershipId: string): Promise<TeamMember> {
    requireStoreId(storeId);
    return runAsServer(async () => {
      await this.requireStore(storeId);
      const removed = await this.deps.users.remove(storeId, adminUserId, membershipId);
      await this.deps.sessions?.deleteAllForUser(removed.userId);
      return removed;
    });
  }

  /** Renames a business (its identifier, the slug, stays). */
  renameStore(storeId: string, name: unknown): Promise<{ before: StoreDetail; after: StoreDetail }> {
    requireStoreId(storeId);
    const businessName = requireBusinessName(name);
    return runAsServer(async () => {
      const before = await this.getStore(storeId);
      await this.deps.pool.query(`update organizations set name = $2 where id = $1`, [storeId, businessName]);
      return { before, after: await this.getStore(storeId) };
    });
  }

  /**
   * Deletes a business and everything it holds: products, orders,
   * customers, stock, settings, its audit log and its Shopify link (the
   * order webhook is taken off the store first). Accounts that belong to no
   * other business are deleted too. The administrator types the business
   * name to confirm. This cannot be undone; the deletion itself is kept in
   * the platform audit log.
   */
  deleteStore(
    adminUserId: string,
    storeId: string,
    confirmName: unknown,
    options: LinkOptions = {},
  ): Promise<StoreDetail> {
    requireStoreId(storeId);
    return runAsServer(async () => {
      const before = await this.getStore(storeId);
      if (typeof confirmName !== "string" || confirmName.trim() !== before.name.trim()) {
        throw new PlatformError(
          "confirmation-mismatch",
          "Type the business name exactly to confirm the deletion.",
          422,
        );
      }
      if (before.connection) {
        // Best effort: a store that can no longer be reached keeps a dead
        // webhook, which Shopify drops after repeated failures.
        await this.unregisterWebhook(before, options).catch(() => undefined);
      }
      const userIds = before.members.map((m) => m.userId);
      const client = await this.deps.pool.connect();
      try {
        await client.query("begin");
        await purgeOrganization(client, storeId);
        await client.query(
          `delete from users u
            where u.id = any($1::uuid[])
              and not exists (select 1 from memberships m where m.user_id = u.id)
              and not exists (select 1 from platform_admins p where p.user_id = u.id)`,
          [userIds],
        );
        await client.query(
          `insert into platform_audit_log (actor_user_id, action, business_id, details)
           values ($1, 'platform.store_deleted', $2, $3::jsonb)`,
          [
            adminUserId,
            storeId,
            JSON.stringify({
              name: before.name,
              slug: before.slug,
              shopDomain: before.connection?.shopDomain ?? null,
              members: before.members.map((m) => ({ email: m.email, role: m.role })),
            }),
          ],
        );
        await client.query("commit");
      } catch (error) {
        await client.query("rollback").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
      for (const userId of userIds) {
        await this.deps.sessions?.deleteAllForUser(userId);
      }
      return before;
    });
  }

  /** Sets a new password for an account of this business. */
  setMemberPassword(
    storeId: string,
    membershipId: string,
    password: unknown,
  ): Promise<{ email: string }> {
    requireStoreId(storeId);
    if (!UUID_PATTERN.test(membershipId)) throw new MemberNotFoundError();
    const value = requirePassword(password);
    return runAsServer(async () => {
      const hash = await this.deps.hasher.hash(value);
      const r = await this.deps.pool.query<{ id: string; email: string }>(
        `update users u set password_hash = $3, updated_at = now()
           from memberships m
          where m.id = $2 and m.organization_id = $1 and u.id = m.user_id
          returning u.id, u.email`,
        [storeId, membershipId, hash],
      );
      const row = r.rows[0];
      if (!row) throw new MemberNotFoundError();
      // Whoever knew the old password is signed out everywhere.
      await this.deps.sessions?.deleteAllForUser(row.id);
      return { email: row.email };
    });
  }

  private async requireStore(storeId: string): Promise<void> {
    const r = await this.deps.pool.query(`select 1 from organizations where id = $1`, [storeId]);
    if ((r.rowCount ?? 0) === 0) throw new StoreNotFoundError();
  }

  /** Undoes a half-created business (only ever one created moments ago). */
  private async removeUnfinishedStore(storeId: string, ownerUserId: string | null): Promise<void> {
    const client = await this.deps.pool.connect();
    try {
      await client.query("begin");
      await client.query(`delete from memberships where organization_id = $1`, [storeId]);
      if (ownerUserId) {
        await client.query(`delete from users where id = $1`, [ownerUserId]);
      }
      await client.query(`delete from organizations where id = $1`, [storeId]);
      await client.query("commit");
    } catch {
      await client.query("rollback").catch(() => undefined);
    } finally {
      client.release();
    }
  }
}
