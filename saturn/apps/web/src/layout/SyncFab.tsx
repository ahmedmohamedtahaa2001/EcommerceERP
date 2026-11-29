import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { getSyncStatus, runSync, type SyncStep } from "../lib/api/sync";
import { problemMessage } from "../lib/api/problem-message";
import { useSession } from "../lib/auth/store";
import { formatRelative } from "../lib/format";
import { useT } from "../lib/i18n";
import { Button, useToast } from "../components/ui";

const DOT: Record<string, string> = {
  success: "bg-success",
  partial: "bg-warning",
  failed: "bg-alert",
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
 * Floating "sync everything" button, on every page. Shows whether a sync is
 * running and how the last one went; opens a panel with each step's result,
 * the next automatic sync, and "Sync now". Status stays live through the
 * event stream (see useLiveUpdates), with a slow poll as a safety net.
 */
export function SyncFab() {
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
  const last = data?.last ?? null;
  const nothingConnected = data && !data.connections.shopify && !data.connections.bosta;
  const label = running
    ? t("sync.running")
    : last?.finishedAt
      ? t("sync.lastSynced", { when: formatRelative(last.finishedAt) })
      : t("sync.never");

  return (
    <div ref={panelRef} className="fixed bottom-6 end-6 z-40 flex flex-col items-end gap-3 print:hidden">
      {open ? (
        <div
          role="dialog"
          aria-label={t("sync.title")}
          className="w-80 max-w-[calc(100vw-3rem)] rounded-xl border border-ink-200 bg-surface p-4 shadow-lg"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-subtitle2 font-bold text-ink-900">{t("sync.title")}</h2>
              <p className="text-caption text-ink-600">{label}</p>
            </div>
            {last && !running ? (
              <span className={`mt-1 inline-block h-2.5 w-2.5 rounded-full ${DOT[last.status] ?? "bg-ink-400"}`} aria-hidden="true" />
            ) : null}
          </div>

          {nothingConnected ? (
            <p className="mt-3 text-body2 text-ink-700">{t("sync.nothingConnected")}</p>
          ) : last ? (
            <ul className="mt-3 space-y-1.5 text-body2">
              {last.steps.map((step) => (
                <li key={step.name} className="flex flex-col">
                  <span className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-ink-800">{t(`sync.step.${step.name}`)}</span>
                    <span className={`text-caption font-semibold ${stepTone(step.status)}`}>
                      {t(`sync.stepStatus.${step.status}`)}
                    </span>
                  </span>
                  {step.status !== "skipped" ? (
                    <span className="text-caption text-ink-600">{step.error ?? step.summary}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}

          <p className="mt-3 text-caption text-ink-500">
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

      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={`${t("sync.title")} — ${label}`}
        title={label}
        className="relative flex h-14 w-14 cursor-pointer items-center justify-center rounded-full bg-primary text-white shadow-lg transition-all duration-200 hover:bg-primary-dark hover:shadow-xl focus-visible:outline-offset-4"
      >
        <SyncIcon spinning={running} />
        {last && !running ? (
          <span
            className={`absolute end-1 top-1 h-3 w-3 rounded-full border-2 border-white ${DOT[last.status] ?? "bg-ink-400"}`}
            aria-hidden="true"
          />
        ) : null}
      </button>
    </div>
  );
}
