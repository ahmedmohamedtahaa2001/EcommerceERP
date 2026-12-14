import { formatMfgNumber } from "@saturn/domain";
import type { PoolClient } from "pg";

/**
 * The next document number of the year for this business (`MO-2026-0001`,
 * `DM-2026-0001`), from a counter row updated in the caller's transaction,
 * so two requests never get the same number.
 */
export async function nextDocumentNumber(
  c: PoolClient,
  org: string,
  kind: "MO" | "DM",
  now: Date,
): Promise<string> {
  const year = Number(
    new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric" }).format(now),
  );
  const r = await c.query<{ last_value: number }>(
    `insert into mfg_sequences (organization_id, kind, year, last_value) values ($1, $2, $3, 1)
     on conflict (organization_id, kind, year) do update set last_value = mfg_sequences.last_value + 1
     returning last_value`,
    [org, kind, year],
  );
  return formatMfgNumber(kind, year, r.rows[0]!.last_value);
}
