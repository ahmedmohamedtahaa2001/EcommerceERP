import { useCallback, useEffect, useMemo, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useSession } from "../auth/store";
import { useT } from "../i18n";
import { problemCode, problemMessage } from "../api/problem-message";
import { claimWork, heartbeatWork, listWorkLocks, releaseWork, type WorkLock, type WorkLockType } from "../api/work-locks";
import { useToast } from "../../components/ui";

/** The server expires a lock after 120s without a heartbeat; beat well inside that. */
const HEARTBEAT_MS = 40_000;
/** Locks expire without an event, so the list is also re-read on this cadence. */
const LIST_REFRESH_MS = 30_000;
/** A release waits this long, so close-then-reopen (or React's dev double effect) doesn't drop the lock. */
const RELEASE_DELAY_MS = 400;

export interface WorkLocks {
  /** The live lock on an item, if anyone (you included) is working on it. */
  lockOf: (id: string) => WorkLock | undefined;
  /** Someone else is working on it: changes are blocked. */
  lockedByOther: (id: string) => WorkLock | undefined;
  isMine: (id: string) => boolean;
  /** Start working. Quiet: a conflict shows the holder through the list, not a toast. */
  claim: (id: string, options?: { quiet?: boolean }) => Promise<boolean>;
  release: (id: string) => void;
  takeOver: (id: string) => Promise<void>;
  /** Managers (users:write) may take an item from someone else. */
  canTakeOver: boolean;
}

/**
 * One kind of lockable item on a screen: who is on what, start / stop /
 * take over, and the heartbeat that keeps this person's locks alive while
 * the screen is open. Leaving the screen releases its locks; closing the
 * tab lets them expire on the server within two minutes.
 */
export function useWorkLocks(type: WorkLockType): WorkLocks {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const { session } = useSession();
  const me = session?.user.id ?? null;
  const canTakeOver = (session?.user.permissions ?? []).includes("users:write");
  /** Items this screen holds (and keeps alive). */
  const held = useRef(new Set<string>());
  const pendingRelease = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  // `t` is a new function each render; read it (and the toast) through refs so
  // claim / release stay stable and effects that use them don't re-run.
  const say = useRef({ t, showToast });
  say.current = { t, showToast };

  const list = useQuery({
    queryKey: ["work-locks", type],
    queryFn: () => listWorkLocks(type),
    refetchInterval: LIST_REFRESH_MS,
  });
  const byId = useMemo(() => new Map((list.data?.locks ?? []).map((l) => [l.id, l])), [list.data]);
  const refresh = useCallback(() => void qc.invalidateQueries({ queryKey: ["work-locks"] }), [qc]);

  // After a reload, locks already held by this person are picked up and kept alive.
  useEffect(() => {
    for (const lock of byId.values()) if (lock.userId === me) held.current.add(lock.id);
  }, [byId, me]);

  // Heartbeat; anything no longer held was taken over (or expired and taken).
  useEffect(() => {
    const timer = setInterval(() => {
      const ids = [...held.current];
      if (ids.length === 0) return;
      heartbeatWork(ids.map((id) => ({ type, id })))
        .then(({ held: still }) => {
          const kept = new Set(still.map((s) => s.id));
          const lost = ids.filter((id) => !kept.has(id) && held.current.has(id));
          if (lost.length === 0) return;
          for (const id of lost) held.current.delete(id);
          say.current.showToast("warning", say.current.t("lock.lostAnon"));
          refresh();
        })
        .catch(() => {
          // offline for a moment: the next beat retries
        });
    }, HEARTBEAT_MS);
    return () => clearInterval(timer);
  }, [type, refresh]);

  // Leaving the screen: stop working on everything it held.
  useEffect(() => {
    const heldNow = held.current;
    const pending = pendingRelease.current;
    return () => {
      for (const timer of pending.values()) clearTimeout(timer);
      for (const id of heldNow) void releaseWork(type, id).catch(() => undefined);
      heldNow.clear();
    };
  }, [type]);

  const cancelRelease = useCallback((id: string) => {
    const timer = pendingRelease.current.get(id);
    if (timer) {
      clearTimeout(timer);
      pendingRelease.current.delete(id);
    }
  }, []);

  const claim = useCallback(
    async (id: string, options: { quiet?: boolean } = {}) => {
      cancelRelease(id);
      try {
        await claimWork(type, id);
        held.current.add(id);
        refresh();
        return true;
      } catch (e) {
        refresh();
        if (!options.quiet || problemCode(e) !== "work-locked") {
          say.current.showToast("error", problemMessage(e, say.current.t("lock.error")));
        }
        return false;
      }
    },
    [type, refresh, cancelRelease],
  );

  const release = useCallback(
    (id: string) => {
      cancelRelease(id);
      pendingRelease.current.set(
        id,
        setTimeout(() => {
          pendingRelease.current.delete(id);
          held.current.delete(id);
          void releaseWork(type, id).catch(() => undefined).finally(refresh);
        }, RELEASE_DELAY_MS),
      );
    },
    [type, refresh, cancelRelease],
  );

  const takeOver = useCallback(
    async (id: string) => {
      const holder = byId.get(id);
      if (holder && !window.confirm(t("lock.takeOverConfirm", { name: holder.userName }))) return;
      try {
        await claimWork(type, id, true);
        held.current.add(id);
        showToast("success", t("lock.tookOver"));
      } catch (e) {
        showToast("error", problemMessage(e, t("lock.error")));
      } finally {
        refresh();
      }
    },
    [type, byId, refresh, showToast, t],
  );

  return {
    lockOf: (id) => byId.get(id),
    lockedByOther: (id) => {
      const lock = byId.get(id);
      return lock && lock.userId !== me ? lock : undefined;
    },
    isMine: (id) => byId.get(id)?.userId === me && me !== null,
    claim,
    release,
    takeOver,
    canTakeOver,
  };
}
