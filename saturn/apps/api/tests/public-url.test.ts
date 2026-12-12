import { describe, expect, it } from "vitest";

import { assertPublicUrl, isPrivateAddress, UnsafeUrlError } from "../src/infrastructure/net/public-url";

const publicDns = async () => ["93.184.216.34"];

describe("assertPublicUrl", () => {
  it("accepts an https URL that resolves to a public address", async () => {
    await expect(assertPublicUrl("https://hooks.example.com/x", { resolve: publicDns, production: true })).resolves.toBeInstanceOf(URL);
  });

  it("refuses plain http in production, allows it in development", async () => {
    await expect(assertPublicUrl("http://hooks.example.com/x", { resolve: publicDns, production: true })).rejects.toBeInstanceOf(UnsafeUrlError);
    await expect(assertPublicUrl("http://hooks.example.com/x", { resolve: publicDns, production: false })).resolves.toBeInstanceOf(URL);
  });

  it.each([
    "http://127.0.0.1/admin",
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.5/",
    "http://[::1]/",
    "http://localhost:3001/",
    "http://db.internal/",
  ])("refuses the internal address %s", async (url) => {
    await expect(assertPublicUrl(url, { resolve: publicDns, production: false })).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it("refuses a public-looking name that resolves to a private address", async () => {
    await expect(
      assertPublicUrl("https://evil.example.com/", { resolve: async () => ["192.168.1.10"], production: true }),
    ).rejects.toBeInstanceOf(UnsafeUrlError);
  });

  it("refuses other schemes and invalid URLs", async () => {
    await expect(assertPublicUrl("file:///etc/passwd")).rejects.toBeInstanceOf(UnsafeUrlError);
    await expect(assertPublicUrl("not a url")).rejects.toBeInstanceOf(UnsafeUrlError);
  });
});

describe("isPrivateAddress", () => {
  it("knows private, CGNAT and mapped IPv6 ranges", () => {
    expect(isPrivateAddress("172.20.1.1")).toBe(true);
    expect(isPrivateAddress("100.64.0.1")).toBe(true);
    expect(isPrivateAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isPrivateAddress("8.8.8.8")).toBe(false);
  });
});
