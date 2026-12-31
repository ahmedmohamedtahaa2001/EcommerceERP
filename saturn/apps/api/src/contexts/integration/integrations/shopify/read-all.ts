/**
 * Lists inside a Shopify answer, read to their end or not at all.
 *
 * Shopify gives a list in pages. A list cut at its first page looks exactly
 * like a short list: an order would lose its last items, an order edit would
 * add an item that is already there. So a list that may be incomplete is an
 * error here, never an answer (the same rule as `product-variants.ts`).
 */

/** Shopify's largest page. */
export const FULL_PAGE = 250;

export interface PageInfo {
  hasNextPage: boolean;
  endCursor: string | null;
}

export interface Connection<T> {
  pageInfo: PageInfo;
  nodes: T[];
}

/** A list could not be read to its end; nothing may be decided from it. */
export class IncompleteReadError extends Error {
  readonly code = "shopify-incomplete";
}

/** The cursor of the next page. Throws when Shopify gives none, or one already used (reading on would go in circles). */
export function nextCursor(pageInfo: PageInfo, used: Set<string>, what: string): string {
  const cursor = pageInfo.endCursor;
  if (!cursor || used.has(cursor)) {
    throw new IncompleteReadError(`Shopify's list of ${what} could not be read completely (Shopify gave no way to read the next page).`);
  }
  used.add(cursor);
  return cursor;
}

function checked<T extends { id: string }>(page: Connection<T> | null | undefined, what: string): Connection<T> {
  if (!page || !Array.isArray(page.nodes) || typeof page.pageInfo?.hasNextPage !== "boolean" || page.nodes.some((n) => !n?.id)) {
    throw new IncompleteReadError(`Shopify's list of ${what} could not be read completely (part of the answer was missing).`);
  }
  return page;
}

/**
 * Follows the pages from `first` to the last and returns every entry once, or
 * throws. `fetchPage` returns null when Shopify no longer gives the record;
 * its own errors (network, HTTP, GraphQL) pass through.
 */
export async function readAllPages<T extends { id: string }>(
  what: string,
  first: Connection<T> | null | undefined,
  fetchPage: (cursor: string) => Promise<Connection<T> | null | undefined>,
): Promise<T[]> {
  let page = checked(first, what);
  const all = [...page.nodes];
  const used = new Set<string>();
  while (page.pageInfo.hasNextPage) {
    page = checked(await fetchPage(nextCursor(page.pageInfo, used, what)), what);
    all.push(...page.nodes);
  }
  if (new Set(all.map((n) => n.id)).size !== all.length) {
    throw new IncompleteReadError(`Shopify's list of ${what} could not be read completely (an entry was listed twice).`);
  }
  return all;
}
