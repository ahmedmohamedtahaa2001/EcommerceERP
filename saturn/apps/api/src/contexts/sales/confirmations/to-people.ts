import type { PoolClient } from "pg";

/** The open questions of these orders go from automatic messages to people. In the caller's transaction. */
export async function callsToPeople(c: Pick<PoolClient, "query">, tenantId: string, orderIds: string[]): Promise<void> {
  await c.query("update cod_tasks set status = 'needs_agent' where organization_id = $1 and order_id = any($2::uuid[]) and status = 'pending'", [tenantId, orderIds]);
}
