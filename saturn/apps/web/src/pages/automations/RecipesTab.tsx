import { useEffect, useState } from "react";
import { SparklesIcon } from "../../layout/icons";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { problemMessage } from "../../lib/api/problem-message";
import { RECIPE_KEYS, getRecipeRuns, getMessageOptions, getRecipes, retryRecipeRun, runRecipesNow, saveMessageOptions, saveRecipes, settleRecipeRun, type RecipeRun, type RecipeSettings } from "../../lib/api/recipes";
import { getTemplates } from "../../lib/api/connections";
import { SettleDialog } from "./SettleDialog";
import { TemplateStateTag } from "../connections/TemplatesCard";
import { useT } from "../../lib/i18n";
import { useCan } from "../../lib/auth/use-can";
import { formatNumber, formatRelative } from "../../lib/format";
import { Button, Card, ConfirmDialog, EmptyState, Input, Skeleton, Table, Tag, TD, TH, THead, TR, useToast, ErrorState } from "../../components/ui";

const STATE_TONE = {
  queued: "info", sending: "info", accepted: "info", sent: "info", delivered: "success", read: "success",
  failed: "alert", uncertain: "warning", not_connected: "warning", simulated: "warning", skipped: "neutral",
} as const;
/** Reasons we can say in the reader's language; anything else shows the provider's own words. */
const KNOWN = ["order_gone", "order_moved", "prepaid", "no_phone", "turned_off", "expired", "no_channel", "tries_used", "no_answer", "cut_off", "flow", "closed_by_person", "not_shipped", "refused_return", "131026", "131047", "132001"];

/**
 * Automation recipes (Nexus comparison): one business event, one clear
 * action — no blank canvas. Turn a recipe on, edit its message, and see
 * what it did in the run inspector.
 */
export function RecipesTab() {
  const t = useT();
  const qc = useQueryClient();
  const { showToast } = useToast();
  const canRetry = useCan("orders:write");
  const templates = useQuery({ queryKey: ["message-templates"], queryFn: getTemplates, enabled: useCan("settings:write") });
  const [problems, setProblems] = useState(false);
  const [starting, setStarting] = useState(false);
  const [settling, setSettling] = useState<RecipeRun | null>(null);
  const [asking, setAsking] = useState<RecipeRun | null>(null);
  const settings = useQuery({ queryKey: ["recipes"], queryFn: getRecipes });
  const runs = useQuery({ queryKey: ["recipe-runs", problems], queryFn: () => getRecipeRuns(problems), refetchInterval: 30_000 });
  const [form, setForm] = useState<RecipeSettings | null>(null);
  useEffect(() => {
    if (settings.data && !form) setForm(settings.data);
  }, [settings.data, form]);
  const save = useMutation({
    mutationFn: () => saveRecipes(form!),
    onSuccess: (s) => {
      setForm(s);
      void qc.invalidateQueries({ queryKey: ["message-templates"] });
      showToast("success", t("rc.saved"));
    },
    onError: (e) => showToast("error", problemMessage(e, t("rc.error"))),
  });
  const runNow = useMutation({
    mutationFn: runRecipesNow,
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ["recipe-runs"] });
      showToast("success", t("rc.ran", { n: r.runs }));
    },
    onError: (e) => showToast("error", problemMessage(e, t("rc.error"))),
    onSettled: () => setStarting(false),
  });
  const settle = useMutation({
    mutationFn: (v: { id: string; outcome: "arrived" | "closed" }) => settleRecipeRun(v.id, v.outcome),
    onSuccess: () => showToast("success", t("st.done")),
    onError: (e) => showToast("error", problemMessage(e, t("rc.error"))),
    onSettled: () => { setSettling(null); void qc.invalidateQueries({ queryKey: ["recipe-runs"] }); },
  });
  const ask = useQuery({ queryKey: ["message-options"], queryFn: getMessageOptions });
  const setAsk = useMutation({
    mutationFn: saveMessageOptions,
    onSuccess: () => showToast("success", t("rc.saved")),
    onError: (e) => showToast("error", problemMessage(e, t("rc.error"))),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["message-options"] }),
  });
  const again = useMutation({
    mutationFn: (r: { run: RecipeRun; mayRepeat: boolean }) => retryRecipeRun(r.run.id, r.mayRepeat),
    onSuccess: () => {
      setAsking(null);
      showToast("success", t("rc.retry.queued"));
    },
    onError: (e) => showToast("error", problemMessage(e, t("rc.error"))),
    onSettled: () => void qc.invalidateQueries({ queryKey: ["recipe-runs"] }),
  });
  if (settings.isError && !settings.data) return <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />;
  if (!form) return <Skeleton className="h-96" />;
  const lang = form.lang;
  /** What Meta said about the saved template; nothing for a name that is not saved yet. */
  const savedUse = (key: string, name?: string) => templates.data?.uses.find((u) => u.place === `recipe:${key}` && u.name === name?.trim());

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-3xl text-body2 text-ink-600">{t("rc.description")}</p>
        <Button variant="outlined" loading={runNow.isPending} onClick={() => setStarting(true)}>{t("rc.runNow")}</Button>
      </div>
      <Card className="flex flex-wrap items-center gap-3 p-4 text-body2">
        <label className="flex items-center gap-2">
          {t("rc.lang")}
          <select value={lang} onChange={(e) => setForm({ ...form, lang: e.target.value as "ar" | "en" })}
            className="h-9 rounded border border-ink-300 bg-surface px-2">
            <option value="ar">العربية</option>
            <option value="en">English</option>
          </select>
        </label>
        <span className="text-ink-500" dir="ltr">{t("rc.placeholders")}</span>
        <Link to="/connections" className="text-primary underline">{t("rc.channels")}</Link>
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        {RECIPE_KEYS.map((key) => {
          const r = form.recipes[key];
          return (
            <Card key={key} className={`space-y-2 p-4 ${r.enabled ? "border border-success" : ""}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <span aria-hidden="true" className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-ai-light text-ai ring-1 ring-inset ring-ai-border"><SparklesIcon size={16} /></span>
                  <div>
                    <h2 className="font-semibold">{t(`rc.${key}.title`)}</h2>
                    <p className="text-caption text-ink-600">{t(`rc.${key}.when`)}</p>
                  </div>
                </div>
                <label className="flex items-center gap-2 text-body2">
                  <input type="checkbox" checked={r.enabled}
                    onChange={(e) => setForm({ ...form, recipes: { ...form.recipes, [key]: { ...r, enabled: e.target.checked } } })} />
                  {r.enabled ? t("rc.on") : t("rc.off")}
                </label>
              </div>
              <textarea rows={3} dir={lang === "ar" ? "rtl" : "ltr"} value={r[lang]} aria-label={t(`rc.${key}.title`)}
                onChange={(e) => setForm({ ...form, recipes: { ...form.recipes, [key]: { ...r, [lang]: e.target.value } } })}
                className="w-full rounded border border-ink-300 bg-surface p-2 text-body2" />
              {key.endsWith("_alert") ? null : (
                <Input label={t("rc.template")} hint={t("rc.templateHint")} dir="ltr" value={r.template ?? ""} maxLength={512}
                  onChange={(e) => setForm({ ...form, recipes: { ...form.recipes, [key]: { ...r, template: e.target.value } } })} />
              )}
              {savedUse(key, r.template) ? <TemplateStateTag use={savedUse(key, r.template)!} /> : r.template && !key.endsWith("_alert") && templates.data?.connected ? (
                <p className="text-caption text-ink-500">{t("rc.templateSave")}</p>
              ) : null}
            </Card>
          );
        })}
      </div>
      <Button loading={save.isPending} onClick={() => save.mutate()}>{t("rc.save")}</Button>

      <Card className="flex flex-wrap items-start justify-between gap-3 p-4">
        <div className="min-w-0 flex-1 basis-64">
          <h2 className="font-semibold">{t("rc.ask.title")}</h2>
          <p className="text-caption text-ink-600">{t("rc.ask.hint")}</p>
        </div>
        <label className="flex items-center gap-2 text-body2">
          <input type="checkbox" checked={ask.data?.enabled ?? false} disabled={!ask.data || setAsk.isPending} onChange={(e) => setAsk.mutate(e.target.checked)} />
          {t(ask.data?.enabled ? "rc.on" : "rc.off")}
        </label>
      </Card>

      <Card className="p-0">
        <div className="flex flex-wrap items-center justify-between gap-2 p-3">
          <h2 className="font-semibold">{t("rc.inspector")}</h2>
          <label className="flex items-center gap-2 text-body2">
            <input type="checkbox" checked={problems} onChange={(e) => setProblems(e.target.checked)} />
            {t("rc.onlyProblems")}
          </label>
        </div>
        <p className="px-3 pb-3 text-caption text-ink-600">{t("rc.acceptedHint")}</p>
        {runs.isError && runs.data === undefined ? (
<ErrorState error={runs.error} onRetry={() => void runs.refetch()} />
) : runs.isLoading ? (
          <Skeleton className="m-4 h-32" />
        ) : (runs.data?.runs ?? []).length === 0 ? (
          <EmptyState title={t(problems ? "rc.noProblems" : "rc.noRuns")} />
        ) : (
          <Table ariaLabel={t("rc.inspector")}>
            <THead>
              <TR><TH>{t("rc.col.when")}</TH><TH>{t("rc.col.recipe")}</TH><TH>{t("rc.col.order")}</TH><TH>{t("rc.col.status")}</TH><TH>{t("rc.col.detail")}</TH><TH /></TR>
            </THead>
            <tbody>
              {runs.data!.runs.map((r) => (
                <TR key={r.id}>
                  <TD>{formatRelative(r.createdAt)}</TD>
                  <TD>{t(`rc.${r.recipe}.title`)}</TD>
                  <TD>{r.orderId ? <Link className="font-mono text-primary" to={`/orders/${r.orderId}`}>{r.orderNumber}</Link> : "—"}</TD>
                  <TD>
                    <Tag tone={STATE_TONE[r.state]}>{t(`rc.state.${r.state}`)}</Tag>
                    {r.channel ? <span className="ms-1 text-caption text-ink-500">{r.channel}</span> : null}
                    {r.attempts > 1 || r.nextAttemptAt ? (
                      <span className="block text-caption text-ink-600">
                        {t("rc.tries", { n: formatNumber(r.attempts) })}{r.nextAttemptAt && r.attempts > 0 ? ` · ${t("rc.next", { when: formatRelative(r.nextAttemptAt) })}` : ""}
                      </span>
                    ) : null}
                  </TD>
                  <TD className="max-w-md text-caption text-ink-600">
                    {r.code && KNOWN.includes(r.code) ? <span className="block text-ink-800">{t(`rc.code.${r.code}`)}</span> : null}
                    {r.detail ? <span className="block break-words" dir="auto">{r.detail}</span> : null}
                    {r.body ? <span className="block truncate" dir="auto" title={r.body}>{r.body}</span> : null}
                  </TD>
                  <TD>
                    {canRetry && r.canRetry ? (
                      <Button size="sm" variant="outlined" disabled={again.isPending} onClick={() => (r.state === "uncertain" ? setAsking(r) : again.mutate({ run: r, mayRepeat: false }))}>{t("rc.retry")}</Button>
                    ) : null}
                    {canRetry && r.state === "uncertain" ? <Button size="sm" variant="ghost" onClick={() => setSettling(r)}>{t("st.open")}</Button> : null}
                  </TD>
                </TR>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <ConfirmDialog open={starting} onClose={() => setStarting(false)} loading={runNow.isPending} title={t("rc.runNow.title")} body={t("rc.runNow.body")} confirmLabel={t("rc.runNow")} onConfirm={() => runNow.mutate()} />
      <SettleDialog open={settling !== null} busy={settle.isPending} onClose={() => setSettling(null)} onSettle={(outcome) => { if (settling) settle.mutate({ id: settling.id, outcome }); }} />
      <ConfirmDialog
        open={asking !== null}
        onClose={() => setAsking(null)}
        onConfirm={() => { if (asking) again.mutate({ run: asking, mayRepeat: true }); }}
        title={t("rc.retry.title")}
        body={t("rc.retry.body")}
        confirmLabel={t("rc.retry.confirm")}
        loading={again.isPending}
      />
    </div>
  );
}
