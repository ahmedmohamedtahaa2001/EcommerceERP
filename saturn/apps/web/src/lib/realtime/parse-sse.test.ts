import { describe, expect, it } from "vitest";

import { parseSse } from "./useLiveUpdates";

describe("parseSse", () => {
  it("returns complete events and keeps a partial frame for the next chunk", () => {
    const first = parseSse(
      'event: hello\ndata: {"type":"hello","at":"t"}\n\n: ping\n\nevent: changed\ndata: {"type":"chan',
    );
    expect(first.events).toEqual([{ type: "hello", at: "t" }]);
    const second = parseSse(first.rest + 'ged","resources":["orders"],"actorId":null,"at":"t"}\n\n');
    expect(second.events).toEqual([{ type: "changed", resources: ["orders"], actorId: null, at: "t" }]);
    expect(second.rest).toBe("");
  });

  it("ignores comments and malformed data", () => {
    expect(parseSse(": ping\n\ndata: {oops\n\n").events).toEqual([]);
  });
});
