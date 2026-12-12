import { hash as bcryptHash } from "@node-rs/bcrypt";
import { describe, expect, it } from "vitest";

import { argon2Hasher } from "../src/contexts/platform/auth/passwords";

// Users moved off Supabase Auth keep its bcrypt hash ($2a$/$2b$) in
// users.password_hash; they must still sign in with SATURN_AUTH=local.
describe("password verification for hashes exported from Supabase Auth", () => {
  it("accepts the right password for a bcrypt hash and rejects a wrong one", async () => {
    const digest = await bcryptHash("supabase-password-1", 10);
    expect(digest).toMatch(/^\$2[aby]\$/);
    expect(await argon2Hasher.verify(digest, "supabase-password-1")).toBe(true);
    expect(await argon2Hasher.verify(digest, "wrong-password")).toBe(false);
  });

  it("accepts Supabase's $2a$ prefix", async () => {
    const digest = (await bcryptHash("pw-2a-variant", 10)).replace(/^\$2b\$/, "$2a$");
    expect(await argon2Hasher.verify(digest, "pw-2a-variant")).toBe(true);
  });

  it("a malformed bcrypt digest is a failed check, not a crash", async () => {
    expect(await argon2Hasher.verify("$2b$10$broken", "x")).toBe(false);
  });

  it("new hashes are still argon2id", async () => {
    expect(await argon2Hasher.hash("new-password-12")).toMatch(/^\$argon2id\$/);
  });
});
