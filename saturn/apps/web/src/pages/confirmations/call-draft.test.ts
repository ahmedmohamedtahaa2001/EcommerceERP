import { describe, expect, it } from "vitest";
import { EMPTY_DRAFT, readDraft, sentAs, writeDraft, type CallDraft } from "./call-draft";

const store = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
};
const draft: CallDraft = { result: "call_back", note: "After prayer", reason: "", when: "2027-01-02T19:00", sent: { key: "k", id: "i", at: 5 } };

describe("call draft", () => {
  it("comes back after a refresh, with the id it was sent under", () => {
    const s = store();
    writeDraft(s, "u", "t", 0, draft);
    expect(readDraft(s, "u", "t", 0)).toEqual(draft);
  });
  it("belongs to one person and one customer", () => {
    const s = store();
    writeDraft(s, "u", "t", 0, draft);
    expect(readDraft(s, "other", "t", 0)).toEqual(EMPTY_DRAFT);
    expect(readDraft(s, "u", "t2", 0)).toEqual(EMPTY_DRAFT);
  });
  it("is not used for the next call once that one was saved, although its answer got lost", () => {
    const s = store();
    writeDraft(s, "u", "t", 0, draft);
    expect(readDraft(s, "u", "t", 1)).toEqual(EMPTY_DRAFT);
  });
  it("keeps the id for the same answer within minutes, and never for a later or another one", () => {
    const first = sentAs(null, "a", 1000, () => "1");
    expect(sentAs(first, "a", 61_000, () => "2")).toBe(first);
    expect(sentAs(first, "b", 61_000, () => "2").id).toBe("2");
    expect(sentAs(first, "a", 1000 + 10 * 60_000, () => "2").id).toBe("2");
  });
  it("is forgotten once saved, and nothing empty is kept", () => {
    const s = store();
    writeDraft(s, "u", "t", 0, draft);
    writeDraft(s, "u", "t", 0, null);
    writeDraft(s, "u", "t", 0, EMPTY_DRAFT);
    expect(s.m.size).toBe(0);
  });
  it("ignores broken text and unknown results, and survives a blocked store", () => {
    const s = store();
    s.setItem("saturn.call-draft:u:t", "{");
    expect(readDraft(s, "u", "t", 0)).toEqual(EMPTY_DRAFT);
    s.setItem("saturn.call-draft:u:t", '{"result":"x","note":5}');
    expect(readDraft(s, "u", "t", 0)).toEqual(EMPTY_DRAFT);
    const blocked = { ...s, setItem: () => { throw new Error("full"); } };
    expect(() => writeDraft(blocked, "u", "t", 0, draft)).not.toThrow();
  });
});
