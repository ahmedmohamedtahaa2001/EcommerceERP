import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * Encrypts provider secrets before they reach the database (AES-256-GCM).
 *
 * Keys come from the server environment, never from the database:
 *   OPERIX_SECRETS_KEY           — 32 bytes, base64 (current key; encrypts)
 *   OPERIX_SECRETS_KEY_PREVIOUS  — optional; still decrypts during a rotation
 * Generate one with:  openssl rand -base64 32
 *
 * Format: `v1.<keyId>.<iv>.<tag>.<ciphertext>` (base64url parts). The key id
 * (first 8 hex chars of the key's SHA-256) says which key sealed a value, so
 * a rotation can re-encrypt old rows and a wrong key fails clearly.
 */
export class VaultError extends Error {
  readonly statusCode: number;
  readonly code = "vault-unavailable";
  constructor(message: string, statusCode = 503) {
    super(message);
    this.name = "VaultError";
    this.statusCode = statusCode;
  }
}

interface Key {
  id: string;
  bytes: Buffer;
}

function parseKey(raw: string | undefined, name: string): Key | null {
  if (!raw || raw.trim() === "") return null;
  const bytes = Buffer.from(raw.trim(), "base64");
  if (bytes.length !== 32) {
    throw new VaultError(`${name} must be 32 bytes encoded as base64 (openssl rand -base64 32).`);
  }
  return { id: createHash("sha256").update(bytes).digest("hex").slice(0, 8), bytes };
}

const b64 = (b: Buffer) => b.toString("base64url");

export class SecretVault {
  private readonly current: Key | null;
  private readonly keys: Map<string, Key>;

  constructor(options: { key?: string | undefined; previousKey?: string | undefined }) {
    this.current = parseKey(options.key, "OPERIX_SECRETS_KEY");
    const previous = parseKey(options.previousKey, "OPERIX_SECRETS_KEY_PREVIOUS");
    this.keys = new Map();
    for (const k of [this.current, previous]) if (k) this.keys.set(k.id, k);
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env): SecretVault {
    return new SecretVault({ key: env.OPERIX_SECRETS_KEY, previousKey: env.OPERIX_SECRETS_KEY_PREVIOUS });
  }

  get configured(): boolean {
    return this.current !== null;
  }

  get keyId(): string | null {
    return this.current?.id ?? null;
  }

  encrypt(secrets: Record<string, string>): string {
    if (!this.current) {
      throw new VaultError(
        "Secrets can't be saved: the server has no OPERIX_SECRETS_KEY. Ask whoever runs the server to set it.",
      );
    }
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.current.bytes, iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(secrets), "utf8"), cipher.final()]);
    return ["v1", this.current.id, b64(iv), b64(cipher.getAuthTag()), b64(data)].join(".");
  }

  decrypt(sealed: string | null | undefined): Record<string, string> {
    if (!sealed) return {};
    const [version, keyId, iv, tag, data] = sealed.split(".");
    if (version !== "v1" || !keyId || !iv || !tag || data === undefined) {
      throw new VaultError("A stored secret is in an unknown format.", 500);
    }
    const key = this.keys.get(keyId);
    if (!key) {
      throw new VaultError(
        `A stored secret was sealed with key ${keyId}, which this server doesn't have. ` +
          "Set OPERIX_SECRETS_KEY_PREVIOUS to the old key, or enter the secret again.",
      );
    }
    const decipher = createDecipheriv("aes-256-gcm", key.bytes, Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    const text = Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
    return JSON.parse(text) as Record<string, string>;
  }

  /** True when a value was sealed with an older key and should be re-encrypted. */
  needsRotation(sealed: string | null | undefined): boolean {
    return !!sealed && !!this.current && sealed.split(".")[1] !== this.current.id;
  }
}

/**
 * Removes every secret value from a message before it is stored or shown
 * (providers often echo the rejected token back in their error text).
 */
export function redactSecrets(text: string, secrets: Record<string, string>): string {
  let out = text;
  for (const value of Object.values(secrets)) {
    if (value && value.length >= 4) out = out.split(value).join(secretHint(value));
  }
  return out;
}

/** "sk-live-abcd1234" → "••••1234"; short values are fully masked. */
export function secretHint(value: string): string {
  return value.length <= 6 ? "••••" : `••••${value.slice(-4)}`;
}

// -----------------------------------------------------------------------------
// Single-column secrets (Shopify, Bosta): `enc:` + a sealed value. Reads accept
// values written before encryption existed (no prefix), so nothing breaks
// while `encryptLegacyColumns` upgrades them. Without a key (local dev) values
// stay as they are.
// -----------------------------------------------------------------------------
const FIELD_PREFIX = "enc:";
let cached: { raw: string; previous: string; vault: SecretVault } | null = null;

function envVault(): SecretVault {
  const raw = process.env.OPERIX_SECRETS_KEY ?? "";
  const previous = process.env.OPERIX_SECRETS_KEY_PREVIOUS ?? "";
  if (!cached || cached.raw !== raw || cached.previous !== previous) {
    cached = { raw, previous, vault: SecretVault.fromEnv() };
  }
  return cached.vault;
}

export function sealField(value: string): string;
export function sealField(value: string | null): string | null;
export function sealField(value: string | null): string | null {
  if (value === null || value === "" || value.startsWith(FIELD_PREFIX)) return value;
  const vault = envVault();
  if (!vault.configured) {
    // In production a credential is never stored in plain text.
    if (process.env.NODE_ENV === "production") {
      throw new VaultError("OPERIX_SECRETS_KEY is not set; credentials cannot be saved securely.");
    }
    return value;
  }
  return FIELD_PREFIX + vault.encrypt({ v: value });
}

export function openField(value: string): string;
export function openField(value: string | null): string | null;
export function openField(value: string | null): string | null {
  if (value === null || !value.startsWith(FIELD_PREFIX)) return value;
  return envVault().decrypt(value.slice(FIELD_PREFIX.length)).v ?? "";
}

export const isSealedField = (value: string | null) => value !== null && value.startsWith(FIELD_PREFIX);
