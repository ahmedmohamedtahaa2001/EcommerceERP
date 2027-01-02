import { randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

import nodemailer from "nodemailer";
import type { Pool } from "pg";

import { isPrivateAddress } from "../../../infrastructure/net/public-url";
import { runAsServer } from "../../../infrastructure/supabase/request-context";
import { withOrg } from "../../../infrastructure/supabase/with-org";
import { gatewayOrigin, internalOrigins, isInternalGateway } from "../whatsapp/openwa/address";
import {
  defaultProviderFetch,
  PROVIDERS,
  providerById,
  type ProviderDefinition,
  type ProviderFetch,
  type TestResult,
} from "./providers";
import { redactSecrets, secretHint, SecretVault } from "./vault";

/**
 * The credentials center: connect, test, update and remove provider
 * accounts. Secrets go in encrypted and never come back out through the
 * API — only a hint (last 4 characters) and whether each one is set.
 * Server code that needs the real values calls `credentialsFor`.
 */

export class ConnectionError extends Error {
  readonly statusCode: number;
  readonly code = "connection-invalid";
  constructor(message: string, statusCode = 422) {
    super(message);
    this.name = "ConnectionError";
    this.statusCode = statusCode;
  }
}

export interface ConnectionView {
  id: string;
  provider: string;
  label: string;
  config: Record<string, string>;
  /** For each secret field: whether it's set, and its hint. Never the value. */
  secrets: Record<string, { set: boolean; hint: string | null }>;
  active: boolean;
  status: "untested" | "ok" | "failed" | "saved";
  lastTestedAt: Date | null;
  lastError: string | null;
  webhookPath: string | null;
  updatedAt: Date;
}

export interface Credentials {
  connectionId: string;
  config: Record<string, string>;
  secrets: Record<string, string>;
}

interface Row {
  id: string;
  provider: string;
  label: string;
  config: Record<string, string>;
  secrets_enc: string | null;
  secret_hints: Record<string, string>;
  active: boolean;
  status: ConnectionView["status"];
  last_tested_at: Date | null;
  last_error: string | null;
  updated_at: Date;
}

const COLUMNS = `id, provider, label, config, secrets_enc, secret_hints, active, status,
                 last_tested_at, last_error, updated_at`;

export { isPrivateAddress } from "../../../infrastructure/net/public-url";

export class ConnectionService {
  constructor(
    private readonly deps: {
      pool: Pool;
      vault: SecretVault;
      fetch?: ProviderFetch;
      /** Resolves a hostname for the private-address check (tests inject one). */
      resolve?: (host: string) => Promise<string[]>;
      clock?: { now(): Date };
    },
  ) {}

  get vaultConfigured(): boolean {
    return this.deps.vault.configured;
  }

  catalogue(): readonly ProviderDefinition[] {
    return PROVIDERS;
  }

  async list(tenantId: string): Promise<ConnectionView[]> {
    return withOrg(this.deps.pool, tenantId, async (c) => {
      const { rows } = await c.query<Row>(
        `select ${COLUMNS} from provider_connections where organization_id = $1 order by provider, label`,
        [tenantId],
      );
      return rows.map((r) => this.view(r));
    });
  }

  async get(tenantId: string, id: string): Promise<ConnectionView> {
    return this.view(await this.row(tenantId, id));
  }

  /**
   * Creates a connection. Secret fields left empty are generated when the
   * provider asks for it (webhook tokens), otherwise required ones fail.
   */
  async create(
    tenantId: string,
    actorId: string | null,
    input: { provider?: unknown; label?: unknown; values?: unknown },
  ): Promise<ConnectionView> {
    const provider = providerById(String(input.provider ?? ""));
    if (!provider) throw new ConnectionError("Unknown provider.");
    const label = this.label(input.label);
    const { config, secrets } = this.split(provider, input.values, {});
    this.requireAll(provider, config, secrets);
    const sealed = Object.keys(secrets).length > 0 ? this.deps.vault.encrypt(secrets) : null;
    return withOrg(this.deps.pool, tenantId, async (c) => {
      try {
        const { rows } = await c.query<Row>(
          `insert into provider_connections
             (organization_id, provider, label, config, secrets_enc, secret_hints, created_by, updated_by)
           values ($1, $2, $3, $4, $5, $6, $7, $7)
           returning ${COLUMNS}`,
          [tenantId, provider.id, label, config, sealed, hints(secrets), actorId],
        );
        return this.view(rows[0]!);
      } catch (error) {
        if ((error as { code?: string }).code === "23505") {
          throw new ConnectionError(`A ${provider.name.en} connection named "${label}" already exists.`, 409);
        }
        throw error;
      }
    });
  }

  /**
   * Updates settings and secrets. A secret sent as "" or left out keeps its
   * current value; send `clear: ["field"]` to remove an optional one.
   */
  async update(
    tenantId: string,
    actorId: string | null,
    id: string,
    input: { label?: unknown; values?: unknown; active?: unknown; clear?: unknown },
  ): Promise<ConnectionView> {
    const row = await this.row(tenantId, id);
    const provider = providerById(row.provider)!;
    const current = this.deps.vault.decrypt(row.secrets_enc);
    const { config, secrets } = this.split(provider, input.values, current, row.config);
    if (Array.isArray(input.clear)) {
      for (const key of input.clear) {
        const field = provider.fields.find((x) => x.key === key);
        if (field && !field.required) {
          delete secrets[field.key];
          delete config[field.key];
        }
      }
    }
    this.requireAll(provider, config, secrets);
    // Else whoever may change the address could have the stored key sent to a server of their own, and read it there.
    if (provider.id === "whatsapp_openwa" && gatewayOrigin(config.base_url ?? "") !== gatewayOrigin(row.config.base_url ?? "")
      && !String((input.values as Record<string, unknown> | undefined)?.api_key ?? "").trim()) {
      throw new ConnectionError("The address changed: enter the API key again.");
    }
    const label = input.label === undefined ? row.label : this.label(input.label);
    const active = typeof input.active === "boolean" ? input.active : row.active;
    const sealed = Object.keys(secrets).length > 0 ? this.deps.vault.encrypt(secrets) : null;
    return withOrg(this.deps.pool, tenantId, async (c) => {
      const { rows } = await c.query<Row>(
        `update provider_connections
            set label = $3, config = $4, secrets_enc = $5, secret_hints = $6, active = $7,
                status = 'untested', last_error = null, updated_by = $8, updated_at = now()
          where organization_id = $1 and id = $2
          returning ${COLUMNS}`,
        [tenantId, id, label, config, sealed, hints(secrets), active, actorId],
      );
      return this.view(rows[0]!);
    });
  }

  async remove(tenantId: string, id: string): Promise<void> {
    await this.row(tenantId, id);
    await withOrg(this.deps.pool, tenantId, (c) =>
      c.query("delete from provider_connections where organization_id = $1 and id = $2", [tenantId, id]),
    );
  }

  /** Checks the stored credentials against the provider and records the result. */
  async test(tenantId: string, id: string): Promise<TestResult & { status: ConnectionView["status"] }> {
    const row = await this.row(tenantId, id);
    const provider = providerById(row.provider)!;
    const values = { config: row.config, secrets: this.deps.vault.decrypt(row.secrets_enc) };
    let result: TestResult | null;
    try {
      result =
        provider.id === "smtp"
          ? await this.testSmtp(values)
          : provider.test
            ? await this.guardedTest(provider, values)
            : null;
    } catch (error) {
      result = { ok: false, detail: (error as Error).message.slice(0, 300) };
    }
    if (result) result = { ...result, detail: redactSecrets(result.detail, values.secrets) };
    const status = result === null ? "saved" : result.ok ? "ok" : "failed";
    await withOrg(this.deps.pool, tenantId, (c) =>
      c.query(
        `update provider_connections set status = $3, last_tested_at = now(), last_error = $4
          where organization_id = $1 and id = $2`,
        [tenantId, id, status, result && !result.ok ? result.detail : null],
      ),
    );
    return {
      status,
      ok: result?.ok ?? true,
      detail: result?.detail ?? "Saved. This provider has no safe test call; it will be checked on first use.",
    };
  }

  /**
   * The active connection's real credentials, for server code that sends on
   * the business's behalf. Works for any member (not only the owner).
   */
  async credentialsFor(tenantId: string, provider: string): Promise<Credentials | null> {
    const row = await withOrg(this.deps.pool, tenantId, async (c) =>
      (
        await c.query<{ id: string; config: Record<string, string>; secrets_enc: string | null }>(
          "select * from provider_connection_for_use($1, $2)",
          [tenantId, provider],
        )
      ).rows[0],
    );
    if (!row) return null;
    return { connectionId: row.id, config: row.config, secrets: this.deps.vault.decrypt(row.secrets_enc) };
  }

  /** A connection as an inbound webhook sees it (no signed-in user). */
  async forWebhook(
    id: string,
  ): Promise<(Credentials & { organizationId: string; provider: string }) | null> {
    const client = await this.deps.pool.connect();
    try {
      const { rows } = await client.query<{
        organization_id: string; provider: string; config: Record<string, string>;
        secrets_enc: string | null; active: boolean;
      }>("select * from provider_connection_for_webhook($1)", [id]);
      const row = rows[0];
      if (!row || !row.active) return null;
      return {
        connectionId: id,
        organizationId: row.organization_id,
        provider: row.provider,
        config: row.config,
        secrets: this.deps.vault.decrypt(row.secrets_enc),
      };
    } finally {
      client.release();
    }
  }

  /** A fresh look at this gateway found that nothing can be sent. An old look says nothing. */
  async cannotSend(tenantId: string, connectionId: string): Promise<boolean> {
    return runAsServer(async () => (await this.deps.pool.query(
      `select 1 from provider_connections where organization_id = $1 and id = $2 and live_state in ('unreachable', 'needs_login', 'stopped')
          and live_checked_at > now() - interval '15 minutes'`, [tenantId, connectionId])).rowCount! > 0);
  }

  /** Records a failure seen while using a connection (e.g. a rejected token). */
  async reportFailure(tenantId: string, connectionId: string, message: string): Promise<void> {
    await withOrg(this.deps.pool, tenantId, (c) =>
      c.query(
        `update provider_connections set status = 'failed', last_error = $3, last_tested_at = now()
          where organization_id = $1 and id = $2`,
        [tenantId, connectionId, message.slice(0, 300)],
      ),
    ).catch(() => undefined);
  }

  // ---------------------------------------------------------------------------

  private async guardedTest(
    provider: ProviderDefinition,
    values: { config: Record<string, string>; secrets: Record<string, string> },
  ): Promise<TestResult> {
    if (provider.id === "custom_http") {
      let host: string;
      try {
        // The host actually called: an absolute health_path replaces base_url's.
        const base = new URL(values.config.base_url ?? "");
        host = new URL(values.config.health_path ?? "", base).hostname;
        if (host !== base.hostname && (await this.isPrivateHost(base.hostname))) {
          return { ok: false, detail: "That address is on a private network; only public APIs can be tested." };
        }
      } catch {
        return { ok: false, detail: "Base URL is not a valid URL." };
      }
      if (await this.isPrivateHost(host)) {
        return { ok: false, detail: "That address is on a private network; only public APIs can be tested." };
      }
    }
    return provider.test!(values, this.deps.fetch ?? defaultProviderFetch);
  }

  private async isPrivateHost(host: string): Promise<boolean> {
    const bare = host.replace(/^\[|\]$/g, "");
    if (bare === "localhost" || bare.endsWith(".localhost") || bare.endsWith(".internal")) return true;
    if (isIP(bare)) return isPrivateAddress(bare);
    const addresses = this.deps.resolve
      ? await this.deps.resolve(bare)
      : (await lookup(bare, { all: true })).map((a) => a.address);
    return addresses.length === 0 || addresses.some(isPrivateAddress);
  }

  private async testSmtp(values: {
    config: Record<string, string>;
    secrets: Record<string, string>;
  }): Promise<TestResult> {
    if (await this.isPrivateHost(values.config.host ?? "")) {
      return { ok: false, detail: "That mail server is on a private network." };
    }
    const transport = smtpTransport(values);
    await transport.verify();
    transport.close();
    return { ok: true, detail: `${values.config.host}:${values.config.port} accepted the login` };
  }

  private async row(tenantId: string, id: string): Promise<Row> {
    const row = await withOrg(this.deps.pool, tenantId, async (c) =>
      (
        await c.query<Row>(
          `select ${COLUMNS} from provider_connections where organization_id = $1 and id = $2`,
          [tenantId, id],
        )
      ).rows[0],
    );
    if (!row) throw new ConnectionError("Connection not found.", 404);
    return row;
  }

  private view(r: Row): ConnectionView {
    const provider = providerById(r.provider);
    const secrets: ConnectionView["secrets"] = {};
    for (const field of provider?.fields ?? []) {
      if (field.secret) {
        const hint = r.secret_hints[field.key] ?? null;
        secrets[field.key] = { set: hint !== null, hint };
      }
    }
    return {
      id: r.id,
      provider: r.provider,
      label: r.label,
      config: r.config,
      secrets,
      active: r.active,
      status: r.status,
      lastTestedAt: r.last_tested_at,
      lastError: r.last_error,
      webhookPath: provider?.webhook ? `/v1/webhooks/connections/${r.id}` : null,
      updatedAt: r.updated_at,
    };
  }

  private label(value: unknown): string {
    if (value === undefined || value === null || value === "") return "default";
    if (typeof value !== "string" || value.trim().length === 0 || value.trim().length > 80) {
      throw new ConnectionError("label must be 1 to 80 characters.");
    }
    return value.trim();
  }

  /** Splits submitted values into config and secrets, keeping current secrets when left blank. */
  private split(
    provider: ProviderDefinition,
    raw: unknown,
    currentSecrets: Record<string, string>,
    currentConfig: Record<string, string> = {},
  ): { config: Record<string, string>; secrets: Record<string, string> } {
    if (raw !== undefined && (typeof raw !== "object" || raw === null || Array.isArray(raw))) {
      throw new ConnectionError("values must be an object of field → value.");
    }
    const values = (raw ?? {}) as Record<string, unknown>;
    const known = new Set(provider.fields.map((x) => x.key));
    for (const key of Object.keys(values)) {
      if (!known.has(key)) throw new ConnectionError(`Unknown field "${key}" for ${provider.name.en}.`);
    }
    const config: Record<string, string> = { ...currentConfig };
    const secrets: Record<string, string> = { ...currentSecrets };
    for (const field of provider.fields) {
      const given = values[field.key];
      if (given !== undefined && given !== null && typeof given !== "string" && typeof given !== "number" && typeof given !== "boolean") {
        throw new ConnectionError(`${field.label.en} must be text.`);
      }
      const text = given === undefined || given === null ? "" : String(given).trim();
      if (text.length > 4000) throw new ConnectionError(`${field.label.en} is too long.`);
      if (field.secret) {
        if (text !== "" && field.minLength && text.length < field.minLength) throw new ConnectionError(`${field.label.en} needs at least ${field.minLength} characters.`);
        if (text !== "") secrets[field.key] = text;
        else if (!secrets[field.key] && field.generate) secrets[field.key] = randomBytes(24).toString("base64url");
      } else {
        if (text !== "") config[field.key] = text;
        else if (given !== undefined && !field.required) delete config[field.key];
        if (!config[field.key] && field.default) config[field.key] = field.default;
        if (config[field.key] && field.kind === "select" && field.options && !field.options.includes(config[field.key]!)) {
          throw new ConnectionError(`${field.label.en} must be one of: ${field.options.join(", ")}.`);
        }
        if (config[field.key] && field.kind === "number" && !/^\d{1,6}$/.test(config[field.key]!)) {
          throw new ConnectionError(`${field.label.en} must be a number.`);
        }
        // An address is looked at when it is given: one that is no longer allowed must not stop anybody from switching it off. Each request checks it again.
        if (text !== "" && field.key === "base_url" && provider.id === "whatsapp_openwa" && gatewayOrigin(config[field.key]!) === null) {
          throw new ConnectionError(`${field.label.en} must look like https://wa.example.com, without a password, "?" or "#".`);
        }
        // An OpenWA gateway may stand in the server's own network, where whoever runs the server has listed it.
        if (text !== "" && field.kind === "url" && !/^https:\/\//i.test(config[field.key]!)
          && !(provider.id === "whatsapp_openwa" && isInternalGateway(config[field.key]!, internalOrigins()))) {
          throw new ConnectionError(`${field.label.en} must start with https://`);
        }
      }
    }
    return { config, secrets };
  }

  private requireAll(
    provider: ProviderDefinition,
    config: Record<string, string>,
    secrets: Record<string, string>,
  ): void {
    const missing = provider.fields
      .filter((x) => x.required && !(x.secret ? secrets[x.key] : config[x.key]))
      .map((x) => x.label.en);
    if (missing.length > 0) throw new ConnectionError(`Missing: ${missing.join(", ")}.`);
  }
}

function hints(secrets: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(secrets).map(([k, v]) => [k, secretHint(v)]));
}

export function smtpTransport(values: { config: Record<string, string>; secrets: Record<string, string> }) {
  const security = values.config.security ?? "starttls";
  return nodemailer.createTransport({
    host: values.config.host,
    port: Number(values.config.port ?? 587),
    secure: security === "tls",
    requireTLS: security === "starttls",
    ignoreTLS: security === "none",
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    ...(values.config.username
      ? { auth: { user: values.config.username, pass: values.secrets.password ?? "" } }
      : {}),
  });
}
