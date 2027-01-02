import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { apiUrl, currentToken } from "../api/client";

/** Server event shapes (see apps/api/src/realtime/event-bus.ts). */
export type LiveEvent =
  | { type: "hello"; at: string }
  | { type: "changed"; resources: string[]; actorId: string | null; at: string }
  | { type: "sync"; runId: string; status: string; trigger: string; at: string };

/** Refresh visible data at most this often, however many events arrive. */
const REFRESH_EVERY_MS = 1_500;
const MAX_BACKOFF_MS = 30_000;

/**
 * Queries a teammate's change never affects: the signed-in session and
 * rarely-edited reference data. Refetching them on every event only costs
 * requests (and refetching the session could sign the user out on a blip).
 */
const NOT_LIVE = new Set([
  "session",
  "company",
  "governorates",
  "api-keys",
  "connections",
  // The code that links a phone: only the open dialog asks for it.
  "whatsapp-qr",
  // Read live from Bosta's API: refreshed by hand, never on every change.
  "bosta-deliveries",
]);

export function isLiveQuery(queryKey: readonly unknown[]): boolean {
  return !NOT_LIVE.has(String(queryKey[0]));
}

/**
 * Screen families that depend only on a few areas of the API (the first path
 * segment after /v1/, which is what the server names in a "changed" event).
 * Everything not listed here refetches on any change, as before, so a
 * missing entry can only cost a request, never show stale data.
 */
const ISOLATED: ReadonlyArray<{ keys: (key: string) => boolean; areas: ReadonlySet<string> }> = [
  {
    // Factory screens: their own module plus the stock and catalog they use.
    keys: (k) => k.startsWith("mfg-"),
    areas: new Set(["manufacturing", "inventory", "locations", "products", "variants", "receipts", "warehouse", "bins"]),
  },
  {
    keys: (k) => k === "users" || k === "team-members",
    areas: new Set(["users", "auth", "platform", "settings"]),
  },
  {
    // A flow open in the editor is not refreshed under the person's hands.
    keys: (k) => ["flows", "flow", "flow-offers", "tag-rules"].includes(k),
    areas: new Set(["flows", "flow-runs", "upsell-offers", "tag-rules", "products", "variants"]),
  },
  {
    // The history asks again by itself every half minute; not at each change of any order.
    keys: (k) => k === "flow-runs" || k === "flow-run",
    areas: new Set(["flows", "flow-runs"]),
  },
  {
    keys: (k) => ["automations", "recipes", "recipe-runs", "macros", "approvals"].includes(k),
    areas: new Set(["automations", "starter-automations", "recipes", "macros", "approvals", "playbooks"]),
  },
  {
    keys: (k) => ["suppliers", "purchase-orders", "purchase-order", "pending-receipts", "reorder-suggestions", "reorder-suggestions-po"].includes(k),
    areas: new Set(["suppliers", "purchase-orders", "receipts", "reorder", "inventory", "products", "variants", "locations"]),
  },
  {
    keys: (k) => k === "tickets" || k === "ticket",
    areas: new Set(["tickets", "support", "inbox", "conversations", "customers", "orders", "macros"]),
  },
  {
    keys: (k) => k === "conversations",
    areas: new Set(["conversations", "tickets", "support", "inbox", "customers", "orders"]),
  },
  {
    keys: (k) => k === "whatsapp",
    areas: new Set(["whatsapp", "connections"]),
  },
  {
    keys: (k) => k === "leads" || k === "lead-scorecards",
    areas: new Set(["leads", "customers", "orders"]),
  },
];

/** Areas that matter only to the families naming them: customers write all day, and no other screen shows it. */
const NARROW = new Set(["conversations"]);

/**
 * Whether a change to `areas` can affect the query `queryKey`. Pure.
 * "*" (a whole sync) and unknown areas affect every live query.
 */
export function isAffected(queryKey: readonly unknown[], areas: ReadonlySet<string>): boolean {
  if (!isLiveQuery(queryKey)) return false;
  if (areas.size === 0 || areas.has("*")) return true;
  const key = String(queryKey[0]);
  const family = ISOLATED.find((f) => f.keys(key));
  if (!family) return [...areas].some((a) => !NARROW.has(a));
  for (const area of areas) if (family.areas.has(area)) return true;
  return false;
}

/** Splits a server-sent-events buffer into complete events plus the rest. */
export function parseSse(buffer: string): { events: LiveEvent[]; rest: string } {
  const events: LiveEvent[] = [];
  const frames = buffer.split("\n\n");
  const rest = frames.pop() ?? "";
  for (const frame of frames) {
    const data = frame
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data) continue;
    try {
      events.push(JSON.parse(data) as LiveEvent);
    } catch {
      // ignore a malformed frame
    }
  }
  return { events, rest };
}

/**
 * Keeps this console in step with everyone else's changes and with syncs.
 * Opens one streaming connection (bearer token in the header, never in the
 * URL), and on every "changed" event refetches the queries currently on
 * screen — throttled, so a burst of 500 changes is one refetch. Reconnects
 * with backoff; after a reconnect it refreshes once to catch anything missed.
 */
export function useLiveUpdates(
  onEvent?: (event: LiveEvent) => void,
  /** False for a session with no business (platform administrator): nothing to stream. */
  enabled = true,
): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let controller: AbortController | null = null;
    let backoff = 1_000;
    let connectedBefore = false;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    let lastRefresh = 0;

    // Areas changed since the last refresh (empty set = refresh everything).
    let pendingAreas = new Set<string>();
    const refreshVisible = (areas: readonly string[] | null) => {
      if (areas === null || areas.length === 0) pendingAreas.add("*");
      else areas.forEach((a) => pendingAreas.add(a));
      if (refreshTimer) return;
      const wait = Math.max(0, REFRESH_EVERY_MS - (Date.now() - lastRefresh));
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        lastRefresh = Date.now();
        const changed = pendingAreas;
        pendingAreas = new Set<string>();
        // Marks affected live data stale; only queries on screen refetch now.
        void queryClient.invalidateQueries({
          predicate: (query) => isAffected(query.queryKey, changed),
        });
      }, wait);
    };

    const handle = (event: LiveEvent) => {
      onEvent?.(event);
      if (event.type === "hello") {
        if (connectedBefore) refreshVisible(null);
        connectedBefore = true;
        backoff = 1_000;
      } else if (event.type === "sync") {
        void queryClient.invalidateQueries({ queryKey: ["sync-status"] });
        void queryClient.invalidateQueries({ queryKey: ["sync-runs"] });
        void queryClient.invalidateQueries({ queryKey: ["integration-health"] });
      } else if (event.type === "changed") {
        refreshVisible(Array.isArray(event.resources) ? event.resources : null);
      }
    };

    const connect = async () => {
      while (!stopped) {
        const token = currentToken();
        if (!token) return;
        controller = new AbortController();
        try {
          const response = await fetch(apiUrl("/v1/events/stream"), {
            headers: { authorization: `Bearer ${token}`, accept: "text/event-stream" },
            signal: controller.signal,
            cache: "no-store",
          });
          if (response.status === 401 || response.status === 403) return;
          if (!response.ok || !response.body) throw new Error(String(response.status));
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const parsed = parseSse(buffer);
            buffer = parsed.rest;
            parsed.events.forEach(handle);
          }
        } catch {
          if (stopped) return;
        }
        if (stopped) return;
        await new Promise((resolve) => setTimeout(resolve, backoff));
        backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
      }
    };

    void connect();
    return () => {
      stopped = true;
      controller?.abort();
      if (refreshTimer) clearTimeout(refreshTimer);
    };
  }, [queryClient, onEvent, enabled]);
}
