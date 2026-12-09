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
const NOT_LIVE = new Set(["session", "company", "governorates", "api-keys", "connections"]);

export function isLiveQuery(queryKey: readonly unknown[]): boolean {
  return !NOT_LIVE.has(String(queryKey[0]));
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

    const refreshVisible = () => {
      if (refreshTimer) return;
      const wait = Math.max(0, REFRESH_EVERY_MS - (Date.now() - lastRefresh));
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        lastRefresh = Date.now();
        // Marks live data stale; only queries on screen refetch now.
        void queryClient.invalidateQueries({
          predicate: (query) => isLiveQuery(query.queryKey),
        });
      }, wait);
    };

    const handle = (event: LiveEvent) => {
      onEvent?.(event);
      if (event.type === "hello") {
        if (connectedBefore) refreshVisible();
        connectedBefore = true;
        backoff = 1_000;
      } else if (event.type === "sync") {
        void queryClient.invalidateQueries({ queryKey: ["sync-status"] });
        void queryClient.invalidateQueries({ queryKey: ["sync-runs"] });
      } else if (event.type === "changed") {
        refreshVisible();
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
