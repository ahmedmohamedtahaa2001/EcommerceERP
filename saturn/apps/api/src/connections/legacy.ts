import type { Pool } from "pg";

import { isSealedField, sealField, SecretVault } from "./vault";

const COLUMNS: Record<string, readonly string[]> = {
  bosta_connections: ["api_key", "webhook_secret"],
  shopify_connections: ["webhook_secret", "client_secret", "admin_token", "token"],
};

/**
 * Encrypts Shopify and Bosta secrets that were saved before encryption
 * existed. Idempotent: sealed values are skipped. Runs as the server (no
 * signed-in user), across all businesses — or only `organizationId` when
 * given. Returns how many values changed.
 */
export async function encryptLegacyColumns(pool: Pool, organizationId?: string): Promise<number> {
  if (!SecretVault.fromEnv().configured) return 0;
  const client = await pool.connect();
  let changed = 0;
  try {
    for (const [table, columns] of Object.entries(COLUMNS)) {
      const { rows } = await client.query<Record<string, string | null> & { id: string }>(
        `select id, ${columns.join(", ")} from ${table}${organizationId ? " where organization_id = $1" : ""}`,
        organizationId ? [organizationId] : [],
      );
      for (const row of rows) {
        const updates = columns.filter((c) => row[c] && !isSealedField(row[c] ?? null));
        if (updates.length === 0) continue;
        await client.query(
          `update ${table} set ${updates.map((c, i) => `${c} = $${i + 2}`).join(", ")} where id = $1`,
          [row.id, ...updates.map((c) => sealField(row[c] ?? null))],
        );
        changed += updates.length;
      }
    }
  } finally {
    client.release();
  }
  return changed;
}
