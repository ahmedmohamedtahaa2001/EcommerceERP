/**
 * How much of a store's order history SATURN can say it has.
 *
 * Shopify gives an app only the orders of the last 60 days, silently, unless
 * it also has `read_all_orders` next to `read_orders` or `write_orders`:
 * "rather than the default window of orders created within the last 60 days".
 * https://shopify.dev/docs/api/usage/access-scopes
 * So "Shopify has no older page" means "every order" only with that scope.
 */

/** Which orders Shopify lets the app read, as its token's scopes say. */
export type OrderAccess = "all" | "last_60_days" | "unknown";

export type CoverageVerdict = "complete" | "limited_60_days" | "in_progress" | "unknown";

/** What is known about the walk back through old orders (columns of `shopify_connections`). */
export interface HistoryFacts {
  /** The walk reached the last order Shopify gives. */
  done: boolean;
  /** When it did (null: not yet, or before SATURN kept this). */
  finishedAt: string | null;
  /** What Shopify let SATURN read at that moment. */
  access: OrderAccess | null;
  /** The oldest order date actually read. */
  oldestReadAt: string | null;
}

export interface HistoryCoverage extends Omit<HistoryFacts, "done"> {
  verdict: CoverageVerdict;
}

/** The access a token's scopes give (comma or space separated; null: not known). Pure. */
export function orderAccess(scopes: string | null | undefined): OrderAccess {
  const have = new Set((scopes ?? "").split(/[\s,]+/).filter(Boolean));
  // `read_all_orders` widens an order scope; it gives nothing on its own.
  if (!have.has("read_orders") && !have.has("write_orders")) return "unknown";
  return have.has("read_all_orders") ? "all" : "last_60_days";
}

/** What may be said about the history. Never "complete" without proof of full access. Pure. */
export function coverageVerdict(facts: Pick<HistoryFacts, "done" | "access">): CoverageVerdict {
  if (!facts.done) return "in_progress";
  if (facts.access === "all") return "complete";
  return facts.access === "last_60_days" ? "limited_60_days" : "unknown";
}

/** Full access arrived after a walk that did not have it (or did not know): walk again. Pure. */
export function mustWalkAgain(facts: Pick<HistoryFacts, "done" | "access">, now: OrderAccess): boolean {
  return facts.done && facts.access !== "all" && now === "all";
}

/** The history part of the sync's summary. Pure. */
export function coverageNote(c: HistoryCoverage, readBackTo: string | null): string {
  const oldest = c.oldestReadAt ? `, oldest order read ${c.oldestReadAt.slice(0, 10)}` : "";
  switch (c.verdict) {
    case "complete":
      return `all history in${oldest}`;
    case "limited_60_days":
      return `only the last 60 days are in: Shopify has not given this app read_all_orders${oldest}`;
    case "unknown":
      return `history read as far as Shopify gave it; whether older orders exist is not known${oldest}`;
    case "in_progress":
      return readBackTo ? `history back to ${readBackTo.slice(0, 10)}, more next sync` : "history pending";
  }
}
