import { useCallback, useRef } from "react";
import { useQuery } from "@tanstack/react-query";

import { listMembers } from "../api/users";
import { useSession } from "../auth/store";
import { useT } from "../i18n";
import { useToast } from "../../components/ui";
import type { LiveEvent } from "./useLiveUpdates";

/** One notice per person and area at most this often. */
const QUIET_MS = 15_000;

/** API areas with a readable name; others read "the system". */
const AREAS = new Set([
  "orders", "products", "catalog", "inventory", "stock", "locations", "customers",
  "returns", "warehouse", "support", "tickets", "users", "settings", "integrations",
  "shipments", "purchase-orders", "receiving", "quotes", "leads", "finance",
]);

/**
 * Turns live events into short notices, so nobody is surprised when the
 * screen changes under them: a teammate's change ("Sara updated orders"), new
 * orders from the store, and finished syncs. The viewer's own changes are
 * confirmed by ActionToastNotifier instead, and repeats are grouped.
 * Returns a stable handler for useLiveUpdates.
 */
export function useActivityToasts(): (event: LiveEvent) => void {
  const t = useT();
  const toast = useToast();
  const { session } = useSession();
  const me = session?.user.id ?? null;
  const canSeeTeam = (session?.user.permissions ?? []).includes("users:read");
  const team = useQuery({ queryKey: ["team-members"], queryFn: listMembers, enabled: canSeeTeam, staleTime: 300_000 });

  const state = useRef({ t, toast, me, members: team.data?.members ?? [], last: new Map<string, number>() });
  state.current.t = t;
  state.current.toast = toast;
  state.current.me = me;
  state.current.members = team.data?.members ?? [];

  return useCallback((event: LiveEvent) => {
    const { t: tr, toast: notify, me: self, members, last } = state.current;
    const once = (key: string, show: () => void) => {
      const now = Date.now();
      if (now - (last.get(key) ?? 0) < QUIET_MS) return;
      last.set(key, now);
      show();
    };
    const area = (resource: string) => tr(AREAS.has(resource) ? `live.area.${resource}` : "live.area.other");

    if (event.type === "changed") {
      if (event.resources.includes("*")) return; // a sync; announced by its own event
      if (event.actorId === null) {
        if (event.resources.includes("orders")) once("store:orders", () => notify.showToast("info", tr("live.storeOrders"), { ambient: true }));
        else if (event.resources.includes("shipments")) once("store:shipments", () => notify.showToast("info", tr("live.courier"), { ambient: true }));
        return;
      }
      if (event.actorId === self) return;
      // Colleagues read and answer chats all day; the Inbox shows it.
      if (event.resources.every((r) => r === "conversations")) return;
      const member = members.find((m) => m.userId === event.actorId);
      const name = member?.fullName ?? member?.email ?? tr("live.teammate");
      const what = event.resources.map(area).filter((v, i, all) => all.indexOf(v) === i).join(tr("live.separator"));
      once(`${event.actorId}:${event.resources.join(",")}`, () =>
        notify.showToast("info", tr("live.updated", { name, what }), { ambient: true }),
      );
    } else if (event.type === "sync" && event.status !== "running") {
      if (event.status === "failed" || event.status === "partial") {
        once(`sync:${event.runId}`, () => notify.showToast("warning", tr("live.syncProblems"), { ambient: true }));
      } else if (event.trigger !== "change") {
        once(`sync:${event.runId}`, () => notify.showToast("info", tr("live.synced"), { ambient: true }));
      }
    }
  }, []);
}
