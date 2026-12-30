import type { AccessPolicy } from "@saturn/domain";
import { withOrg } from "../../../infrastructure/supabase/with-org";
import { keysetClause, type KeysetFilter } from "../platform/service";
import type { Pool } from "pg";

import type { ApiKeyRecord, ApiKeyStore, ApiKeySummary } from "./types";

interface ApiKeyRow {
  id: string;
  organization_id: string;
  name: string;
  key_hash: string;
  key_prefix: string;
  scopes: string[];
  ip_allowlist: string[] | null;
  created_by: string | null;
  created_at: Date;
  last_used_at: Date | null;
  revoked_at: Date | null;
}

function toRecord(row: ApiKeyRow): ApiKeyRecord {
  return {
    id: row.id,
    tenantId: row.organization_id,
    name: row.name,
    keyHash: row.key_hash,
    keyPrefix: row.key_prefix,
    scopes: row.scopes,
    ipAllowlist: row.ip_allowlist,
    createdBy: row.created_by,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
  };
}

function toSummary(row: ApiKeyRow): ApiKeySummary {
  return {
    id: row.id,
    name: row.name,
    keyPrefix: row.key_prefix,
    scopes: row.scopes,
    ipAllowlist: row.ip_allowlist,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
  };
}

export class PgApiKeyStore implements ApiKeyStore {
  constructor(private readonly pool: Pool) {}

  async create(key: ApiKeyRecord): Promise<void> {
    await withOrg(this.pool, key.tenantId, (client) =>
      client.query(
        `insert into api_keys
           (id, organization_id, name, key_hash, key_prefix, scopes, ip_allowlist,
            created_by, created_at, last_used_at, revoked_at)
         values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9, $10, $11)`,
        [
          key.id,
          key.tenantId,
          key.name,
          key.keyHash,
          key.keyPrefix,
          JSON.stringify(key.scopes),
          key.ipAllowlist === null ? null : JSON.stringify(key.ipAllowlist),
          key.createdBy,
          key.createdAt,
          key.lastUsedAt,
          key.revokedAt,
        ],
      ),
    );
  }

  /**
   * Auth lookup: no tenant is known yet, so this goes through the
   * SECURITY DEFINER `find_api_key_by_hash` function (see migration 0003),
   * which also stamps `last_used_at`. Any role can call it; every other
   * access path stays tenant-scoped by RLS.
   */
  async findByHash(keyHash: string): Promise<(ApiKeyRecord & { accessPolicy?: AccessPolicy }) | null> {
    const result = await this.pool.query<ApiKeyRow>(
      "select * from find_api_key_by_hash($1)",
      [keyHash],
    );
    const row = result.rows[0];
    if (!row) return null;
    const policy = await this.pool.query<{ access_policy: AccessPolicy }>(
      "select access_policy from organizations where id = $1", [toRecord(row).tenantId]);
    return { ...toRecord(row), accessPolicy: policy.rows[0]?.access_policy ?? "current" };
  }

  async list(
    tenantId: string,
    filter: KeysetFilter = {},
  ): Promise<ApiKeySummary[]> {
    return withOrg(this.pool, tenantId, async (client) => {
      const conditions = ["organization_id = $1"];
      const params: unknown[] = [tenantId];
      const limitClause = keysetClause(filter, conditions, params);
      const result = await client.query<ApiKeyRow>(
        `select * from api_keys
          where ${conditions.join(" and ")}
          order by created_at desc, id desc${limitClause}`,
        params,
      );
      return result.rows.map(toSummary);
    });
  }

  async getById(tenantId: string, id: string): Promise<ApiKeySummary | null> {
    return withOrg(this.pool, tenantId, async (client) => {
      const result = await client.query<ApiKeyRow>(
        `select * from api_keys
          where organization_id = $1
            and id = $2`,
        [tenantId, id],
      );
      const row = result.rows[0];
      return row ? toSummary(row) : null;
    });
  }

  async revoke(
    tenantId: string,
    id: string,
    revokedAt: Date,
  ): Promise<boolean> {
    return withOrg(this.pool, tenantId, async (client) => {
      const result = await client.query<{ id: string }>(
        `update api_keys
            set revoked_at = $3
          where id = $2
            and organization_id = $1
            and revoked_at is null
          returning id`,
        [tenantId, id, revokedAt],
      );
      return result.rowCount === 1;
    });
  }
}
