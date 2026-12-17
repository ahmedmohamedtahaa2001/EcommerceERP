import type { Pool } from "pg";

import { withOrg } from "../../../infrastructure/supabase/with-org";
import { type HealthFacts, type HealthVerdict, healthOf } from "./rules";

export interface ProviderHealth extends HealthFacts, HealthVerdict {
  provider: "shopify" | "bosta";
  lastWebhookAt: string | null;
}

export interface IntegrationHealth {
  checkedAt: string;
  providers: ProviderHealth[];
  lastRun: { status: string; startedAt: string; finishedAt: string | null; failedSteps: string[] } | null;
  deadLetters: number;
}

interface Row {
  shop_connected: boolean;
  shop_error: string | null;
  shop_success: Date | null;
  bosta_connected: boolean;
  bosta_error: string | null;
  bosta_success: Date | null;
  edits_pending: number;
  edits_failed: number;
  edits_oldest: Date | null;
  failed_imports: number;
  dlq: number;
  run_status: string | null;
  run_started: Date | null;
  run_finished: Date | null;
  run_steps: Array<{ name: string; status: string }> | null;
}

interface InboxRow {
  provider: "shopify" | "bosta";
  waiting: number;
  dead: number;
  oldest: Date | null;
  last: Date | null;
}

const iso = (d: Date | null): string | null => d?.toISOString() ?? null;

/**
 * One read of everything that says whether the store links work: connection
 * errors, how fresh the data is, edits waiting to go out, webhooks waiting or
 * given up, failing imports. Read-only; one transaction, a handful of index
 * lookups.
 */
export class IntegrationHealthService {
  constructor(
    private readonly pool: Pool,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async read(tenantId: string): Promise<IntegrationHealth> {
    return withOrg(this.pool, tenantId, async (client) => {
      const main = await client.query<Row>(
        `select
           exists (select 1 from shopify_connections where organization_id = $1 and active) as shop_connected,
           (select last_test_error from shopify_connections where organization_id = $1 and active limit 1) as shop_error,
           (select max(finished_at) from sync_runs where organization_id = $1 and status in ('success', 'partial')) as shop_success,
           exists (select 1 from bosta_connections where organization_id = $1 and active) as bosta_connected,
           (select last_sync_error from bosta_connections where organization_id = $1 and active limit 1) as bosta_error,
           (select last_synced_at from bosta_connections where organization_id = $1 and active limit 1) as bosta_success,
           (select count(*)::int from shopify_pending_writes where organization_id = $1 and status = 'pending') as edits_pending,
           (select count(*)::int from shopify_pending_writes where organization_id = $1 and status = 'failed') as edits_failed,
           (select min(created_at) from shopify_pending_writes where organization_id = $1 and status = 'pending') as edits_oldest,
           (select count(*)::int from shopify_order_imports where organization_id = $1 and status = 'failed') as failed_imports,
           (select count(*)::int from dlq_entries where organization_id = $1 and status = 'dead') as dlq,
           r.status as run_status, r.started_at as run_started, r.finished_at as run_finished, r.steps as run_steps
         from (select 1) one
         left join lateral (
           select status, started_at, finished_at, steps from sync_runs
            where organization_id = $1 order by started_at desc limit 1) r on true`,
        [tenantId],
      );
      const inbox = await client.query<InboxRow>(
        `select provider,
                count(*) filter (where status in ('received', 'processing', 'failed'))::int as waiting,
                count(*) filter (where status = 'dead')::int as dead,
                min(received_at) filter (where status in ('received', 'processing', 'failed')) as oldest,
                max(received_at) as last
           from integration_inbox where organization_id = $1 group by provider`,
        [tenantId],
      );
      const row = main.rows[0]!;
      const box = (p: "shopify" | "bosta") => inbox.rows.find((r) => r.provider === p);
      const now = this.now();
      const provider = (p: "shopify" | "bosta", facts: HealthFacts): ProviderHealth => ({
        provider: p,
        ...facts,
        ...healthOf(facts, now),
        lastWebhookAt: iso(box(p)?.last ?? null),
      });
      return {
        checkedAt: now.toISOString(),
        providers: [
          provider("shopify", {
            connected: row.shop_connected,
            lastError: row.shop_error,
            lastSuccessAt: iso(row.shop_success),
            pendingEdits: row.edits_pending,
            failedEdits: row.edits_failed,
            oldestPendingEditAt: iso(row.edits_oldest),
            waitingWebhooks: box("shopify")?.waiting ?? 0,
            deadWebhooks: box("shopify")?.dead ?? 0,
            oldestWaitingWebhookAt: iso(box("shopify")?.oldest ?? null),
            failedImports: row.failed_imports,
          }),
          provider("bosta", {
            connected: row.bosta_connected,
            lastError: row.bosta_error,
            lastSuccessAt: iso(row.bosta_success),
            pendingEdits: 0,
            failedEdits: 0,
            oldestPendingEditAt: null,
            waitingWebhooks: box("bosta")?.waiting ?? 0,
            deadWebhooks: box("bosta")?.dead ?? 0,
            oldestWaitingWebhookAt: iso(box("bosta")?.oldest ?? null),
            failedImports: 0,
          }),
        ],
        lastRun: row.run_status
          ? {
              status: row.run_status,
              startedAt: row.run_started!.toISOString(),
              finishedAt: iso(row.run_finished),
              failedSteps: (row.run_steps ?? []).filter((s) => s.status === "failed").map((s) => s.name),
            }
          : null,
        deadLetters: row.dlq,
      };
    });
  }
}
