import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { getSyncStatus, runSync, type SyncStep } from "../lib/api/sync";
import { problemMessage } from "../lib/api/problem-message";
import { useSession } from "../lib/auth/store";
import { formatNumber, formatRelative } from "../lib/format";
import { useT } from "../lib/i18n";
import { Button, useToast } from "../components/ui";
import { completedRun, durationParts, syncHeadline, type SyncTone } from "./sync-headline";

const DOT: Record<SyncTone, string | null> = {
  running: null,
  success: "bg-success",
  partial: "bg-warning",
  failed: "bg-alert",
  interrupted: "bg-ink-400",
  none: null,
};

function SyncIcon({ spinning }: { spinning: boolean }) {
  return (
    <svg
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={spinning ? "animate-spin" : ""}
    >
      <path d="M21 12a9 9 0 0 1-15.5 6.2L3 16" />
      <path d="M3 21v-5h5" />
      <path d="M3 12a9 9 0 0 1 15.5-6.2L21 8" />
      <path d="M21 3v5h-5" />
    </svg>
  );
}

function stepTone(status: SyncStep["status"]): string {
  if (status === "success") return "text-success";
  if (status === "failed") return "text-alert";
  return "text-ink-500";
}

/**
 * "Synced 4 min ago" status in the top bar, on every page (it used to be a
 * floating button that covered table actions). Shows whether a sync is
 * running and how the last one went; opens a panel with each step's result,
 * the next automatic sync, and "Sync now". Status stays live through the
 * event stream (see useLiveUpdates), with a slow poll as a safety net.
 */
export function SyncStatus() {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { session } = useSession();
  const permissions = session?.user.permissions ?? [];
  const canRead = permissions.includes("orders:read");
  const canRun = permissions.includes("orders:write");
  const [open, setOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);

  const status = useQuery({
    queryKey: ["sync-status"],
    queryFn: getSyncStatus,
    enabled: canRead,
    refetchInterval: (query) => (query.state.data?.inProgress ? 4_000 : 60_000),
  });
  const run = useMutation({
    mutationFn: runSync,
    onSuccess: async (r) => {
      toast.showToast("success", r.started ? t("sync.started") : t("sync.alreadyRunning"));
      await queryClient.invalidateQueries({ queryKey: ["sync-status"] });
    },
    onError: (error) => toast.showToast("error", problemMessage(error, t("sync.failed"))),
  });

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const onClick = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [open]);

  if (!canRead) return null;
  const data = status.data;
  const running = (data?.inProgress ?? false) || run.isPending;
  // Older servers (during a deploy) answer only `last`.
  const last = completedRun(data);
  const nothingConnected = data && !data.connections.shopify && !data.connections.bosta;
  const headline = syncHeadline(data && { ...data, lastCompletedRun: last }, {
    starting: run.isPending,
    receivedAt: status.dataUpdatedAt,
    now: Date.now(),
  });
  const parts = durationParts(headline.minutes ?? 0);
  const duration =
    parts.hours > 0
      ? t("sync.durationHours", { hours: formatNumber(parts.hours), minutes: formatNumber(parts.minutes) })
      : t("sync.durationMinutes", { minutes: formatNumber(parts.minutes) });
  const words = (key: string) =>
    t(key, { when: headline.when ? formatRelative(headline.when) : "", duration });
  // The step list is the last completed sync's. Say so when the headline is
  // about something else (a sync running now, or one cut off since).
  const stepsAreOlder = (headline.tone === "running" || headline.tone === "interrupted") && !!last?.finishedAt;
  const label = words(headline.key);
  const short = words(headline.chipKey);
  const dot = DOT[headline.tone];
  const interruption = data?.lastInterruption ?? null;

  return (
    <div ref={panelRef} className="relative print:hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`${t("sync.title")} — ${label}`}
        title={label}
        className="flex h-9 items-center gap-2 rounded-md px-2.5 text-body2 font-medium text-ink-700 transition-colors hover:bg-ink-100 hover:text-ink-900"
      >
        <span className="relative flex h-4 w-4 items-center justify-center text-ink-500 [&>svg]:h-4 [&>svg]:w-4">
          <SyncIcon spinning={running} />
        </span>
        <span className="hidden whitespace-nowrap xl:inline">{short}</span>
        {dot ? <span className={`h-2 w-2 shrink-0 rounded-full ${dot}`} aria-hidden="true" /> : null}
      </button>
      {open ? (
        <div
          role="dialog"
          aria-label={t("sync.title")}
          // Phones: a full-width sheet under the top bar (anchored to the
          // button it ran off the screen). Larger screens: under the button.
          className="fixed inset-x-2 top-14 z-50 max-h-[calc(100dvh-4.5rem)] origin-top animate-pop overflow-y-auto rounded-lg border border-ink-200 bg-surface p-4 shadow-lg sm:absolute sm:inset-x-auto sm:end-0 sm:top-full sm:mt-2 sm:w-80"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-body1 font-semibold text-ink-900">{t("sync.title")}</h2>
              <p className="text-caption text-ink-600">{label}</p>
            </div>
            {dot ? <span className={`mt-1.5 inline-block h-2.5 w-2.5 rounded-full ${dot}`} aria-hidden="true" /> : null}
          </div>
          {interruption && !running ? (
            <p className="mt-2 text-caption text-ink-600">{t("sync.interruptedNote")}</p>
          ) : null}

          {nothingConnected ? (
            <p className="mt-3 text-body2 text-ink-700">{t("sync.nothingConnected")}</p>
          ) : last ? (
            <>
            {stepsAreOlder ? (
              <p className="mt-3 text-caption font-medium text-ink-700">
                {t("sync.stepsFromLast", { when: formatRelative(last.finishedAt!) })}
              </p>
            ) : null}
            <ul className={`${stepsAreOlder ? "mt-1.5" : "mt-3"} divide-y divide-ink-200 border-y border-ink-200 text-body2`}>
              {last.steps.map((step) => (
                <li key={step.name} className="flex flex-col py-1.5">
                  <span className="flex items-center justify-between gap-2">
                    <span className="font-medium text-ink-800">{t(`sync.step.${step.name}`)}</span>
                    <span className={`text-caption font-semibold ${stepTone(step.status)}`}>
                      {t(`sync.stepStatus.${step.status}`)}
                    </span>
                  </span>
                  {step.status !== "skipped" ? (
                    // Step summaries come from the server in English: their
                    // own direction, so numbers and full stops stay in place
                    // inside the Arabic (RTL) panel.
                    <span dir="auto" className="text-caption text-ink-600">{step.error ?? step.summary}</span>
                  ) : null}
                </li>
              ))}
            </ul>
            </>
          ) : null}

          <p className="mt-3 text-caption text-ink-600">
            {t("sync.auto")}
            {data?.nextScheduledAt ? ` · ${t("sync.next", { when: formatRelative(data.nextScheduledAt) })}` : ""}
          </p>

          {canRun ? (
            <Button className="mt-3 w-full" loading={running} disabled={running || !!nothingConnected} onClick={() => run.mutate()}>
              {running ? t("sync.running") : t("sync.now")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
