import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";

import { Button, Card, ConfirmDialog, ErrorState, Input, Select, Skeleton, Tag, useToast } from "../../components/ui";
import { getMessageRules, getTeamNotices, saveMessageRules, saveTeamNotices, type MessageRules, type TeamNotices } from "../../lib/api/carts";
import { problemMessage } from "../../lib/api/problem-message";
import { formatRelative } from "../../lib/format";
import { useT } from "../../lib/i18n";

const NOTICE_TONE: Record<string, "success" | "warning" | "alert" | "info" | "neutral"> = { accepted: "success", uncertain: "warning", failed: "alert", skipped: "neutral" };

/** What holds for every automatic message, and what the team hears on Telegram. */
export function RulesTab() {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const [draft, setDraft] = useState<MessageRules | null>(null);
  const [asking, setAsking] = useState(false);
  const rules = useQuery({ queryKey: ["message-rules"], queryFn: getMessageRules });
  const team = useQuery({ queryKey: ["team-notices"], queryFn: getTeamNotices });
  const onError = (e: unknown) => showToast("error", problemMessage(e, t("fl.error")));
  const save = useMutation({ mutationFn: saveMessageRules, onSuccess: (r) => { qc.setQueryData(["message-rules"], r); setDraft(null); showToast("success", t("rc.saved")); }, onError, onSettled: () => setAsking(false) });
  const tell = useMutation({ mutationFn: (v: Partial<TeamNotices["settings"]>) => saveTeamNotices(v), onSuccess: (r) => { qc.setQueryData(["team-notices"], r); showToast("success", t("rc.saved")); }, onError });
  for (const q of [rules, team]) if (q.isError && !q.data) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!rules.data || !team.data) return <Skeleton className="h-80" />;
  const r = draft ?? rules.data;
  const s = team.data.settings;
  const within = (n: number, min: number, max: number) => Number.isInteger(n) && n >= min && n <= max;
  const wrong = !within(r.perDay, 1, 5) || !within(r.perWeek, 1, 14) || r.perDay > r.perWeek || (r.keepDays !== null && !within(r.keepDays, 30, 3650));
  const shorter = r.keepDays !== null && (rules.data.keepDays === null || r.keepDays < rules.data.keepDays);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card className="space-y-4 p-4">
        <div className="flex items-start justify-between gap-3">
          <div><h2 className="font-semibold">{t("ru.team")}</h2><p className="text-caption text-ink-600">{t("ru.team.hint")}</p></div>
          <Tag tone={s.enabled ? "success" : "neutral"}>{t(s.enabled ? "rc.on" : "rc.off")}</Tag>
        </div>
        {(["enabled", "alerts", "approvals"] as const).map((k) => (
          <label key={k} className={`flex items-center gap-2 text-body2 ${k === "enabled" ? "font-semibold" : "ps-6"}`}>
            <input type="checkbox" checked={s[k]} disabled={tell.isPending || (k !== "enabled" && !s.enabled)} onChange={(e) => tell.mutate({ [k]: e.target.checked })} />
            {t(`ru.team.${k}`)}
          </label>
        ))}
        <div className="w-44"><Select label={t("rc.lang")} value={s.lang} disabled={tell.isPending} onChange={(e) => tell.mutate({ lang: e.target.value as "ar" | "en" })} options={[{ value: "ar", label: "العربية" }, { value: "en", label: "English" }]} /></div>
        <p className="rounded-md bg-info-light p-2.5 text-caption text-info-dark">{t("ru.team.note")}</p>
        {team.data.recent.length > 0 ? (
          <div>
            <h3 className="mb-1 text-body2 font-semibold">{t("ru.team.recent")}</h3>
            <ul className="divide-y divide-ink-200 text-caption">
              {team.data.recent.slice(0, 8).map((n) => (
                <li key={n.id} className="flex items-center justify-between gap-2 py-1.5"><span>{t(`ru.kind.${n.kind}`)} · {formatRelative(n.at)}</span><Tag tone={NOTICE_TONE[n.status] ?? "info"}>{t(`ru.state.${n.status}`)}</Tag></li>
              ))}
            </ul>
          </div>
        ) : null}
      </Card>
      <Card className="flex flex-col gap-4 p-4">
        <div><h2 className="font-semibold">{t("ru.offers")}</h2><p className="text-caption text-ink-600">{t("ru.offers.hint")}</p></div>
        <div className="grid grid-cols-2 gap-3">
          <Input type="number" min={1} max={5} label={t("ru.perDay")} value={String(r.perDay)} onChange={(e) => setDraft({ ...r, perDay: Math.trunc(Number(e.target.value)) })} />
          <Input type="number" min={1} max={14} label={t("ru.perWeek")} value={String(r.perWeek)} onChange={(e) => setDraft({ ...r, perWeek: Math.trunc(Number(e.target.value)) })} />
        </div>
        <div className="border-t border-ink-200 pt-4"><h2 className="font-semibold">{t("ru.keep")}</h2><p className="text-caption text-ink-600">{t("ru.keep.hint")}</p></div>
        <label className="flex items-center gap-2 text-body2">
          <input type="checkbox" checked={r.keepDays !== null} onChange={(e) => setDraft({ ...r, keepDays: e.target.checked ? 365 : null })} />
          {t("ru.keep.on")}
        </label>
        {r.keepDays !== null ? <div className="w-44"><Input type="number" min={30} max={3650} label={t("ru.keep.days")} value={String(r.keepDays)} onChange={(e) => setDraft({ ...r, keepDays: Math.trunc(Number(e.target.value)) })} /></div> : null}
        {draft ? (
          <div className="flex gap-2">
            <Button loading={save.isPending} disabled={wrong} onClick={() => (shorter ? setAsking(true) : save.mutate(r))}>{t("rc.save")}</Button>
            <Button variant="ghost" onClick={() => setDraft(null)}>{t("action.cancel")}</Button>
          </div>
        ) : null}
        <div className="mt-auto border-t border-ink-200 pt-4"><h2 className="font-semibold">{t("ru.report")}</h2><p className="text-caption text-ink-600">{t("ru.report.hint")}</p><Link to="/reports/morning" className="mt-1 block text-caption text-primary underline">{t("ru.morning")}</Link></div>
      </Card>
      <ConfirmDialog open={asking} onClose={() => setAsking(false)} loading={save.isPending} title={t("ru.keep.title")} body={t("ru.keep.body", { n: r.keepDays ?? 0 })} confirmLabel={t("rc.save")} onConfirm={() => save.mutate(r)} />
    </div>
  );
}
