import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Input, Select, useToast } from "../../components/ui";
import { problemMessage } from "../../lib/api/problem-message";
import { listLines, listWorkers, setJobLine, type Worker } from "../../lib/api/manufacturing";
import { formatNumber } from "../../lib/format";
import { useT } from "../../lib/i18n";

/** Which picked workers have no recorded skill for the step's operation (a warning only). */
function missingSkill(picked: Worker[], operationId: string | null | undefined): Worker[] {
  if (!operationId) return [];
  return picked.filter((w) => !w.skills.some((s) => s.operationId === operationId));
}

/**
 * Who did the work. Type or scan a badge code and press Enter, or search by
 * name; workers on the step's line are offered first. A team shares the
 * run's good pieces. Optional: an empty list records no one.
 */
export function WorkerPicker({
  value,
  onChange,
  lineId,
  operationId,
}: {
  value: string[];
  onChange: (ids: string[]) => void;
  lineId?: string | null | undefined;
  operationId?: string | null | undefined;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const workers = useQuery({ queryKey: ["mfg-workers"], queryFn: listWorkers, staleTime: 60_000 });
  const active = useMemo(() => (workers.data?.items ?? []).filter((w) => w.active), [workers.data]);
  const byId = useMemo(() => new Map(active.map((w) => [w.id, w])), [active]);
  const picked = value.map((id) => byId.get(id)).filter((w): w is Worker => Boolean(w));
  const q = query.trim().toLowerCase();
  const suggestions = active
    .filter((w) => !value.includes(w.id))
    .filter((w) => (q ? w.code.toLowerCase().includes(q) || w.name.toLowerCase().includes(q) : w.lineId != null && w.lineId === lineId))
    .sort((a, b) => Number(b.lineId === lineId) - Number(a.lineId === lineId) || a.code.localeCompare(b.code))
    .slice(0, 8);
  const add = (w: Worker) => {
    onChange([...value, w.id]);
    setQuery("");
  };
  const onEnter = () => {
    const exact = active.find((w) => w.code.toLowerCase() === q);
    const only = suggestions.length === 1 ? suggestions[0] : undefined;
    const hit = exact ?? only;
    if (hit && !value.includes(hit.id)) add(hit);
  };
  const gaps = missingSkill(picked, operationId);

  if (workers.isSuccess && active.length === 0) return null;
  return (
    <div className="space-y-2">
      <Input
        label={t("mfg.people.whoDidIt")}
        hint={t("mfg.people.whoHint")}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onEnter();
          }
        }}
      />
      {picked.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {picked.map((w) => (
            <button
              key={w.id}
              type="button"
              onClick={() => onChange(value.filter((id) => id !== w.id))}
              className="inline-flex items-center gap-1 rounded-full border border-primary-light bg-primary-lightest px-3 py-1 text-body-sm text-primary-dark"
              aria-label={t("mfg.people.remove", { name: w.name })}
            >
              <bdi>{w.name}</bdi> <span className="font-mono text-caption" dir="ltr">{w.code}</span> <span aria-hidden>×</span>
            </button>
          ))}
        </div>
      ) : null}
      {suggestions.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {suggestions.map((w) => (
            <button
              key={w.id}
              type="button"
              onClick={() => add(w)}
              className="inline-flex items-center gap-1 rounded-full border border-ink-200 bg-surface px-3 py-1 text-body-sm text-ink-800 hover:bg-ink-100"
            >
              + <bdi>{w.name}</bdi> <span className="font-mono text-caption text-ink-500" dir="ltr">{w.code}</span>
            </button>
          ))}
        </div>
      ) : null}
      {picked.length > 1 ? <p className="text-caption text-ink-600">{t("mfg.people.teamShares", { count: formatNumber(picked.length) })}</p> : null}
      {gaps.length > 0 ? (
        <p className="text-caption text-warning-dark">{t("mfg.people.noSkill", { names: gaps.map((w) => w.name).join("، ") })}</p>
      ) : null}
    </div>
  );
}

/**
 * The line a step of an order runs on: its runs count on that line's board.
 * Planners choose it; others see the name. Nothing shows when no lines exist.
 */
export function StepLine({ jobId, lineId, canPlan }: { jobId: string; lineId: string | null | undefined; canPlan: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const lines = useQuery({ queryKey: ["mfg-lines"], queryFn: listLines, staleTime: 60_000 });
  const save = useMutation({
    mutationFn: (next: string | null) => setJobLine(jobId, next),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["mfg-order"] }),
    onError: (e) => showToast("error", problemMessage(e, t("mfg.error"))),
  });
  const all = lines.data?.items ?? [];
  if (all.length === 0) return null;
  const current = all.find((l) => l.id === lineId);
  if (!canPlan) return current ? <div className="text-caption text-ink-600">{t("mfg.people.onLine", { line: current.name })}</div> : null;
  return (
    <div className="mt-1 max-w-[12rem]">
      <Select
        label={t("mfg.people.line")}
        hideLabel
        value={lineId ?? ""}
        disabled={save.isPending}
        onChange={(e) => save.mutate(e.target.value || null)}
        options={[
          { value: "", label: t("mfg.people.noLine") },
          ...all.filter((l) => l.active || l.id === lineId).map((l) => ({ value: l.id, label: `${l.code} · ${l.name}` })),
        ]}
      />
    </div>
  );
}
