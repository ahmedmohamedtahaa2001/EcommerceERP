import { createServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { fetchWithTimeout } from "../src/contexts/integration/integrations/fetch-timeout";

describe("Outbound timeout (audit: no timeouts)", () => {
  let url = "";
  const server = createServer((_req, res) => {
    setTimeout(() => res.end("late"), 2000);
  });
  beforeAll(async () => {
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const addr = server.address();
    url = `http://127.0.0.1:${typeof addr === "object" && addr ? addr.port : 0}/`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it("gives up on a hung remote after the timeout", async () => {
    await expect(fetchWithTimeout(url, {}, 100)).rejects.toThrow();
  });

  it("returns a normal response when the remote answers in time", async () => {
    const fast = createServer((_req, res) => res.end("ok"));
    await new Promise<void>((r) => fast.listen(0, "127.0.0.1", () => r()));
    const addr = fast.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const res = await fetchWithTimeout(`http://127.0.0.1:${port}/`, {}, 2000);
    expect(await res.text()).toBe("ok");
    await new Promise<void>((r) => fast.close(() => r()));
  });
});
