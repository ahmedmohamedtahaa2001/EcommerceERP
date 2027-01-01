import { describe, expect, it } from "vitest";

import { Drafts } from "./drafts";

const fresh = () => { let n = 0; return new Drafts(() => `id${++n}`); };

describe("what somebody is writing", () => {
  it("is cleared when it was sent, wherever the person is by then, and only that", async () => {
    const d = fresh();
    d.write("a", "reply", "hello");
    d.write("a", "note", "for us");
    let arrived: (v: string) => void = () => undefined;
    const sending = d.send("a", "reply", () => new Promise<string>((r) => { arrived = r; }));
    expect(d.get("a").sending).toBe(true);
    // Pressed again, or from the note's side, while it is on its way: nothing more goes out.
    expect(await d.send("a", "reply", async () => "twice")).toBeNull();
    expect(d.get("b").sending).toBe(false);
    arrived("ok");
    expect(await sending).toBe("ok");
    expect(d.get("a")).toMatchObject({ reply: "", note: "for us", sending: false });
  });
  it("keeps the words and their id when the answer got lost; other words are another message", async () => {
    const d = fresh();
    const ids: string[] = [];
    const lost = (_: unknown, id: string) => { ids.push(id); return Promise.reject(new Error("lost")); };
    d.write("a", "reply", "hello");
    await expect(d.send("a", "reply", lost)).rejects.toThrow("lost");
    expect(d.get("a")).toMatchObject({ reply: "hello", sending: false });
    await expect(d.send("a", "reply", lost)).rejects.toThrow("lost");
    d.write("a", "reply", "hello!");
    await d.send("a", "reply", async (_, id) => { ids.push(id); });
    d.write("a", "reply", "hello!");
    await d.send("a", "reply", async (_, id) => { ids.push(id); });
    expect(ids).toEqual(["id1", "id1", "id2", "id3"]);
  });
});
