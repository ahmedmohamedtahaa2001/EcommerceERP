import { DomainError } from "@saturn/shared";
import type { PoolClient } from "pg";

import { InsufficientStockError, ReservationError } from "./reservation-errors";

export interface OrderHold {
  locationId: string;
  /** The items as they were checked. If the order has others by now, nothing is held. */
  lines: ReadonlyArray<{ variantId: string; quantity: number }>;
  ttlSeconds: number;
}

export class ItemsChangedError extends DomainError {
  readonly statusCode = 409;
  constructor() {
    super("order-changed-meanwhile", "The items of this order changed while it was being checked. Check it again.");
  }
}

/**
 * Holds an order's stock inside the caller's transaction, all lines or none
 * (`app_hold_order_stock`). The caller locks and moves the order in the same
 * transaction, so neither happens without the other.
 */
export async function holdOrderStock(
  client: Pick<PoolClient, "query">, tenantId: string, orderId: string, hold: OrderHold, actor: { type: "user" | "api_key"; id: string } | null,
): Promise<void> {
  const checked: Record<string, number> = {};
  for (const l of hold.lines) checked[l.variantId] = (checked[l.variantId] ?? 0) + l.quantity;
  try {
    await client.query("select app_hold_order_stock($1, $2, $3, $4::jsonb, $5, $6, $7)",
      [tenantId, orderId, hold.locationId, JSON.stringify(checked), hold.ttlSeconds, actor?.type ?? null, actor?.id ?? null]);
  } catch (error) {
    const { code, detail } = error as { code?: string; detail?: string };
    if (code === "SH001") throw new ReservationError("location-not-found", "Choose one of your warehouses.", 404);
    if (code === "SH004") throw new ReservationError("not-your-warehouse", "You are not assigned to this warehouse, so you can't hold its stock.", 403);
    if (code === "SH002") throw new ItemsChangedError();
    if (code === "SH003") {
      const [available, needed] = (detail ?? "0/0").split("/").map(Number);
      throw new InsufficientStockError(available!, needed!);
    }
    throw error;
  }
}
