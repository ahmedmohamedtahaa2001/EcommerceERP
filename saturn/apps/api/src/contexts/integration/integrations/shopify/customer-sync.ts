import { adminGraphqlUrl } from "./admin-api";
import { createHash, randomUUID } from "node:crypto";
import { writableShops } from "./write-guard";
import type { Pool } from "pg";

import { normalizePhone } from "@saturn/shared";

import { withOrg } from "../../../../infrastructure/supabase/with-org";
import { ShopifyAdminAuthError } from "./admin-auth";
import type { AdminTokenManager } from "./admin-token";
import { ItemProblems } from "../../sync/item-problems";


export interface CustomerFields {
  fullName: string | null;
  email: string | null;
  phone: string | null;
}

export interface CustomerSyncReport {
  created: number;
  updatedFromShopify: number;
  sentToShopify: number;
  createdInShopify: number;
  linked: number;
  inStep: number;
  /** Shopify customers left unlinked: their phone or email is already another Shopify customer's link. */
  shared: number;
  failed: number;
}

/**
 * What taking Shopify's details would leave on a SATURN customer: a phone or
 * email already used by another SATURN customer is kept off (never forced),
 * a missing name keeps SATURN's. `phoneOwner`/`emailOwner` name the customer
 * that holds Shopify's value now, if any. Pure, for tests.
 */
export function fieldsAfterTake(
  mine: CustomerFields & { id: string },
  shopify: CustomerFields,
  owners: { phoneOwner: string | null; emailOwner: string | null },
): CustomerFields {
  const phone = shopify.phone && shopify.phone !== mine.phone && owners.phoneOwner === null ? shopify.phone : mine.phone;
  const email =
    shopify.email && shopify.email !== mine.email?.toLowerCase() && (owners.emailOwner === null || owners.emailOwner === mine.id)
      ? shopify.email
      : mine.email;
  return { fullName: shopify.fullName ?? mine.fullName, email, phone };
}

/** True when two customers' kept details are exactly the same. */
export function sameFields(a: CustomerFields, b: CustomerFields): boolean {
  return a.fullName === b.fullName && a.email === b.email && a.phone === b.phone;
}

/** A stable fingerprint of the fields both sides keep. */
export function fingerprint(f: CustomerFields): string {
  const canon = [f.fullName?.trim().toLowerCase() ?? "", f.email?.trim().toLowerCase() ?? "", f.phone ?? ""].join("|");
  return createHash("sha256").update(canon).digest("hex").slice(0, 32);
}

/** Which way a linked customer's details move (same rules as stock and costs). */
export function customerDecision(
  shopify: CustomerFields,
  saturn: CustomerFields,
  syncedHash: string | null,
): "none" | "take" | "send" {
  const s = fingerprint(shopify);
  const l = fingerprint(saturn);
  if (s === l) return "none";
  if (syncedHash === null) return "take"; // first link: the store's record wins
  if (l !== syncedHash) return "send"; // SATURN changed (wins when both did)
  return "take";
}

/**
 * The baseline ("both sides agreed on this") to store after a decision, or
 * null to leave the stored one alone. On a read-only store a SATURN edit is
 * kept but not sent: the baseline must stay where it was, or the next pull
 * would see Shopify's older details as the newer change and overwrite the
 * edit.
 */
export function baselineAfter(
  decision: "none" | "take" | "send",
  storeWritable: boolean,
  agreed: CustomerFields,
): string | null {
  if (decision === "send" && !storeWritable) return null;
  return fingerprint(agreed);
}

/** Shopify phone → SATURN's normalized Egyptian mobile, or null. */
function cleanPhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    return normalizePhone(raw);
  } catch {
    return null;
  }
}

interface ShopifyCustomer {
  id: string;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  defaultAddress: { phone: string | null } | null;
}

interface LocalCustomer {
  id: string;
  full_name: string | null;
  email: string | null;
  phone: string;
  shopify_customer_id: string | null;
  synced_hash: string | null;
}

/**
 * Two-way customers with Shopify. Every Shopify customer (with an Egyptian
 * mobile) has a SATURN customer — matched by phone, then email — and every
 * SATURN customer is created in Shopify. For linked customers, name, email
 * and phone follow whichever side changed since the last sync; when both
 * changed, SATURN wins. A value the other side refuses (an email already used
 * by another customer) is skipped, never forced.
 */
export class ShopifyCustomerSync {
  constructor(
    private readonly pool: Pool,
    private readonly tokens: AdminTokenManager,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async run(tenantId: string, shop: string): Promise<CustomerSyncReport> {
    const report: CustomerSyncReport = { created: 0, updatedFromShopify: 0, sentToShopify: 0, createdInShopify: 0, linked: 0, inStep: 0, shared: 0, failed: 0 };
    const token = await this.tokens.getAccessToken(tenantId);
    const local = await this.loadLocal(tenantId);
    const writes = writableShops()(shop);
    const byLink = new Map(local.filter((c) => c.shopify_customer_id).map((c) => [c.shopify_customer_id!, c]));
    const byPhone = new Map(local.map((c) => [c.phone, c]));
    const byEmail = new Map(local.filter((c) => c.email).map((c) => [c.email!.toLowerCase(), c]));
    const seen = new Set<string>();
    const shopifySeen = new Set<string>();
    const problems = await new ItemProblems(this.pool, tenantId, { provider: "shopify", entity: "customer", operation: "pull" }).begin();
    const sends = await new ItemProblems(this.pool, tenantId, { provider: "shopify", entity: "customer", operation: "push" }).begin();
    // Shopify customers matching (by phone or email) a SATURN customer that is
    // linked to another Shopify customer: decided after the whole list.
    const later: Array<{ sc: ShopifyCustomer; remote: CustomerFields; mine: LocalCustomer }> = [];

    const handle = async (sc: ShopifyCustomer, remote: CustomerFields, mine: LocalCustomer) => {
      const current: CustomerFields = { fullName: mine.full_name, email: mine.email, phone: mine.phone };
      const decision = customerDecision(remote, current, mine.shopify_customer_id === sc.id ? mine.synced_hash : null);
      let agreed = current;
      if (decision === "take") {
        const target = fieldsAfterTake({ id: mine.id, ...current }, remote, {
          phoneOwner: remote.phone ? (byPhone.get(remote.phone)?.id ?? null) : null,
          emailOwner: remote.email ? (byEmail.get(remote.email)?.id ?? null) : null,
        });
        if (sameFields(target, current)) {
          // Nothing Shopify has can be applied (its phone or email belongs
          // to another customer): nothing to write, every sync.
          report.inStep += 1;
        } else {
          agreed = await this.updateLocal(tenantId, mine, remote);
          if (agreed.phone !== mine.phone) {
            byPhone.delete(mine.phone);
            if (agreed.phone) byPhone.set(agreed.phone, mine);
          }
          if (agreed.email && agreed.email !== mine.email) byEmail.set(agreed.email.toLowerCase(), mine);
          mine.full_name = agreed.fullName;
          mine.email = agreed.email;
          mine.phone = agreed.phone ?? mine.phone;
          report.updatedFromShopify += 1;
        }
      } else if (decision === "send" && !writes) {
        // Read-only store: SATURN keeps its version; Shopify is not touched.
        report.inStep += 1;
      } else if (decision === "send") {
        await this.updateRemote(shop, token, sc.id, agreed);
        report.sentToShopify += 1;
      } else {
        report.inStep += 1;
      }
      if (mine.shopify_customer_id !== sc.id) report.linked += 1;
      const baseline = baselineAfter(decision, writes, agreed);
      // The link is written only when it changes: an unchanged customer costs no write.
      if (baseline !== null && (mine.shopify_customer_id !== sc.id || mine.synced_hash !== baseline)) {
        await this.saveLink(tenantId, mine.id, sc.id, baseline);
        if (mine.shopify_customer_id) byLink.delete(mine.shopify_customer_id);
        mine.shopify_customer_id = sc.id;
        mine.synced_hash = baseline;
        byLink.set(sc.id, mine);
      }
    };

    let cursor: string | null = null;
    for (;;) {
      const data: {
        customers: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: ShopifyCustomer[] };
      } = await this.graphql(shop, token, `query customers($cursor: String) {
          customers(first: 250, after: $cursor) {
            pageInfo { hasNextPage endCursor }
            nodes { id firstName lastName email phone defaultAddress { phone } }
          }
        }`, { cursor });
      for (const sc of data.customers.nodes) {
        shopifySeen.add(sc.id);
        const remote: CustomerFields = {
          fullName: [sc.firstName, sc.lastName].filter(Boolean).join(" ").trim() || null,
          email: sc.email?.toLowerCase() ?? null,
          phone: cleanPhone(sc.phone) ?? cleanPhone(sc.defaultAddress?.phone),
        };
        try {
          let mine = byLink.get(sc.id) ?? (remote.phone ? byPhone.get(remote.phone) : undefined) ?? (remote.email ? byEmail.get(remote.email) : undefined);
          if (!mine) {
            if (!remote.phone) {
              problems.ok(sc.id);
              continue; // SATURN identifies customers by mobile number
            }
            mine = await this.createLocal(tenantId, remote);
            byPhone.set(mine.phone, mine);
            if (mine.email) byEmail.set(mine.email.toLowerCase(), mine);
            report.created += 1;
          }
          seen.add(mine.id);
          if (mine.shopify_customer_id && mine.shopify_customer_id !== sc.id) {
            later.push({ sc, remote, mine });
            continue;
          }
          await handle(sc, remote, mine);
          problems.ok(sc.id);
        } catch (error) {
          report.failed += 1;
          problems.failed(sc.id, error, { internalId: byLink.get(sc.id)?.id ?? null, wrote: writes });
        }
      }
      if (!data.customers.pageInfo.hasNextPage) break;
      cursor = data.customers.pageInfo.endCursor;
    }

    // Two Shopify customers with one phone (or email) used to take the link
    // from each other on every sync. The link moves only when the Shopify
    // customer it points to is gone from the store.
    for (const { sc, remote, mine } of later) {
      if (mine.shopify_customer_id && mine.shopify_customer_id !== sc.id && shopifySeen.has(mine.shopify_customer_id)) {
        report.shared += 1;
        problems.ok(sc.id);
        continue;
      }
      try {
        await handle(sc, remote, mine);
        problems.ok(sc.id);
      } catch (error) {
        report.failed += 1;
        problems.failed(sc.id, error, { internalId: mine.id, wrote: writes });
      }
    }

    // SATURN customers Shopify doesn't have yet (never on a read-only store).
    for (const mine of writes ? local : []) {
      if (seen.has(mine.id) || mine.shopify_customer_id) continue;
      try {
        const id = await this.createRemote(shop, token, { fullName: mine.full_name, email: mine.email, phone: mine.phone });
        await this.saveLink(tenantId, mine.id, id, fingerprint({ fullName: mine.full_name, email: mine.email, phone: mine.phone }));
        report.createdInShopify += 1;
        sends.ok(mine.id);
      } catch (error) {
        report.failed += 1;
        sends.failed(mine.id, error, { internalId: mine.id, wrote: true });
      }
    }
    await problems.save({ whole: true, seen: shopifySeen });
    // One that has its link by now went through another way.
    await sends.save({ whole: true, seen: new Set(local.filter((c) => !c.shopify_customer_id).map((c) => c.id)) });
    return report;
  }

  /**
   * Sends one customer a person edited in SATURN to its linked Shopify
   * customer. Returns false when the customer is not in Shopify (nothing sent).
   */
  async pushOne(tenantId: string, shop: string, customerId: string): Promise<boolean> {
    const mine = (await this.loadLocal(tenantId)).find((c) => c.id === customerId);
    if (!mine?.shopify_customer_id) return false;
    const fields: CustomerFields = { fullName: mine.full_name, email: mine.email, phone: mine.phone };
    const token = await this.tokens.getAccessToken(tenantId);
    await this.updateRemote(shop, token, mine.shopify_customer_id, fields);
    await this.saveLink(tenantId, mine.id, mine.shopify_customer_id, fingerprint(fields));
    return true;
  }

  private loadLocal(tenantId: string): Promise<LocalCustomer[]> {
    return withOrg(this.pool, tenantId, async (client) => {
      const r = await client.query<LocalCustomer>(
        `select c.id, c.full_name, c.email, c.phone, l.shopify_customer_id, l.synced_hash
           from customers c
           left join shopify_customer_links l on l.organization_id = c.organization_id and l.customer_id = c.id
          where c.organization_id = $1`,
        [tenantId],
      );
      return r.rows;
    });
  }

  private createLocal(tenantId: string, f: CustomerFields): Promise<LocalCustomer> {
    return withOrg(this.pool, tenantId, async (client) => {
      const emailFree = f.email
        ? (await client.query(`select 1 from customers where organization_id = $1 and lower(email) = $2`, [tenantId, f.email])).rowCount === 0
        : false;
      const r = await client.query<LocalCustomer>(
        `insert into customers (id, organization_id, phone, full_name, email)
         values ($1, $2, $3, $4, $5)
         on conflict (organization_id, phone) do update set updated_at = customers.updated_at
         returning id, full_name, email, phone, null::text as shopify_customer_id, null::text as synced_hash`,
        [randomUUID(), tenantId, f.phone, f.fullName, emailFree ? f.email : null],
      );
      return r.rows[0]!;
    });
  }

  /** Applies Shopify's details; an email another customer has is kept off. */
  private updateLocal(tenantId: string, mine: LocalCustomer, f: CustomerFields): Promise<CustomerFields> {
    return withOrg(this.pool, tenantId, async (client) => {
      const phone = f.phone && f.phone !== mine.phone
        && (await client.query(`select 1 from customers where organization_id = $1 and phone = $2`, [tenantId, f.phone])).rowCount === 0
        ? f.phone : mine.phone;
      const email = f.email && f.email !== mine.email?.toLowerCase()
        && (await client.query(`select 1 from customers where organization_id = $1 and lower(email) = $2 and id <> $3`, [tenantId, f.email, mine.id])).rowCount === 0
        ? f.email : mine.email;
      const fullName = f.fullName ?? mine.full_name;
      await client.query(
        `update customers set full_name = $3, email = $4, phone = $5, updated_at = now()
          where organization_id = $1 and id = $2`,
        [tenantId, mine.id, fullName, email, phone],
      );
      return { fullName, email, phone };
    });
  }

  private saveLink(tenantId: string, customerId: string, shopifyId: string, hash: string): Promise<unknown> {
    return withOrg(this.pool, tenantId, (client) =>
      client.query(
        `insert into shopify_customer_links (organization_id, customer_id, shopify_customer_id, synced_hash, synced_at)
         values ($1, $2, $3, $4, now())
         on conflict (organization_id, customer_id)
         do update set shopify_customer_id = excluded.shopify_customer_id, synced_hash = excluded.synced_hash, synced_at = now()`,
        [tenantId, customerId, shopifyId, hash],
      ),
    );
  }

  private input(f: CustomerFields) {
    const [firstName, ...rest] = (f.fullName ?? "").trim().split(/\s+/);
    return {
      ...(firstName ? { firstName } : {}),
      ...(rest.length ? { lastName: rest.join(" ") } : {}),
      ...(f.email ? { email: f.email } : {}),
      ...(f.phone ? { phone: f.phone } : {}),
    };
  }

  private async updateRemote(shop: string, token: string, id: string, f: CustomerFields): Promise<void> {
    const r = await this.graphql<{ customerUpdate: { userErrors: Array<{ message: string }> } }>(
      shop, token,
      `mutation upd($input: CustomerInput!) { customerUpdate(input: $input) { userErrors { message } } }`,
      { input: { id, ...this.input(f) } },
    );
    if (r.customerUpdate.userErrors[0]) throw new Error(r.customerUpdate.userErrors[0].message);
  }

  private async createRemote(shop: string, token: string, f: CustomerFields): Promise<string> {
    const r = await this.graphql<{ customerCreate: { customer: { id: string } | null; userErrors: Array<{ message: string }> } }>(
      shop, token,
      `mutation create($input: CustomerInput!) { customerCreate(input: $input) { customer { id } userErrors { message } } }`,
      { input: this.input(f) },
    );
    const err = r.customerCreate.userErrors[0];
    if (err || !r.customerCreate.customer) throw new Error(err?.message ?? "Shopify did not create the customer.");
    return r.customerCreate.customer.id;
  }

  private async graphql<T>(shop: string, token: string, query: string, variables: Record<string, unknown>): Promise<T> {
    const response = await this.fetchImpl(adminGraphqlUrl(shop), {
      method: "POST",
      headers: { "content-type": "application/json", "X-Shopify-Access-Token": token },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 401 || response.status === 403) {
      throw new ShopifyAdminAuthError(`Shopify refused the access token (${response.status}); check its scopes.`);
    }
    if (!response.ok) throw new Error(`Shopify answered HTTP ${response.status}.`);
    const body = (await response.json()) as { data?: unknown; errors?: Array<{ message: string }> };
    if (body.errors && body.errors.length > 0) throw new Error(`Shopify: ${body.errors[0]?.message ?? "unknown error"}`);
    return body.data as T;
  }
}
