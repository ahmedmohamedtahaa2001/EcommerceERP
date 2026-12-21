import { DomainError } from "@saturn/shared";
import type { Pool } from "pg";

import { businessCurrencyOf } from "../../platform/company/business-currency";
import type { OrderService } from "../orders/service";
import { withOrg } from "../../../infrastructure/supabase/with-org";
import { ChannelMappingError, mapEasyOrdersOrder, mapSallaOrder, type MappedOrder } from "./mappers";

export const CHANNEL_MAPPERS: Record<string, (body: unknown, businessCurrency: string) => MappedOrder | null> = {
  salla: mapSallaOrder,
  easyorders: mapEasyOrdersOrder,
};

export interface ChannelImport {
  id: string;
  provider: string;
  externalId: string;
  externalNumber: string | null;
  status: "pending" | "imported" | "failed";
  orderId: string | null;
  errorCode: string | null;
  errorDetail: string | null;
  attempts: number;
  createdAt: Date;
}

const COLS = `id, provider, external_id, external_number, status, order_id, error_code, error_detail, attempts, created_at`;
const toImport = (r: Record<string, unknown>): ChannelImport => ({
  id: r.id as string,
  provider: r.provider as string,
  externalId: r.external_id as string,
  externalNumber: (r.external_number as string | null) ?? null,
  status: r.status as ChannelImport["status"],
  orderId: (r.order_id as string | null) ?? null,
  errorCode: (r.error_code as string | null) ?? null,
  errorDetail: (r.error_detail as string | null) ?? null,
  attempts: r.attempts as number,
  createdAt: r.created_at as Date,
});

export class ChannelImportNotFoundError extends Error {
  readonly statusCode = 404;
}

/**
 * Imports orders pushed by store channels. Each external order is recorded
 * once; an order that can't be imported (unknown SKU, no phone…) is kept as
 * "failed" with the reason and can be retried after the fix.
 */
export class ChannelImportService {
  constructor(
    private readonly pool: Pool,
    private readonly orders: Pick<OrderService, "createOrder">,
  ) {}

  /** Handles one webhook body. Returns null for events that aren't new orders. */
  async receive(
    tenantId: string,
    connectionId: string,
    provider: string,
    body: unknown,
  ): Promise<ChannelImport | null> {
    const mapper = CHANNEL_MAPPERS[provider];
    if (!mapper) return null;
    let mapped: MappedOrder | null;
    const currency = await this.businessCurrency(tenantId);
    try {
      mapped = mapper(body, currency);
    } catch (error) {
      if (!(error instanceof ChannelMappingError)) throw error;
      const b = (body ?? {}) as Record<string, unknown>;
      const d = (b.data ?? b) as Record<string, unknown>;
      const externalId = String(d.id ?? d._id ?? `unknown-${Date.now()}`);
      const row = await this.record(tenantId, connectionId, provider, externalId, null, body);
      return this.finish(tenantId, row.id, { status: "failed", orderId: null, code: error.code, detail: error.message }, false);
    }
    if (!mapped) return null;
    const row = await this.record(tenantId, connectionId, provider, mapped.externalId, mapped.externalNumber, body);
    if (row.status === "imported") return row;
    return this.attempt(tenantId, row.id, provider, mapped, false);
  }

  async list(tenantId: string, status?: string, limit = 100): Promise<ChannelImport[]> {
    return withOrg(this.pool, tenantId, async (c) => {
      const { rows } = await c.query(
        `select ${COLS} from channel_order_imports
          where organization_id = $1 and ($2::text is null or status = $2)
          order by created_at desc limit $3`,
        [tenantId, status && ["pending", "imported", "failed"].includes(status) ? status : null, limit],
      );
      return rows.map(toImport);
    });
  }

  /** Tries a failed import again (e.g. after adding the missing SKU). */
  async retry(tenantId: string, id: string): Promise<ChannelImport> {
    const row = await withOrg(this.pool, tenantId, async (c) =>
      (await c.query(`select ${COLS}, payload from channel_order_imports where organization_id = $1 and id = $2`, [tenantId, id])).rows[0],
    );
    if (!row) throw new ChannelImportNotFoundError("Import not found.");
    if (row.status === "imported") return toImport(row);
    const mapper = CHANNEL_MAPPERS[row.provider as string];
    try {
      const mapped = mapper?.(row.payload, await this.businessCurrency(tenantId));
      if (!mapped) throw new ChannelMappingError("channel-not-an-order", "This event isn't a new order.");
      return await this.attempt(tenantId, id, row.provider as string, mapped, true);
    } catch (error) {
      if (!(error instanceof ChannelMappingError)) throw error;
      return this.finish(tenantId, id, { status: "failed", orderId: null, code: error.code, detail: error.message }, true);
    }
  }

  private businessCurrency(tenantId: string): Promise<string> {
    return withOrg(this.pool, tenantId, (c) => businessCurrencyOf(c, tenantId));
  }

  private async attempt(tenantId: string, importId: string, provider: string, mapped: MappedOrder, retry: boolean) {
    try {
      // Sold on the channel: its prices are kept as they were.
      const created = await this.orders.createOrder(tenantId, `${provider}-${mapped.externalId}`, mapped.request, {
        pricing: "source",
      });
      return this.finish(tenantId, importId, { status: "imported", orderId: created.result.order.id, code: null, detail: null }, retry);
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
      return this.finish(tenantId, importId, { status: "failed", orderId: null, code: error.code, detail: error.message }, retry);
    }
  }

  private async record(
    tenantId: string,
    connectionId: string,
    provider: string,
    externalId: string,
    externalNumber: string | null,
    payload: unknown,
  ): Promise<ChannelImport> {
    return withOrg(this.pool, tenantId, async (c) => {
      const { rows } = await c.query(
        `insert into channel_order_imports (organization_id, connection_id, provider, external_id, external_number, payload)
         values ($1, $2, $3, $4, $5, $6)
         on conflict (organization_id, provider, external_id)
         do update set updated_at = now()
         returning ${COLS}`,
        [tenantId, connectionId, provider, externalId, externalNumber, JSON.stringify(payload)],
      );
      return toImport(rows[0]);
    });
  }

  private async finish(
    tenantId: string,
    id: string,
    o: { status: "imported" | "failed"; orderId: string | null; code: string | null; detail: string | null },
    retry: boolean,
  ): Promise<ChannelImport> {
    return withOrg(this.pool, tenantId, async (c) => {
      const { rows } = await c.query(
        `update channel_order_imports
            set status = $3, order_id = $4, error_code = $5, error_detail = $6,
                attempts = attempts + $7, updated_at = now()
          where organization_id = $1 and id = $2 returning ${COLS}`,
        [tenantId, id, o.status, o.orderId, o.code, o.detail, retry ? 1 : 0],
      );
      return toImport(rows[0]);
    });
  }
}
