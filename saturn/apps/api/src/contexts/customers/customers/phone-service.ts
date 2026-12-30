import { InvalidPhoneError, normalizePhone } from "@saturn/shared";
import type { Pool, PoolClient } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import { CustomerError, CustomerNotFoundError, CustomerValidationError, DuplicateCustomerPhoneError } from "./errors";

export interface CustomerPhone {
  id: string;
  phone: string;
  label: string | null;
  source: "person" | "merge" | "was_main";
  createdAt: Date;
  /** Other customers with this number, main or not. Families share phones, so it is said, not refused. */
  sharedWith: { id: string; name: string | null }[];
}

const MAX_PHONES = 10;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A customer's other phones (G32). `customers.phone` is the main one: orders
 * from the store are matched by it, messages go to it, Shopify holds it. An
 * extra number never matches an order to a customer; it only helps people find
 * and reach them.
 */
export class CustomerPhoneService {
  constructor(private readonly pool: Pool) {}

  async list(tenantId: string, customerId: string): Promise<CustomerPhone[]> {
    return withOrg(this.pool, tenantId, async (c) => {
      await this.mainPhone(c, tenantId, customerId, false);
      const { rows } = await c.query(
        `select p.id, p.phone, p.label, p.source, p.created_at,
                (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.full_name) order by x.created_at), '[]')
                   from (select o.id, o.full_name, o.created_at from customers o
                          where o.organization_id = $1 and o.id <> $2
                            and (o.phone = p.phone or o.id in (select e.customer_id from customer_phones e where e.organization_id = $1 and e.phone = p.phone))
                          order by o.created_at limit 5) x) as shared
           from customer_phones p join customers cu on cu.id = p.customer_id
          where p.organization_id = $1 and p.customer_id = $2 and p.phone <> cu.phone
          order by p.created_at, p.id`, [tenantId, customerId]);
      return rows.map((r) => ({ id: r.id, phone: r.phone, label: r.label, source: r.source, createdAt: r.created_at, sharedWith: r.shared }));
    });
  }

  /** Adding a number that is already there changes nothing. */
  async add(tenantId: string, customerId: string, userId: string | null, input: { phone?: unknown; label?: unknown }): Promise<{ phone: string; added: boolean }> {
    const phone = clean(input.phone);
    const label = typeof input.label === "string" && input.label.trim() !== "" ? input.label.trim() : null;
    if (label && label.length > 60) throw new CustomerValidationError("label must be at most 60 characters.");
    return withOrg(this.pool, tenantId, async (c) => {
      if ((await this.mainPhone(c, tenantId, customerId, true)) === phone) return { phone, added: false };
      const have = (await c.query<{ phone: string }>("select phone from customer_phones where organization_id = $1 and customer_id = $2", [tenantId, customerId])).rows;
      if (have.some((r) => r.phone === phone)) return { phone, added: false };
      if (have.length >= MAX_PHONES) throw new CustomerError("too-many-phones", `A customer can have at most ${MAX_PHONES} other phones.`, 409);
      await insert(c, tenantId, customerId, phone, label, "person", userId);
      return { phone, added: true };
    });
  }

  async remove(tenantId: string, customerId: string, phoneId: string): Promise<{ phone: string }> {
    return withOrg(this.pool, tenantId, async (c) => {
      await this.mainPhone(c, tenantId, customerId, true);
      return { phone: await this.take(c, tenantId, customerId, phoneId) };
    });
  }

  /**
   * The number changes places with the main one, which stays as an extra. The
   * change to `customers.phone` goes to Shopify like any edit by a person.
   */
  async makeMain(tenantId: string, customerId: string, phoneId: string, userId: string | null): Promise<{ before: string; after: string }> {
    return withOrg(this.pool, tenantId, async (c) => {
      const before = await this.mainPhone(c, tenantId, customerId, true);
      const after = await this.take(c, tenantId, customerId, phoneId);
      try {
        await c.query("update customers set phone = $3, updated_at = now() where organization_id = $1 and id = $2", [tenantId, customerId, after]);
      } catch (error) {
        const e = error as { code?: string; constraint?: string };
        if (e.code === "23505" && e.constraint === "customers_tenant_phone_key") throw new DuplicateCustomerPhoneError(after);
        throw error;
      }
      await insert(c, tenantId, customerId, before, null, "was_main", userId);
      return { before, after };
    });
  }

  private async take(c: PoolClient, tenantId: string, customerId: string, phoneId: string): Promise<string> {
    const row = UUID.test(phoneId)
      ? (await c.query<{ phone: string }>("delete from customer_phones where organization_id = $1 and customer_id = $2 and id = $3 returning phone", [tenantId, customerId, phoneId])).rows[0]
      : undefined;
    if (!row) throw new CustomerError("phone-not-found", "That phone is no longer on this customer.", 404);
    return row.phone;
  }

  /** Locking the customer makes two people changing the same phones take turns. */
  private async mainPhone(c: PoolClient, tenantId: string, customerId: string, lock: boolean): Promise<string> {
    const row = UUID.test(customerId)
      ? (await c.query<{ phone: string }>(`select phone from customers where organization_id = $1 and id = $2${lock ? " for update" : ""}`, [tenantId, customerId])).rows[0]
      : undefined;
    if (!row) throw new CustomerNotFoundError();
    return row.phone;
  }
}

function insert(c: PoolClient, tenantId: string, customerId: string, phone: string, label: string | null, source: CustomerPhone["source"], userId: string | null) {
  return c.query(
    `insert into customer_phones (organization_id, customer_id, phone, label, source, created_by) values ($1, $2, $3, $4, $5, $6) on conflict (customer_id, phone) do nothing`,
    [tenantId, customerId, phone, label, source, userId]);
}

function clean(raw: unknown): string {
  if (typeof raw !== "string") throw new CustomerValidationError("phone is required.");
  try {
    return normalizePhone(raw);
  } catch (error) {
    if (error instanceof InvalidPhoneError) throw new CustomerValidationError("phone must be an Egyptian mobile number.");
    throw error;
  }
}
