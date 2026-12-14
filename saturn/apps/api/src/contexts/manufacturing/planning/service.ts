import { suggestedToMake } from "@saturn/domain";
import type { MfgDemandInput } from "@saturn/contracts";
import type { Pool } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import {
  ManufacturingConflictError,
  ManufacturingNotFoundError,
  ManufacturingValidationError,
  isUniqueViolation,
} from "../engineering/errors";
import type { Actor } from "../engineering/types";
import { nextDocumentNumber } from "./numbers";
import * as store from "./pg-store";
import type { Demand, PlanningRow } from "./types";

/**
 * Production demand: what needs making, and why. Make to order (from a sales
 * order line) or make to stock (replenishment, manual). Manufacturing
 * orders are linked to demand through allocations, so one MO can serve
 * several demands and one demand can be split over several MOs.
 */
export class PlanningService {
  constructor(private readonly deps: { pool: Pool; clock: { now(): Date } }) {}

  listDemands(org: string, filter: { status?: string; variantId?: string; productId?: string }): Promise<Demand[]> {
    return withOrg(this.deps.pool, org, (c) => store.listDemands(c, org, filter));
  }

  async createDemand(org: string, input: MfgDemandInput, actor: Actor): Promise<Demand> {
    return withOrg(this.deps.pool, org, async (c) => {
      if (!(await store.variantExists(c, org, input.variantId))) throw new ManufacturingNotFoundError("Variant");
      const id = await store.insertDemand(c, org, {
        number: await nextDocumentNumber(c, org, "DM", this.deps.clock.now()),
        source: input.source,
        orderId: null,
        orderLineId: null,
        variantId: input.variantId,
        quantity: input.quantity,
        dueDate: input.dueDate,
        priority: input.priority,
        notes: input.notes,
        createdBy: actor.id,
      });
      return (await store.getDemand(c, org, id))!;
    });
  }

  /**
   * Make to order: one demand per line of a sales order, for the line's
   * quantity. A line that already has a demand is refused.
   */
  async createFromOrder(
    org: string,
    input: {
      orderId?: string | undefined;
      orderNumber?: string | undefined;
      orderLineIds?: string[] | undefined;
      dueDate: string | null;
      priority: string;
    },
    actor: Actor,
  ): Promise<Demand[]> {
    try {
      return await withOrg(this.deps.pool, org, async (c) => {
        const order = await store.findOrder(c, org, input);
        if (!order) throw new ManufacturingNotFoundError("Order");
        const lines = await store.orderLines(c, org, order.id);
        const wanted = input.orderLineIds ? new Set(input.orderLineIds) : null;
        const chosen = wanted ? lines.filter((l) => wanted.has(l.id)) : lines;
        if (wanted && chosen.length !== wanted.size) {
          throw new ManufacturingValidationError("Some lines don't belong to this order.");
        }
        if (chosen.length === 0) throw new ManufacturingValidationError("This order has no lines to make.");
        const created: Demand[] = [];
        for (const line of chosen) {
          const id = await store.insertDemand(c, org, {
            number: await nextDocumentNumber(c, org, "DM", this.deps.clock.now()),
            source: "sales_order",
            orderId: order.id,
            orderLineId: line.id,
            variantId: line.variantId,
            quantity: line.quantity,
            dueDate: input.dueDate,
            priority: input.priority,
            notes: null,
            createdBy: actor.id,
          });
          created.push((await store.getDemand(c, org, id))!);
        }
        return created;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ManufacturingConflictError("mfg-demand-exists", "A line of this order already has production demand.");
      }
      throw error;
    }
  }

  /** Cancels open demand that no manufacturing order is planned for. */
  async cancelDemand(org: string, id: string): Promise<Demand> {
    return withOrg(this.deps.pool, org, async (c) => {
      const demand = await store.lockDemand(c, org, id);
      if (!demand) throw new ManufacturingNotFoundError("Demand");
      if (demand.status !== "open") {
        throw new ManufacturingConflictError("mfg-demand-not-open", "Only open demand can be cancelled.");
      }
      if ((await store.allocatedQty(c, org, id)) > 0) {
        throw new ManufacturingConflictError(
          "mfg-demand-planned",
          "A manufacturing order is planned for this demand. Cancel that order first.",
        );
      }
      await store.setDemandStatus(c, org, id, "cancelled");
      return (await store.getDemand(c, org, id))!;
    });
  }

  /** Per variant: open demand, planned, finished stock and what is left to make. */
  async planningBoard(org: string): Promise<PlanningRow[]> {
    const rows = await withOrg(this.deps.pool, org, (c) => store.planningRows(c, org));
    return rows.map((r) => ({
      ...r,
      toMake: suggestedToMake({ openDemand: r.openDemand, allocated: r.allocated, availableStock: r.availableStock }),
    }));
  }
}
