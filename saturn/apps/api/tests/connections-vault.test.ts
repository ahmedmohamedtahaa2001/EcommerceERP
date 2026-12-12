import { createHmac, randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import { digitsOnly, inboundWhatsAppTexts, verifyMetaSignature } from "../src/contexts/integration/connections/messaging";
import { PROVIDERS } from "../src/contexts/integration/connections/providers";
import { isPrivateAddress } from "../src/contexts/integration/connections/service";
import { secretHint, SecretVault, VaultError } from "../src/contexts/integration/connections/vault";

const key = () => randomBytes(32).toString("base64");

describe("secret vault", () => {
  it("round-trips secrets and never stores them in clear", () => {
    const vault = new SecretVault({ key: key() });
    const sealed = vault.encrypt({ access_token: "EAAG-super-secret-token" });
    expect(sealed).not.toContain("super-secret");
    expect(sealed.startsWith(`v1.${vault.keyId}.`)).toBe(true);
    expect(vault.decrypt(sealed)).toEqual({ access_token: "EAAG-super-secret-token" });
  });

  it("each encryption uses a fresh IV", () => {
    const vault = new SecretVault({ key: key() });
    expect(vault.encrypt({ a: "x" })).not.toBe(vault.encrypt({ a: "x" }));
  });

  it("detects tampering", () => {
    const vault = new SecretVault({ key: key() });
    const parts = vault.encrypt({ a: "value" }).split(".");
    parts[4] = Buffer.from("tampered").toString("base64url");
    expect(() => vault.decrypt(parts.join("."))).toThrow();
  });

  it("rotates: the previous key still decrypts, and old values are flagged", () => {
    const oldKey = key();
    const sealed = new SecretVault({ key: oldKey }).encrypt({ a: "kept" });
    const rotated = new SecretVault({ key: key(), previousKey: oldKey });
    expect(rotated.decrypt(sealed)).toEqual({ a: "kept" });
    expect(rotated.needsRotation(sealed)).toBe(true);
    expect(() => new SecretVault({ key: key() }).decrypt(sealed)).toThrow(VaultError);
  });

  it("refuses to save secrets without a key, and rejects a malformed key", () => {
    expect(() => new SecretVault({}).encrypt({ a: "b" })).toThrow(/OPERIX_SECRETS_KEY/);
    expect(() => new SecretVault({ key: "too-short" })).toThrow(/32 bytes/);
  });

  it("hints show only the last 4 characters", () => {
    expect(secretHint("sk-ant-1234567890abcd")).toBe("••••abcd");
    expect(secretHint("abc")).toBe("••••");
  });
});

describe("provider catalogue", () => {
  it("has unique ids and every provider has at least one field", () => {
    const ids = PROVIDERS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const p of PROVIDERS) expect(p.fields.length).toBeGreaterThan(0);
  });

  it("tests WhatsApp credentials with a read-only call", async () => {
    const wa = PROVIDERS.find((p) => p.id === "whatsapp_cloud")!;
    const calls: { url: string; auth: string | null }[] = [];
    const result = await wa.test!(
      { config: { phone_number_id: "123" }, secrets: { access_token: "tok" } },
      async (url, init) => {
        calls.push({ url, auth: new Headers(init?.headers).get("authorization") });
        return new Response(JSON.stringify({ verified_name: "Nile Goods", display_phone_number: "+20 10" }));
      },
    );
    expect(result).toEqual({ ok: true, detail: "Nile Goods · +20 10" });
    expect(calls[0]).toMatchObject({ auth: "Bearer tok" });
    expect(calls[0]!.url).toContain("/123?");
  });

  it("reports the provider's own error message on failure", async () => {
    const anthropic = PROVIDERS.find((p) => p.id === "anthropic")!;
    const result = await anthropic.test!({ config: {}, secrets: { api_key: "bad" } }, async () =>
      new Response(JSON.stringify({ error: { message: "invalid x-api-key" } }), { status: 401 }),
    );
    expect(result).toEqual({ ok: false, detail: "HTTP 401: invalid x-api-key" });
  });
});

describe("private addresses (SSRF guard)", () => {
  it.each([
    ["127.0.0.1", true], ["10.1.2.3", true], ["172.20.0.1", true], ["192.168.1.1", true],
    ["169.254.169.254", true], ["100.64.0.1", true], ["::1", true], ["fd00::1", true],
    ["::ffff:10.0.0.1", true], ["8.8.8.8", false], ["157.240.1.1", false],
  ])("%s → %s", (ip, expected) => {
    expect(isPrivateAddress(ip)).toBe(expected);
  });
});

describe("WhatsApp webhooks", () => {
  it("verifies Meta's signature over the raw body", () => {
    const raw = JSON.stringify({ entry: [] });
    const sig = `sha256=${createHmac("sha256", "app-secret").update(raw).digest("hex")}`;
    expect(verifyMetaSignature(raw, sig, "app-secret")).toBe(true);
    expect(verifyMetaSignature(raw, sig, "other-secret")).toBe(false);
    expect(verifyMetaSignature(`${raw} `, sig, "app-secret")).toBe(false);
    expect(verifyMetaSignature(raw, undefined, "app-secret")).toBe(false);
  });

  it("extracts text, button and interactive replies", () => {
    const body = {
      entry: [{ changes: [{ value: { messages: [
        { from: "201011112222", id: "m1", type: "text", text: { body: "تمام" } },
        { from: "201011112222", id: "m2", type: "button", button: { text: "تأكيد" } },
        { from: "201011112222", id: "m3", type: "interactive", interactive: { button_reply: { title: "إلغاء" } } },
        { from: "201011112222", id: "m4", type: "image", image: {} },
      ] } }] }],
    };
    expect(inboundWhatsAppTexts(body).map((m) => m.text)).toEqual(["تمام", "تأكيد", "إلغاء"]);
    expect(inboundWhatsAppTexts({ nonsense: true })).toEqual([]);
  });

  it("normalizes phone numbers to digits", () => {
    expect(digitsOnly("+20 101-111-2222")).toBe("201011112222");
  });
});

describe("secrets in provider errors", () => {
  it("are replaced by their hint", async () => {
    const { redactSecrets } = await import("../src/contexts/integration/connections/vault");
    expect(redactSecrets("Malformed access token EAAG-secret-1234", { access_token: "EAAG-secret-1234" }))
      .toBe("Malformed access token ••••1234");
  });
});

describe("single-column secrets (Shopify, Bosta)", () => {
  it("seal and open round-trip, legacy plain values still read, no key leaves values as they are", async () => {
    const { sealField, openField } = await import("../src/contexts/integration/connections/vault");
    const previous = process.env.OPERIX_SECRETS_KEY;
    try {
      delete process.env.OPERIX_SECRETS_KEY;
      expect(sealField("plain")).toBe("plain");
      process.env.OPERIX_SECRETS_KEY = randomBytes(32).toString("base64");
      const sealed = sealField("bosta-api-key-123");
      expect(sealed.startsWith("enc:v1.")).toBe(true);
      expect(sealed).not.toContain("bosta-api-key");
      expect(openField(sealed)).toBe("bosta-api-key-123");
      expect(sealField(sealed)).toBe(sealed); // never double-sealed
      expect(openField("legacy-plain")).toBe("legacy-plain");
      expect(sealField("")).toBe("");
      expect(sealField(null)).toBeNull();
    } finally {
      if (previous === undefined) delete process.env.OPERIX_SECRETS_KEY;
      else process.env.OPERIX_SECRETS_KEY = previous;
    }
  });
});
