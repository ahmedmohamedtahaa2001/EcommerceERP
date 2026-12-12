import { withOrg } from "../../../infrastructure/supabase/with-org";
import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { CodService, RiskTier } from "./service";

export class GatingError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 422) {
    super(message);
    this.name = "GatingError";
    this.statusCode = statusCode;
  }
}

export type GateOutcome =
  /** Risk is low: the order may be dispatched as soon as it is confirmed. */
  | "auto_dispatch"
  /** Risk is medium: a confirmation task is required first. */
  | "confirmation_required"
  /** Risk is high: the order is held and an exception is raised. */
  | "hold";

export interface GateDecision {
  outcome: GateOutcome;
  tier: RiskTier;
  reasons: string[];
  /** The exception created when the order is held. */
  exceptionId: string | null;
  /** The confirmation task created when one is required. */
  taskId: string | null;
}

/**
 * Risk-based gating (roadmap P2-S7-T03): low → auto-dispatch after
 * confirmation, medium → confirmation required, high → hold with an
 * exception. The thresholds live in the tenant's risk settings, not in the
 * code; they can be overridden per call.
 */
export class RiskGateService {
  constructor(
    private readonly deps: {
      pool: Pool;
      cod: CodService;
      /** Threshold overrides, e.g. `{ medium: 20, high: 60 }`. */
      thresholds?: { medium: number; high: number };
    },
  ) {}

  async gate(
    tenantId: string,
    orderId: string,
    input: {
      channel?: "whatsapp" | "sms" | "call";
      /** Threshold overrides, e.g. the tenant's stored risk settings. */
      thresholds?: { medium: number; high: number };
    } = {},
  ): Promise<GateDecision> {
    const score = await this.deps.cod.scoreOrder(tenantId, orderId);
    const thresholds = input.thresholds ??
      this.deps.thresholds ?? { medium: 25, high: 60 };
    const points = score.points;

    if (points >= thresholds.high) {
      const exceptionId = randomUUID();
      await withOrg(this.deps.pool, tenantId, async (client) => {
        await client.query(
          `insert into exceptions
             (id, organization_id, order_id, reason_code, status, metadata, due_at)
           values ($1,$2,$3,'HIGH_RISK','open',$4, now() + interval '1 day')`,
          [
            exceptionId,
            tenantId,
            orderId,
            JSON.stringify({
              tier: score.tier,
              reasons: score.reasons,
              suggestion: "offer prepaid conversion",
            }),
          ],
        );
      });
      return {
        outcome: "hold",
        tier: score.tier,
        reasons: score.reasons,
        exceptionId,
        taskId: null,
      };
    }

    if (points >= thresholds.medium) {
      const task = await this.deps.cod.createTask(tenantId, {
        orderId,
        ...(input.channel !== undefined ? { channel: input.channel } : {}),
      });
      return {
        outcome: "confirmation_required",
        tier: score.tier,
        reasons: score.reasons,
        exceptionId: null,
        taskId: task.id,
      };
    }

    return {
      outcome: "auto_dispatch",
      tier: score.tier,
      reasons: score.reasons,
      exceptionId: null,
      taskId: null,
    };
  }
}
